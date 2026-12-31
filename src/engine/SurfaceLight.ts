import * as THREE from 'three';

type Prop = THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>;

/** Give a small object without a lightmap the local light of the shelf on which it
 * stands. Some packages only bake the furniture. Use short, downward rays
 * once at room load and reuse the UV footprints when lamp circuits change.
 */
export function surfaceLight(root: THREE.Object3D, baked: Set<THREE.Material>, gain: { value: number }) {
  const shelves: THREE.Mesh[] = [];
  const pieces: Prop[] = [];
  const bounds = new THREE.Box3(), size = new THREE.Vector3();
  root.traverseVisible(obj => {
    if (!(obj instanceof THREE.Mesh) || !(obj.material instanceof THREE.MeshStandardMaterial)) return;
    if (obj instanceof THREE.SkinnedMesh || obj instanceof THREE.InstancedMesh || obj.children.length) return;
    const { material, geometry } = obj;
    if (material.transparent || material.opacity < .98 || material.emissive.getHex() !== 0) return;
    // Only test simple supporting surfaces. Exclude large merged scenery
    // and avoid evaluating all vertices of a complex mesh at load time.
    if (geometry.attributes.position.count > 10000) return;
    bounds.setFromObject(obj).getSize(size);
    if (baked.has(material) && geometry.attributes.uv1) {
      if (size.y < .36 && size.x*size.z >= .12) shelves.push(obj);
    } else if (!geometry.attributes.uv1 && material.metalness < .5
      && size.x >= .025 && size.z >= .025 && size.y >= .026 && Math.max(size.x,size.z,size.y) < .61) {
      pieces.push(obj);
    }
  });
  if (!shelves.length || !pieces.length) return;
  const ray = new THREE.Raycaster(new THREE.Vector3(),new THREE.Vector3(0,-1,0),0,.13);
  const probes: {uv:THREE.Vector2[]; light:THREE.Vector3; slope:THREE.Vector2}[] = [];
  const p = new THREE.Vector3();
  // Centre, ±X and ±Z. Avoid borrowing light from across a table edge.
  const offsets = [[0,0],[1,0],[-1,0],[0,1],[0,-1]];
  for(const mesh of pieces) {
    bounds.setFromObject(mesh).getSize(size);
    bounds.getCenter(p);
    const uv: THREE.Vector2[] = [];
    let shelf: THREE.Object3D | undefined;
    for(const [x,z] of offsets) {
      ray.ray.origin.set(p.x+x*(size.x*.51+.015),bounds.min.y+.046,p.z+z*(size.z*.51+.015));
      const hit = ray.intersectObjects(shelves,false)[0];
      if (x===0 && z===0) {
        if (!hit?.uv1) break;
        shelf = hit.object;
      }
      uv.push(hit?.uv1 && hit.object === shelf ? hit.uv1 : uv[0]);
    }
    if (!uv.length) continue;
    const material = mesh.material.clone();
    mesh.material = material;
    const light=new THREE.Vector3(), slope = new THREE.Vector2();
    const footprint = new THREE.Vector4(p.x,p.z,2/(size.x+.03),2/(size.z+.03));
    material.customProgramCacheKey = () => 'support-light';
    material.onBeforeCompile = shader => {
      shader.uniforms.uSupportLight = {value:light};
      shader.uniforms.uSupportGain = gain;
      shader.uniforms.uSlope = {value:slope};
      shader.uniforms.uFootprint = {value:footprint};
      shader.fragmentShader = `
        uniform vec4 uFootprint;
        uniform vec2 uSlope;
        uniform vec3 uSupportLight;
        uniform float uSupportGain;
      ` + shader.fragmentShader.replace(
        '#include <lights_fragment_maps>',`
          #include <lights_fragment_maps>
          mat3 eye = transpose(mat3(viewMatrix));
          vec3 facing = eye * geometryNormal;
          vec2 local = ((cameraPosition-eye*vViewPosition).xz - uFootprint.xy)*uFootprint.zw;
          float envelope = clamp(1.+dot(local,uSlope),.14,1.86);
          float profile = .42+.95*max(0.,facing.y)+.37*dot(uSlope,facing.xz);
          irradiance += uSupportLight*uSupportGain*profile*envelope;
        `);
    };
    probes.push({uv,light,slope});
  }
  if (!probes.length) return;
  // Cache the irradiance and a bounded spatial gradient. No extra
  // texture lookup on the GPU or new work when adjusting exposure.
  const energy = new Float32Array(5);
  const slopeOf = (plus:number,minus:number) => .84*(plus-minus)/(plus+minus+.014);
  return (rgb: Float32Array, w:number, h:number) => {
    for (const {uv, light, slope} of probes) {
      light.setScalar(0);
      for (let i=0;i<uv.length;i++) {
        const point = uv[i];
        const x = THREE.MathUtils.clamp(Math.floor(point.x*w),0,w-1);
        const y = THREE.MathUtils.clamp(Math.floor(point.y*h),0,h-1);
        const base = (y*w+x)*3;
        light.x += rgb[base];
        light.y += rgb[base+1];
        light.z += rgb[base+2];
        energy[i] = .2126*rgb[base]+.7152*rgb[base+1]+.0722*rgb[base+2];
      }
      light.multiplyScalar(1/uv.length);
      slope.set(slopeOf(energy[1],energy[2]),slopeOf(energy[3],energy[4]));
    }
  };
}
