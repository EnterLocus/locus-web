import * as THREE from 'three';
import type { ViewerSessionState } from '../core/state';
import type { SeatPose } from '../core/coordinates';
import type { StagedRoom } from './RoomRenderer';
import type { StagedView } from './SkyViewRenderer';

/** Allocate the new stage's large, static maps while the preceding scene is
 * still interactive. Let browser input, the compositor and XR run between
 * batches. No shared texture state changes on the active scene. */
export async function uploadStageTextures(
  renderer: Pick<THREE.WebGLRenderer, 'initTexture'>, view: StagedView, room: StagedRoom | null,
  seat: SeatPose, restore: ViewerSessionState | null, aspect: number, xr: boolean, cancelled: () => boolean,
) {
  // This is only a scheduling hint. Every other texture remains eligible
  // for lazy upload on first draw. In particular, don't reserve textures
  // for the whole route or a hidden room on a small device.
  const camera = new THREE.PerspectiveCamera(xr ? 96 : (restore?.fov ?? 62), xr ? 1 : aspect, .01, 250);
  if (restore?.position) camera.position.fromArray(restore.position);
  else if (restore?.vista) camera.position.set(0,view.viewGroundY,0);
  else camera.position.set(seat.x,seat.floorY,seat.z);
  camera.position.y += seat.eyeY - seat.floorY;
  camera.rotation.set(THREE.MathUtils.degToRad(restore?.pitchDeg ?? 0),
    seat.yawRadians - THREE.MathUtils.degToRad(restore?.yawDeg ?? 0), 0, 'YXZ');
  camera.updateMatrixWorld();
  const projection = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
  const viewPose = new THREE.Matrix4().makeRotationY(view.viewYaw).setPosition(0, view.viewGroundY, 0);
  // The detached hierarchy has no worldGroup parent until commit.
  const visible = new THREE.Frustum().setFromProjectionMatrix(
    new THREE.Matrix4().multiplyMatrices(projection, viewPose));
  const candidates = new Set<THREE.Texture>(view.textures);
  const materials = new Set<THREE.Material>();
  function collect(obj: THREE.Object3D) {
    if (!(obj instanceof THREE.Mesh) || (obj.frustumCulled && !visible.intersectsObject(obj))) return;
    for (const mat of Array.isArray(obj.material) ? obj.material : [obj.material]) {
      if (!mat || materials.has(mat)) continue;
      materials.add(mat);
      for (const map of Object.values(mat)) {
        if (map instanceof THREE.Texture) candidates.add(map);
      }
    }
  }
  view.worldStageGroup.updateMatrixWorld();
  view.worldStageGroup.traverseVisible(collect);
  if (room && !restore?.vista) {
    visible.setFromProjectionMatrix(projection);
    if (room.contact) candidates.add(room.contact);
    room.sceneRoot.traverseVisible(collect);
  }
  let start = performance.now();
  for (const texture of candidates) {
    if (!texture.version || texture.isRenderTargetTexture || texture.image?.width < 512 ||
        !texture.image?.height || texture instanceof THREE.VideoTexture) continue;
    if (performance.now() - start >= 5) {
      await new Promise<void>(resume => globalThis.setTimeout(resume, 0));
      if (cancelled()) return;
      start = performance.now();
    }
    renderer.initTexture(texture);
  }
}
