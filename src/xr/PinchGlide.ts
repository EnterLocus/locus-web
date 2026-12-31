import { Vector3 } from 'three';

/** A transient pointer is present only for the pinch. Work in metres in
 * the XR reference space, never in the moving Room. Gaze resolves buttons
 * on pinch-down. In open space a short pinch brings the launcher back. */
export class PinchGlide {
  private readonly start = new Vector3();
  private localYaw = 0;
  private mode: 'waiting'|'move'|'turn'|'idle' = 'idle';
  private dragged = false;
  private fly = false;
  yaw = 0;
  right = 0;
  forward = 0;
  lift = 0;
  private turn = 0;
  private turned = false;

  get active() { return this.mode !== 'idle'; }

  begin(grip:Vector3, yaw:number, rigYaw:number, fly:boolean) {
    if (this.active || !Number.isFinite(grip.x+grip.y+grip.z+yaw+rigYaw)) return false;
    this.start.copy(grip);
    this.localYaw = yaw;
    this.yaw = yaw + rigYaw;
    this.fly = fly;
    this.mode = 'waiting';
    return true;
  }

  pose(grip:Vector3) {
    if (!this.active) return;
    const dx = grip.x - this.start.x, dz = grip.z - this.start.z;
    const c = Math.cos(this.localYaw), s = Math.sin(this.localYaw);
    const forward = -dx*s - dz*c;
    const right = dx*c - dz*s;
    const up = this.fly ? grip.y - this.start.y : 0;
    const deflection = Math.hypot(right,forward,up);
    // A discontinuity, e.g. a reset of the reference space, is never a push.
    if (!Number.isFinite(deflection) || deflection > .72) { this.release(false); return; }
    if (deflection < .022) {
      this.mode = 'waiting';
      this.clear();
      return;
    }
    if (this.mode === 'waiting') {
      if (deflection < .04) return;
      this.mode = Math.abs(right) > 1.5*Math.hypot(forward,up) ? 'turn' : 'move';
      this.dragged = true;
    }
    if (this.mode === 'turn') {
      if (!this.turned && Math.abs(right) > .047) {
        this.turn = Math.sign(right);
        this.turned = true;
      }
      return;
    }
    const horizontal = Math.hypot(right,forward);
    const gain = Math.min(1,(deflection-.022)/.103)/deflection;
    const pureRise = horizontal < .35*Math.abs(up);
    this.lift = Math.abs(up) > horizontal*.38 ? up*gain : 0;
    this.forward = pureRise ? 0 : forward*gain;
    this.right = pureRise ? 0 : right*gain;
  }

  /** One snap per outward stroke. Holding a hand still is never a repeat. */
  takeTurn() {
    const turn=this.turn;
    this.turn=0;
    return turn;
  }

  private clear() {
    this.forward = this.right = this.turn = this.lift = 0;
    this.turned = false;
  }

  release(commit:boolean) {
    const tap = commit && this.active && !this.dragged;
    this.mode = 'idle';
    this.dragged = false;
    this.clear();
    return tap;
  }
}
