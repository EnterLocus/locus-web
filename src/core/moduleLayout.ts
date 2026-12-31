import * as THREE from 'three';
import type { Bounds3, ModulePose, RoomManifest, RoomModule, Vec3 } from '../types/catalog';

export function moduleTransform(pose:ModulePose):THREE.Matrix4 {
  const [x,y,z] = pose.rotationDegrees ?? [0,pose.yawDegrees ?? 0,0];
  const d = Math.PI / 180;
  return new THREE.Matrix4()
    .makeRotationFromEuler(new THREE.Euler(x*d,y*d,z*d,'ZYX'))
    .scale(new THREE.Vector3(...(pose.scale ?? [1,1,1])))
    .setPosition(...pose.position);
}

const box = (b:Bounds3) => new THREE.Box3(new THREE.Vector3(...b.min),new THREE.Vector3(...b.max));
const bounds = (b:THREE.Box3):Bounds3 => ({min:b.min.toArray() as Vec3,max:b.max.toArray() as Vec3});

export function castsModuleShadow(room:RoomManifest, tier:RoomModule, pose:ModulePose):boolean {
  if (pose.castShadow !== undefined) return pose.castShadow;
  const center=box(room.bounds).getCenter(new THREE.Vector3());
  return center.distanceTo(new THREE.Vector3(...pose.position)) <= (tier.shadowCutoffMeters ?? 30);
}

const extents = new WeakMap<RoomManifest,{flight:Bounds3; shadows:Bounds3}>();
/** Flight reaches the last column. The high-resolution shadow map only
 * has to cover authored casters. Never renormalize seats to either box. */
function layout(room:RoomManifest) {
  const cached=extents.get(room);
  if (cached) return cached;
  const all=box(room.bounds), lit=all.clone();
  for (const tier of room.repeatableModules ?? []) {
    const tile=box(tier.bounds);
    for (const pose of tier.poses) {
      const placed=tile.clone().applyMatrix4(moduleTransform(pose));
      all.union(placed);
      if (castsModuleShadow(room,tier,pose)) lit.union(placed);
    }
  }
  const result={flight:bounds(all),shadows:bounds(lit)};
  extents.set(room,result);
  return result;
}

export function flightBounds(room:RoomManifest) {
  return room.repeatableModules?.length ? layout(room).flight : room.bounds;
}

export function shadowBounds(room:RoomManifest) {
  return room.repeatableModules?.length ? layout(room).shadows : room.bounds;
}

/** A headset may enforce a shorter far plane than the camera requests.
 * Fade both eyes over the same interval, leaving room for depth rounding. */
export function mistScale(endMeters:number, farClip:number):number {
  return farClip > 0 && endMeters > 0 ? Math.min(1, .97 * farClip / endMeters) : 1;
}

/** The last 1.6% of contrast is rolled off in the shader. Solve for the
 * matching range once so the CPU can skip fully faded instance tails. */
export function mistLimit(mist:RoomManifest['atmosphericMist']):number {
  if (!mist || (mist.maxOpacity ?? 1)<.984) return Infinity;
  const density=Math.pow(.984/(mist.maxOpacity ?? 1),1/(mist.curveExponent ?? 1));
  const u=.5-Math.sin(Math.asin(1-2*density)/3); // inverse smoothstep
  return THREE.MathUtils.lerp(mist.startDistanceMeters,mist.endDistanceMeters,u);
}
