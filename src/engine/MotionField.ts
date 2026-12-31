import { flightMargin } from '../core/navigation';
import { seaSpectrum } from './SeaSpectrum';
import * as THREE from 'three';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import type { FieldTransfer } from '../core/ModelTransfers';
import type { MotionFieldSpec, RoomManifest } from '../types/catalog';
import { fieldFragment, fieldVertex } from './Underwater';

const stride = 24;
// Keep the relative pace of slow swimmers. Soften fast schools a little
// more. Counter-rotating lanes often begin at the same azimuth: let one
// group lead into view instead of superimposing their silhouettes on entry.
export function swimTiming(spin:number, pulsing=false) {
  const speed = Math.abs(spin);
  const rate = .32 / (1 + Math.max(0,speed-.2) * 1.22);
  const lead = pulsing ? 0 : Math.min(1,Math.max(0,(speed-.16)*16))*(spin>0 ? .49 : .18);
  return {rate,lead};
}
const attributes = [
  ['position', 0, 3], ['orbit', 3, 1], ['surface', 4, 4], ['pigment', 8, 4],
  ['sway', 12, 4], ['travelUV', 16, 4], ['pivotPulse', 20, 4],
] as const;

// Mirror the shader's rigid orbit once per school, before Three tests the
// frustum for either eye. The displacement allowance covers the entire cycle.
function fieldBounds(geometry: THREE.BufferGeometry, lo: Float32Array, scale: Float32Array,
                     placement: number, extension: THREE.Vector4) {
  const hi = (i: number,bits=16)=>lo[i]+scale[i]*(2**bits-1)/65535;
  const amplitude = (i: number, bits: number)=>Math.max(Math.abs(lo[i]),Math.abs(hi(i,bits)));
  const x=lo[0]+scale[0]*.5, z=lo[2]+scale[2]*.5;
  const center=new THREE.Vector3(x,lo[1]+scale[1]*.5,z);
  const half=new THREE.Vector3(scale[0]*.5+amplitude(12,11),
    scale[1]*.5+amplitude(13,11)+amplitude(18,12),scale[2]*.5+amplitude(14,11)).addScalar(.01);
  const radius=half.length();
  const mixed=scale[3] || scale[20] || scale[21] || scale[22] || scale[23];
  const spin=Math.abs(lo[3])>.00001;
  const sector=(placement-2)*Math.PI*.25;
  // School members can drift 26 cm vertically and shift 0.014 radians
  // either side of the group path. Enclose those excursions for both eyes.
  const extra = spin || mixed ? .26+.014*(Math.hypot(x,z)+radius+
    Math.hypot(amplitude(20,16),amplitude(21,16))) : 0;
  const sphere=geometry.boundingSphere=new THREE.Sphere(center,radius+.01+extra);
  const clamp=(n:number)=>Math.min(1,Math.max(-1,n*Math.SQRT2));
  if (mixed) {
    // Variable-speed vertices can sweep a wider envelope than a rigid school.
    sphere.radius+=Math.hypot(x,z)+Math.hypot(amplitude(20,16),amplitude(21,16))+extension.length();
    center.x=center.z=0;
    return null;
  }
  const update=(t:number)=>{
    let sx=Math.sin(sector), sz=-Math.cos(sector);
    if (spin) {
      const a=lo[3]*(t+lo[22]*Math.sin(t*lo[23]));
      const c=Math.cos(a), s=Math.sin(a);
      center.x=c*(x+lo[20])+s*(z+lo[21]);
      center.z=c*(z+lo[21])-s*(x+lo[20]);
      sx=c*lo[20]+s*lo[21]+.00001;
      sz=c*lo[21]-s*lo[20]+.00001;
      const length=Math.hypot(sx,sz);
      sx/=length; sz/=length;
    } else {
      center.x=x; center.z=z;
    }
    if (placement>1) {
      center.x+=clamp(sx)*(sx<0?extension.x:extension.y);
      center.z+=clamp(sz)*(sz<0?extension.z:extension.w);
    }
  };
  return {update, center, half:spin ? null : half};
}

// The staging group is owned and disposed together with the rest of the View.
// Fetches can complete in parallel, but never attach a stale patch to a new View.
export async function loadMotionField(spec: MotionFieldSpec, room: RoomManifest, root: THREE.Group,
  yaw: number, ground: number, sky: THREE.ShaderMaterial, textures: THREE.Texture[],
  transfer: FieldTransfer | undefined, cancelled?: () => boolean) {
  if (!transfer) throw new Error('Missing animation data');
  const wet = spec.underwater;
  const group = new THREE.Group();
  group.name = 'Animated field';
  root.add(group);
  const toWorld = new THREE.Matrix3().setFromMatrix4(new THREE.Matrix4().makeRotationY(yaw));
  const toField = toWorld.clone().transpose();
  const roomBox = new THREE.Box3(new THREE.Vector3(...room.bounds.min), new THREE.Vector3(...room.bounds.max));
  const local = roomBox.clone().applyMatrix4(new THREE.Matrix4().makeRotationY(-yaw));
  const extension = new THREE.Vector4(
    Math.max(0,-local.min.x - .5*spec.spanMeters[0]), Math.max(0,local.max.x - .5*spec.spanMeters[0]),
    Math.max(0,-local.min.z - .5*spec.spanMeters[1]), Math.max(0,local.max.z - .5*spec.spanMeters[1]),
  );
  // The user can fly past a seated installation's finite tank. Extend the
  // distant shell beyond all four flight corners, including an oblique room,
  // and leave three optical lengths for the bed to fade out into open water.
  const travelRadius = Math.hypot(Math.max(-room.bounds.min[0],room.bounds.max[0]) + flightMargin,
    Math.max(-room.bounds.min[2],room.bounds.max[2]) + flightMargin);
  const outer = wet ? travelRadius + 3 / Math.max(.045,Math.min(...wet.extinction)) : 0;
  const dry = room.underwaterInterior?.dry !== false;
  const boxes = room.underwaterInterior?.boxes ?? [{minMeters:room.bounds.min,maxMeters:room.bounds.max}];
  const air = { value: dry ? Math.min(8,boxes.length) : 0 };
  const airMins = new Float32Array(24), airMaxs = new Float32Array(24);
  for (const [i,b] of boxes.slice(0,8).entries()) {
    airMins.set(b.minMeters,i*3);
    airMaxs.set(b.maxMeters,i*3);
  }
  const waves = seaSpectrum();
  textures.push(waves.slope,waves.height);
  const ext = {value:extension.clone()};
  const shared = {
    uSwells:{value:waves.slope}, uDisplacement:{value:waves.height}, uExtend:ext, uAir:air, uAirMin:{value:airMins}, uAirMax:{value:airMaxs},
    uSwimTime:{value:0}, uTime:sky.uniforms.uTime, uSpeed:{value:spec.speed}, uNoise:sky.uniforms.uNoise, uPlate:sky.uniforms.uPanoDay,
    uSun:sky.uniforms.uSunDir, uStorm:sky.uniforms.uStorm, uGrade:sky.uniforms.uPanoramaGrade,
    uToField:{value:toField}, uGround:{value:ground},
    uExtinction:{value:new THREE.Vector3(...(wet?.extinction ?? [0,0,0]))},
    uWater:{value:new THREE.Vector4(wet?.surfaceMeters ?? 0, wet?.caustics ?? 0, wet?.shafts ?? 0, wet?.roomInfluence ?? 0)},
  };
  await MeshoptDecoder.ready;
  const buffers = await transfer.buffers;
  const submerged: THREE.Mesh[]=[];
  const sea: THREE.ShaderMaterial[]=[];
  const sectors: {mesh:THREE.Mesh, center:THREE.Vector3, half:THREE.Vector3}[]=[];
  const fieldToWorld = new THREE.Matrix4().makeRotationY(yaw).setPosition(0,ground,0);
  const projection = new THREE.Matrix4();
  const left = new THREE.Frustum(), right = new THREE.Frustum(), box = new THREE.Box3();
  function setEye(frustum:THREE.Frustum, camera:THREE.Camera) {
    projection.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse);
    frustum.setFromProjectionMatrix(projection.multiply(fieldToWorld));
  }
  const orbitBounds: ((t:number)=>void)[]=[];
  const stationaryBounds: ((t:number)=>void)[]=[];
  let triangles = 0;
  for (const block of buffers) {
    let offset = 0;
    while(offset < block.byteLength) {
      if (cancelled?.()) throw new Error('Cancelled');
      const [nv,ni,vSize,iSize,placement] = new Uint32Array(block,offset,5);
      offset+=20;
      const lo = new Float32Array(block,offset,stride).slice();
      const range = new Float32Array(block,offset+stride*4,stride).slice();
      offset+=stride*8;
      triangles += ni/3;
      if (!nv || nv>2_000_000 || !ni || ni%3 || ni>12_000_000 ||
          triangles>transfer.triangles || offset+vSize+iSize>block.byteLength)
        throw new Error('Invalid animation batch');
      const verts = new Uint16Array(nv*stride);
      MeshoptDecoder.decodeVertexBuffer(new Uint8Array(verts.buffer),nv,2*stride,
        new Uint8Array(block,offset,vSize));
      offset+=vSize;
      const indices = nv<65536 ? new Uint16Array(ni) : new Uint32Array(ni);
      MeshoptDecoder.decodeIndexBuffer(new Uint8Array(indices.buffer),ni,indices.BYTES_PER_ELEMENT,
        new Uint8Array(block,offset,iSize));
      offset=(offset+iSize+3)&~3;
      const vertexData = new THREE.InterleavedBuffer(verts,stride);
      const geometry = new THREE.BufferGeometry();
      for (const [key,base,size] of attributes)
        geometry.setAttribute(key,new THREE.InterleavedBufferAttribute(vertexData,size,base,true));
      geometry.setIndex(new THREE.BufferAttribute(indices,1));
      // pack_field.mjs isolates water triangles as required by the LFM1 contract.
      const surface = lo[7] === 1 && range[7] === 0;
      const shell = !!wet && placement < 2 && lo[7] < .5;
      const extent = Math.max(1, Math.min(range[0],range[2]) * .5);
      const enlarge = shell ? Math.max(1, outer / extent) : 1;
      const {rate,lead} = wet ? swimTiming(lo[3],lo[23]>0) : {rate:1,lead:0};
      const mat = new THREE.ShaderMaterial({
        defines: surface ? {SURFACE:1} : shell ? {SHELL:1} : {},
        uniforms:{...shared,uBase:{value:lo},uScale:{value:range},uPlacement:{value:placement},
          uOrbitRate:{value:rate},uOrbitLead:{value:lead},
          uRim:{value:new THREE.Vector2(extent,enlarge)}},
        vertexShader:fieldVertex,fragmentShader:fieldFragment,
        side:THREE.DoubleSide,
      });
      if (surface) {
        mat.forceSinglePass = true;
        sea.push(mat);
      }
      const mesh=new THREE.Mesh(geometry,mat);
      const bounds=fieldBounds(geometry,lo,range,placement,ext.value);
      if (shell && geometry.boundingSphere) geometry.boundingSphere.radius *= enlarge;
      if (bounds) {
        bounds.update(lead);
        if (bounds.half) {
          stationaryBounds.push(bounds.update);
          if (placement>1) sectors.push({mesh,center:bounds.center,half:bounds.half});
        } else orbitBounds.push(t=>bounds.update(t*rate+lead));
      }
      // Shade nearby reef before the opaque distant shell for early depth rejection.
      mesh.renderOrder = surface ? 2 : placement < 2 ? 3 : 0;
      mesh.name='Motion sector '+placement;
      // The field surface is opaque from the air. Skip fully submerged
      // batches, including maximum wave displacement, when flying above it.
      const yMotion=(i:number,b:number)=>Math.max(Math.abs(lo[i]),Math.abs(lo[i]+range[i]*(2**b-1)/65535));
      // Only orbiting fish get the added lift in fieldVertex. Padding all
      // batches would leave the tallest kelp drawing through opaque water.
      const lift = rate < 1 && (Math.abs(lo[3]) > .00001 || range[3]) ? .26 : 0;
      const top = lo[1] + range[1] + yMotion(13,11) + yMotion(18,12) + lift;
      if (wet && !surface && top <= wet.surfaceMeters) submerged.push(mesh);

      group.add(mesh);
    }
  }
  if (triangles!==transfer.triangles) throw new Error('Incomplete animation data');
  const airCount=air.value;
  return {
    update(eyeY:number,camera:THREE.Camera, stereo:THREE.ArrayCamera|null, swimTime:number){
      const under=!wet || eyeY<ground+wet.surfaceMeters+.7;
      const crossing=!!wet && Math.abs(eyeY-ground-wet.surfaceMeters)<.7;
      for (const surface of sea) surface.transparent=crossing;
      for(const s of sectors) s.mesh.visible=true;
      for(const mesh of submerged) mesh.visible=under;
      // Bounds and vertex orbits must use the same phase in both eyes.
      shared.uSwimTime.value=swimTime;
      const t=spec.speed * swimTime;
      for (const update of orbitBounds) update(t);
      // Tall, narrow groups of kelp have very loose bounding spheres.
      // Test the entire sway envelope against both eye frusta, never
      // just the preview camera or a midpoint between the lenses.
      if (stereo && stereo.cameras.length!==2) return;
      setEye(left,stereo?.cameras[0] ?? camera);
      if(stereo) setEye(right,stereo.cameras[1]);
      for(const s of sectors) {
        if (!s.mesh.visible) continue;
        box.min.subVectors(s.center,s.half);
        box.max.addVectors(s.center,s.half);
        s.mesh.visible=left.intersectsBox(box) || (!!stereo && right.intersectsBox(box));
      }
    },
    setVista(enabled:boolean){
      if (enabled) ext.value.setScalar(0); else ext.value.copy(extension);
      // Recompute the stationary sectors only when the room footprint changes.
      for(const update of stationaryBounds) update(0);
      air.value=enabled?0:airCount;
    },
  };
}
