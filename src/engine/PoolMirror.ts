import * as THREE from 'three';
import type { StagedRoom } from './RoomRenderer';
import type { WaterInstance } from './WaterAndFire';

// Each pool is a window into an inverted Room. Project into the plane's XZ
// rectangle, not the current screen. Looking around costs nothing, objects
// behind a turned head remain in the mirror, and the pool clips its own bed.
const project = /* glsl */ `
  uniform vec3 eye;
  uniform vec4 windowXZ;
  uniform float level;
  attribute vec3 finish;
  attribute vec3 indirect;
  uniform vec3 radiance[LIGHTS];
  varying vec3 tint,vLight;
  varying vec2 baked;
  void main(){
    float d=eye.y-level;
    float h=position.y-level;
    vec2 xz=(position.xz-windowXZ.xy)*d+(eye.xz-windowXZ.xy)*h;
    gl_Position=vec4(xz*windowXZ.zw,h-d,h+d);
    tint=finish;
    vLight=radiance[int(indirect.z)];
    baked=indirect.xy;
  }
`;

const illuminate = /* glsl */ `
  uniform sampler2D irradiance;
  uniform float strength;
  uniform vec3 daylight;
  varying vec3 tint,vLight;
  varying vec2 baked;
  void main() {
    vec3 fill=texture2D(irradiance,baked).rgb*(strength*step(0.,baked.x));
    vec3 light=max(daylight*.35,vec3(.021,.035,.061))+fill*vec3(1.24,1.18,.88);
    // HDR in an RGBA8 target. Transparent parts are filled by the active
    // sky in the main pass. Preserve coverage through the roughness mips.
    gl_FragColor=vec4(sqrt(max(vec3(0.),(light*tint+vLight)*.125)),1.);
  }
`;

export const poolGLSL = /* glsl */ `
  #ifdef ROOM_MIRROR
    uniform sampler2D uPoolImage;
    uniform vec4 uPoolWindow;
    uniform vec4 uPoolEye;
    uniform vec3 uPoolAxis;
    uniform float uPoolDensity;
    vec4 roomInPool(vec3 p, vec3 eye, vec3 ray, float footprint) {
      // On a perfectly flat facet, the lookup is the point itself. Offset
      // the lookup by a facet's change in slope. Keep the footprint
      // bounded on back-facing facets and very low, grazing views.
      float eyeHeight=max(.045,cameraPosition.y-p.y);
      vec2 bend=(ray.xz*eye.y+eye.xz*ray.y)/max(.09,eye.y*max(.04,ray.y));
      vec2 shift=bend*(eyeHeight*1.05/(eyeHeight+1.05));
      shift/=1.+length(shift)*3.6;
      vec2 uv=(p.xz-uPoolWindow.xy+shift)*uPoolWindow.zw*.5+.5;
      float mip=clamp(log2(uPoolDensity*max(.007,.8*footprint)),.72,3.2);
      float second=step(.0,dot(cameraPosition-uPoolEye.xyz,uPoolAxis));
      uv.y=(uv.y+second*uPoolEye.w)/(1.+uPoolEye.w);
      vec4 stamp=textureLod(uPoolImage,uv,mip);
      stamp.rgb*=stamp.rgb*(8./max(.15,stamp.a));
      // A small population of rougher facets throws the brightest
      // lights farther down the sight line. Filter in metres, not pixels.
      vec2 ax=eye.xz*uPoolWindow.zw*.5;
      ax.y/=1.+uPoolEye.w;
      float spread=log2(.064*uPoolDensity);
      vec4 halo=textureLod(uPoolImage,uv+ax*.083,spread)
               + textureLod(uPoolImage,uv-ax*.086,spread);
      vec3 scatter=halo.rgb*halo.rgb/max(1.,halo.a);
      stamp.rgb+=scatter*mix(.47,2.8,smoothstep(.009,.24,max(scatter.r,scatter.b)));
      return stamp;
    }
  #endif
`;

// Merge the opaque silhouettes once. The mirror needs the shapes of
// lanterns and window mullions, their circuits and the Room's existing
// irradiance atlas, not another PBR scene for every eye and every pool.
function gather(room: StagedRoom, floor: number) {
  const parts: THREE.Mesh<THREE.BufferGeometry,THREE.MeshStandardMaterial>[]=[];
  // Slot zero belongs to the non-emitting surfaces.
  const lamps = new Map<THREE.Material,number>();
  const sources: THREE.MeshStandardMaterial[]=[];
  for (const group of room.luminaires) for (const binding of group.emissives) {
    const mat=binding.material;
    if (!lamps.has(mat)) lamps.set(mat,sources.push(mat));
  }
  let count=0,indices=0;
  room.sceneRoot.updateWorldMatrix(true,true);
  const box = new THREE.Box3();
  room.sceneRoot.traverseVisible(node=>{
    if (!(node instanceof THREE.Mesh) || node instanceof THREE.InstancedMesh || node instanceof THREE.SkinnedMesh) return;
    if (!(node.material instanceof THREE.MeshStandardMaterial) || node.material.transparent) return;
    const g=node.geometry;
    if (!g.boundingBox) g.computeBoundingBox();
    if (!g.attributes.position || box.copy(g.boundingBox).applyMatrix4(node.matrixWorld).max.y<=floor) return;
    parts.push(node);
    count+=g.attributes.position.count;
    indices+=g.index?.count ?? g.attributes.position.count;
  });
  if (!count) return;
  const p = new Float32Array(3*count), c=new Uint8Array(3*count), iu=new Float32Array(3*count);
  const ib=count>65535 ? new Uint32Array(indices) : new Uint16Array(indices);
  const v=new THREE.Vector3(), normalMatrix=new THREE.Matrix3();
  let base=0,cursor=0;
  for (const obj of parts) {
    const {position,normal,uv1,color}=obj.geometry.attributes;
    const {matrixWorld,material}=obj;
    const index=obj.geometry.index;
    const baked=uv1 && (obj.userData.locusBakedIndirect || material.userData.locusBakedIndirect);
    const circuit=lamps.get(material) ?? 0;
    const albedo=material.color;
    const scale=material.map ? .34 : .85;
    normalMatrix.getNormalMatrix(matrixWorld);
    for (let i=0;i<position.count;i++) {
      const j=(base+i)*3;
      v.fromBufferAttribute(position,i).applyMatrix4(matrixWorld).toArray(p,j);
      const up=normal ? v.fromBufferAttribute(normal,i).applyNormalMatrix(normalMatrix).y : 0;
      const k=255*scale*(.79+.21*up);
      c[j]=Math.min(255,k*albedo.r*(color ? color.getX(i) : 1));
      c[j+1]=Math.min(255,k*albedo.g*(color ? color.getY(i) : 1));
      c[j+2]=Math.min(255,k*albedo.b*(color ? color.getZ(i) : 1));
      iu[j]=baked ? uv1.getX(i) : -1;
      iu[j+1]=baked ? uv1.getY(i) : -1;
      iu[j+2]=circuit;
    }
    if (index) for(let i=0;i<index.count;i++) ib[cursor++]=base+index.getX(i);
    else for(let i=0;i<position.count;i++) ib[cursor++]=base+i;
    base+=position.count;
  }
  const geometry=new THREE.BufferGeometry();
  geometry.setIndex(new THREE.BufferAttribute(ib,1));
  geometry.setAttribute('position',new THREE.BufferAttribute(p,3));
  geometry.setAttribute('finish',new THREE.BufferAttribute(c,3,true));
  geometry.setAttribute('indirect',new THREE.BufferAttribute(iu,3));
  return {geometry,sources};
}

function receiver({material,mesh}: WaterInstance, small:boolean) {
  mesh.updateWorldMatrix(true,false);
  const bounds=new THREE.Box3().setFromObject(mesh);
  const centre=bounds.getCenter(new THREE.Vector3());
  const size=bounds.getSize(new THREE.Vector3());
  // Leave 52 cm per edge for displaced lookups and their filter
  // footprints. Both eyes share one vertically stacked texture.
  const width=size.x+1.04, height=size.z+1.04;
  const span=new THREE.Vector4(centre.x,centre.z,2/width,2/height);
  const density=(small ? 432 : 896)/Math.max(width,height);
  const w=Math.ceil(width*density), h=Math.ceil(height*density);
  const target=new THREE.WebGLRenderTarget(w,h,{
    generateMipmaps:true,minFilter:THREE.LinearMipmapLinearFilter,
  });
  const middle=new THREE.Vector4();
  const axis=new THREE.Vector3();
  material.defines.ROOM_MIRROR=1;
  Object.assign(material.uniforms,{
    uPoolImage:{value:target.texture},uPoolWindow:{value:span},
    uPoolEye:{value:middle},uPoolAxis:{value:axis},uPoolDensity:{value:density},
  });
  return {bounds,level:centre.y,span,target,middle,axis,w,h,density,
    sky:material.uniforms.uSkyTint.value as THREE.Vector3,
    lastSky:new THREE.Vector3(),left:new THREE.Vector3(),right:new THREE.Vector3(),dirty:true};
}

export function poolMirrors(room: StagedRoom, small:boolean) {
  const pools=room.waterInstances.filter(w=>w.material.defines.POOL_RIPPLES);
  if (!pools.length) return;
  const survey=gather(room,Math.min(...pools.map(w=>w.mesh.position.y)));
  if(!survey) return;
  const {geometry,sources}=survey;
  const receivers=pools.map(w=>receiver(w,small));
  const scene=new THREE.Scene(),camera=new THREE.Camera();
  const lamps=Array.from({length:sources.length+1},()=>new THREE.Color(0));
  const uniforms={
    eye:{value:new THREE.Vector3()},level:{value:0},windowXZ:{value:new THREE.Vector4()},
    irradiance:room.bakedMapUniform, strength:room.bakedScaleUniform, radiance:{value:lamps},
    daylight:{value:new THREE.Vector3()},
  };
  const material=new THREE.ShaderMaterial({
    defines:{LIGHTS:lamps.length},uniforms,vertexShader:project,fragmentShader:illuminate,
    side:THREE.DoubleSide, toneMapped:false,
  });
  const mesh=new THREE.Mesh(geometry,material);
  mesh.frustumCulled=false;
  scene.add(mesh);
  const clip=new THREE.Matrix4(), frustum=new THREE.Frustum();
  const left=new THREE.Vector3(),right=new THREE.Vector3(),clear=new THREE.Color();
  const visible=(c:THREE.Camera,b:THREE.Box3)=>frustum.setFromProjectionMatrix(
    clip.multiplyMatrices(c.projectionMatrix,c.matrixWorldInverse)).intersectsBox(b);
  function capture(renderer:THREE.WebGLRenderer,r:typeof receivers[number],stereo:boolean){
    const {target,w,h}=r;
    const xr=renderer.xr.enabled, auto=renderer.autoClear;
    const previous=renderer.getRenderTarget(), alpha=renderer.getClearAlpha();
    const face=renderer.getActiveCubeFace(),mip=renderer.getActiveMipmapLevel();
    const shadows=renderer.shadowMap.needsUpdate;
    renderer.getClearColor(clear);
    try {
      renderer.xr.enabled=false;
      renderer.shadowMap.needsUpdate=false;
      renderer.setClearColor(0,0);
      renderer.autoClear=false;
      target.setSize(w,stereo ? h*2 : h);
      uniforms.windowXZ.value.copy(r.span);
      uniforms.level.value=r.level;
      uniforms.daylight.value.copy(r.sky);
      for(let i=0;i<sources.length;i++) {
        lamps[i+1].copy(sources[i].emissive).multiplyScalar(sources[i].emissiveIntensity);
      }
      for (let i=0;i<=(stereo ? 1 : 0);i++) {
        uniforms.eye.value.copy(i ? right : left);
        target.viewport.set(0,i*h,w,h);
        target.texture.generateMipmaps=!stereo || i===1;
        renderer.setRenderTarget(target);
        if(!i) renderer.clear();
        renderer.render(scene,camera);
      }
    } finally {
      target.texture.generateMipmaps=true;
      renderer.setRenderTarget(previous,face,mip);
      renderer.setClearColor(clear,alpha);
      renderer.autoClear=auto;
      renderer.shadowMap.needsUpdate=shadows;
      renderer.xr.enabled=xr;
    }
  }
  return {
    invalidate() {for(const r of receivers) r.dirty=true;},
    update(renderer:THREE.WebGLRenderer,eye:THREE.Camera) {
      const stereo=renderer.xr.isPresenting ? renderer.xr.getCamera().cameras : null;
      const first=stereo?.[0] ?? eye,second=stereo?.[1] ?? first;
      left.setFromMatrixPosition(first.matrixWorld);
      right.setFromMatrixPosition(second.matrixWorld);
      const two=first!==second;
      for (const r of receivers) {
        if (Math.min(left.y,right.y)<r.level+.008) continue;
        if (!visible(first,r.bounds) && !(two && visible(second,r.bounds))) continue;
        // Suppress tracking noise below 0.4 of a reflection texel.
        const tol=.16/(r.density*r.density);
        if (!r.dirty && r.middle.w===Number(two) && r.left.distanceToSquared(left)<tol &&
            r.right.distanceToSquared(right)<tol && r.lastSky.distanceToSquared(r.sky)<.00004) continue;
        capture(renderer,r,two);
        r.left.copy(left); r.right.copy(right); r.lastSky.copy(r.sky);
        r.axis.subVectors(right,left);
        r.middle.set((left.x+right.x)/2,(left.y+right.y)/2,(left.z+right.z)/2,Number(two));
        r.dirty=false;
      }
    },
    dispose() {
      for (const r of receivers) r.target.dispose();
      geometry.dispose();
      material.dispose();
    },
  };
}
