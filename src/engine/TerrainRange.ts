import * as THREE from 'three';
import { snowCrest, snowMound } from './Snowdrift';
import type { Subsoil } from './Subsoil';

// The meshopt stream already groups nearby triangles. Trim only its invisible
// prefix and suffix. Keep the same index order, vertex buffers and draw count.
// A low, wide mountainside has a particularly loose bounding sphere.
const block = 192 * 3;

function measure(mesh: THREE.Mesh, margin: number) {
  const g = mesh.geometry;
  const n = g.index!.count;
  const boxes = Array.from({length: Math.ceil(n/block)}, () => new THREE.Box3());
  const bounds = new THREE.Box3();
  const point = new THREE.Vector3();
  const pos = g.getAttribute('position');
  // Only meadow tiles can grow drifts. Cache both heights so a weather
  // change can exchange the bounds without walking all the indices again.
  const m = mesh.material;
  const winter = m instanceof THREE.MeshStandardMaterial && m.defines?.ALPINE_TURF;
  const packed = winter ? new Float64Array(boxes.length*2) : null;
  let snowy=false;
  let data = pos.array;
  function survey() {
    data = pos.array;
    bounds.makeEmpty();
    for (let j=0; j<boxes.length; j++) {
      const box = boxes[j].makeEmpty();
      const end = Math.min(n,(j+1)*block);
      for (let i=j*block; i<end; i++) {
        box.expandByPoint(point.fromBufferAttribute(pos,g.index!.getX(i)));
      }
      box.expandByScalar(margin).applyMatrix4(mesh.matrixWorld);
      if (packed) {
        const x = Math.max(Math.abs(box.min.x),Math.abs(box.max.x));
        const z = Math.max(Math.abs(box.min.z),Math.abs(box.max.z));
        const scale = THREE.MathUtils.smoothstep(Math.hypot(x,z),17,82);
        packed[2*j] = box.max.y;
        packed[2*j+1] = box.max.y+THREE.MathUtils.lerp(snowMound,snowCrest,scale);
        if (snowy) box.max.y = packed[2*j+1];
      }
      bounds.union(box);
    }
  }
  survey();
  // Include the entire wind envelope. Three's sphere excludes the shader
  // displacement and could incorrectly cull tips at either eye's edge.
  mesh.frustumCulled = false;
  return (intersects: (box: THREE.Box3) => boolean, snow:boolean) => {
    if (data !== pos.array) survey(); // GroundFit switches buffers when hiding the Room.
    if (packed && snowy!==snow) {
      snowy=snow;
      bounds.max.y=-Infinity;
      for (let j=0;j<boxes.length;j++) {
        const y=packed[2*j+Number(snow)];
        boxes[j].max.y=y;
        bounds.max.y=Math.max(bounds.max.y,y);
      }
    }
    if (!intersects(bounds)) {
      mesh.visible = false;
      return;
    }
    let first = 0, last = boxes.length-1;
    while (first<=last && !intersects(boxes[first])) first++;
    while (last>first && !intersects(boxes[last])) last--;
    mesh.visible = first<=last;
    if (mesh.visible) g.setDrawRange(first*block,Math.min(n,(last+1)*block)-first*block);
  };
}

/** For static, non-shadow-casting ground only. A vertex reaching either
 * eye must remain in the draw range. Unknown eye layouts render in full. */
export function terrainRange(root: THREE.Object3D, ground: THREE.Mesh[], blades: THREE.Mesh[], soil?: Subsoil) {
  const seen = new Set<THREE.BufferGeometry>();
  const shared = new Set<THREE.BufferGeometry>();
  root.traverse(obj => {
    if (!(obj instanceof THREE.Mesh)) return;
    if (seen.has(obj.geometry)) shared.add(obj.geometry);
    seen.add(obj.geometry);
  });
  const updates: ReturnType<typeof measure>[] = [];
  for (const mesh of [...ground,...blades]) {
    const g = mesh.geometry;
    if (!mesh.visible || mesh.children.length || mesh.castShadow || !mesh.frustumCulled ||
        (mesh as THREE.SkinnedMesh).isSkinnedMesh || (mesh as THREE.InstancedMesh).isInstancedMesh ||
        !g.index || g.morphAttributes.position || shared.has(g) || g.drawRange.start ||
        g.drawRange.count < g.index.count) continue;
    updates.push(measure(mesh,blades.includes(mesh) ? .12 : .001));
  }
  const eyes = new ViewFrustum();
  const visible = (box: THREE.Box3) => eyes.intersects(box) && !soil?.covers(box);
  return (cam: THREE.Camera, xr: THREE.ArrayCamera | null, snow = false) => {
    soil?.update(cam,xr);
    eyes.update(cam,xr);
    for (const update of updates) update(visible,snow);
  };
}

export class ViewFrustum {
  private vp = new THREE.Matrix4();
  private left = new THREE.Frustum();
  private right = new THREE.Frustum();
  private stereo = false;
  private fallback = false;

  private set(eye: THREE.Frustum, camera: THREE.Camera) {
    eye.setFromProjectionMatrix(this.vp.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse));
  }

  update(camera:THREE.Camera, xr:THREE.ArrayCamera|null) {
    this.fallback = !!xr && xr.cameras.length!==2;
    this.stereo = !!xr && !this.fallback;
    if (xr && this.stereo) {
      this.set(this.left, xr.cameras[0]);
      this.set(this.right, xr.cameras[1]);
    } else this.set(this.left,camera);
  }

  readonly intersects = (box: THREE.Box3) => this.fallback || this.left.intersectsBox(box)
    || (this.stereo && this.right.intersectsBox(box));
}
