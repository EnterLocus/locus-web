import * as THREE from 'three';
import type { InteractiveStateControl, RoomPose, RoomPoseOffset } from '../types/catalog';

interface Waypoint {
  at: number;
  position: THREE.Vector3;
  rotation: THREE.Quaternion;
}

/** One authored pivot, including the handle nested inside a moving panel.
 * Offsets are in Room space, relative to the rest transform at load. */
class Pivot {
  private readonly base: Waypoint;
  private readonly vectorToParent: THREE.Matrix3;
  private readonly axisToParent: THREE.Quaternion;
  private frames: Waypoint[] = [];
  private pose?: RoomPose;
  private time = 0;

  constructor(private node: THREE.Object3D, root: THREE.Object3D) {
    this.base = this.current();
    const parent = node.parent!;
    const toParent = parent.matrixWorld.clone().invert().multiply(root.matrixWorld);
    this.vectorToParent = new THREE.Matrix3().setFromMatrix4(toParent);
    this.axisToParent = parent.getWorldQuaternion(new THREE.Quaternion()).invert()
      .multiply(root.getWorldQuaternion(new THREE.Quaternion()));
  }

  private current(): Waypoint {
    return { at: 0, position: this.node.position.clone(), rotation: this.node.quaternion.clone() };
  }

  private waypoint(offset: RoomPoseOffset, at: number): Waypoint {
    const position = this.base.position.clone();
    const rotation = this.base.rotation.clone();
    if (offset.translationMeters) {
      position.add(new THREE.Vector3(...offset.translationMeters).applyMatrix3(this.vectorToParent));
    }
    if (offset.rotation) {
      const { axis, angleDegrees } = offset.rotation;
      const local = new THREE.Vector3(...axis).applyQuaternion(this.axisToParent).normalize();
      rotation.premultiply(new THREE.Quaternion().setFromAxisAngle(local, THREE.MathUtils.degToRad(angleDegrees)));
    }
    return { at, position, rotation };
  }

  start(pose: RoomPose, previous: string | undefined, immediate: boolean) {
    const end = this.waypoint(pose, 1);
    if (immediate) {
      this.node.position.copy(end.position);
      this.node.quaternion.copy(end.rotation);
      this.pose = undefined;
      return;
    }
    // Reversing mid-stroke starts where the handle and leaf really are.
    // Don't travel back to a keyframe that assumed a fully latched door.
    const frames = [this.current()];
    if (!this.pose) {
      for (const k of pose.keyframes ?? []) {
        if (!k.fromStateIDs || (previous && k.fromStateIDs.includes(previous))) {
          frames.push(this.waypoint(k, k.at));
        }
      }
    }
    frames.push(end);
    this.frames = frames;
    this.pose = pose;
    this.time = -(pose.delaySeconds ?? 0);
  }

  // Evaluate an offset without committing it. Clearance previews must
  // include the authored easing, initial delay and nested pivots.
  sample(delta: number): boolean {
    const pose = this.pose;
    if (!pose) return false;
    const duration = Math.max(.001, pose.durationSeconds ?? .65);
    const t = THREE.MathUtils.clamp((this.time + delta) / duration, 0, 1);
    let i = 1;
    while (this.frames[i].at < t) i++;
    const a = this.frames[i-1], b = this.frames[i];
    const u = (t-a.at)/(b.at-a.at);
    const f = pose.timing === 'linear' ? u : pose.timing === 'easeOut' ? 1-(1-u)**3 : u*u*(3-2*u);
    this.node.position.lerpVectors(a.position, b.position, f);
    this.node.quaternion.slerpQuaternions(a.rotation, b.rotation, f);
    return t < 1;
  }

  advance(delta: number): boolean {
    const more = this.sample(delta);
    this.time += delta;
    if (!more) this.pose = undefined;
    return more;
  }
}

// Inspect the actual swept path. A single world AABB would block users
// beside a hinge and an endpoint check misses a leaf swinging past the eye.
class Stroke {
  private readonly cursor = new THREE.Vector3();
  private readonly last = new THREE.Vector3(Infinity, Infinity, Infinity);
  private readonly limits: Float64Array;
  private clear = true;

  constructor(private readonly nodes: Pivot[], private readonly panels: THREE.Mesh[]) {
    this.limits = new Float64Array(panels.length);
    for (const {geometry} of panels) if (!geometry.boundingBox) geometry.computeBoundingBox();
  }

  private distance(eye: THREE.Vector3, mesh: THREE.Mesh) {
    const point = mesh.worldToLocal(this.cursor.copy(eye));
    mesh.geometry.boundingBox!.clampPoint(point,point);
    return mesh.localToWorld(point).distanceTo(eye);
  }

  canMove(eye?: THREE.Vector3) {
    if (!eye) return true;
    // Reserve the near plane and both eyes. Recheck after small head
    // movements, never every frame for a stationary visitor.
    if (eye.distanceToSquared(this.last) < .02**2) return this.clear;
    this.last.copy(eye);
    const radius = this.clear ? .22 : .26;
    for (let i=0; i<this.panels.length; i++) {
      // A panel already close to the visitor may still move away.
      this.limits[i] = Math.min(radius, this.distance(eye,this.panels[i])) - 1e-5;
    }
    this.clear = true;
    // The fastest authored slider travels less than 25 cm per sample.
    // Inspect at fixed time intervals even after a frame stall or pause.
    // Bound work for a future package with a longer duration.
    for (let step=1; step<=120; step++) {
      let more = false;
      for (const node of this.nodes) if (node.sample(step/60)) more = true;
      for (let i=0; i<this.panels.length; i++) {
        if (this.distance(eye,this.panels[i]) < this.limits[i]) {
          this.clear = false;
          break;
        }
      }
      if (!more || !this.clear) break;
    }
    for (const node of this.nodes) node.sample(0);
    for (const panel of this.panels) panel.updateWorldMatrix(true,false);
    return this.clear;
  }

  advance(delta: number) {
    let more = false;
    for (const node of this.nodes) if (node.advance(delta)) more = true;
    return more;
  }
}

export class RoomPoseRig {
  readonly moving = new Set<THREE.Mesh>();
  private readonly pivots = new Map<string,Pivot>();
  private readonly selected = new Map<string,string>();
  private readonly panels = new Map<string, THREE.Mesh[]>();
  private readonly strokes = new Map<string, Stroke>();
  blocked?: string;
  private instant = false;

  constructor(root: THREE.Object3D, private readonly controls: InteractiveStateControl[]) {
    root.updateWorldMatrix(true,true);
    for (const control of controls) {
      const panels = new Set<THREE.Mesh>();
      for (const state of control.states) {
        for (const { entityName } of state.poses ?? []) {
          if (this.pivots.has(entityName)) continue;
          const node = root.getObjectByName(entityName);
          if (!node?.parent) continue;
          this.pivots.set(entityName, new Pivot(node,root));
          node.traverse(o => { if (o instanceof THREE.Mesh) panels.add(o); });
        }
      }
      this.panels.set(control.id,[...panels]);
      for (const panel of panels) this.moving.add(panel);
    }
  }

  apply(choices: Record<string,string>, immediate: boolean) {
    if (!this.pivots.size) return;
    for (const control of this.controls) {
      const id = choices[control.id] ?? control.defaultStateID;
      const previous = this.selected.get(control.id);
      if (id === previous && !(immediate && this.strokes.has(control.id))) continue;
      const poses = control.states.find(s => s.id === id)?.poses;
      if (!poses) continue;
      this.selected.set(control.id,id);
      const nodes: Pivot[] = [];
      for (const pose of poses) {
        const node = this.pivots.get(pose.entityName);
        if (!node) continue;
        node.start(pose,previous,immediate);
        nodes.push(node);
      }
      if (this.blocked === control.id) this.blocked = undefined;
      if (immediate) {
        this.instant = true;
        this.strokes.delete(control.id);
      } else if (nodes.length) {
        this.strokes.set(control.id,new Stroke(nodes,this.panels.get(control.id)!));
      }
    }
  }

  get animating() { return this.strokes.size > 0; }

  /** Return true only while the pose can affect collision or shadows. */
  advance(delta: number, eye?: THREE.Vector3): boolean {
    if (!this.instant && !this.animating) return false;
    let changed = this.instant;
    this.instant = false;
    this.blocked = undefined;
    for (const [id, stroke] of this.strokes) {
      if (!stroke.canMove(eye)) {
        this.blocked ??= id;
        continue;
      }
      changed = true;
      if (!stroke.advance(delta)) this.strokes.delete(id);
    }
    return changed;
  }
}
