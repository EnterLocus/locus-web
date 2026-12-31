import * as THREE from 'three';
import { cliffProbe } from './CliffProbe';

// An orthographic depth survey in the two directions that matter to a
// fixed daylight landscape: towards the sun, and towards the open sky.
// Reuse the same maps in both eyes, independent of head motion and the
// smaller dynamic Room shadow camera. Small motion is inside the penumbra.
class Projection {
  readonly depth: Float32Array;
  readonly matrix: THREE.Matrix4;

  constructor(readonly size:number, readonly span:number, center:THREE.Vector3, dir:THREE.Vector3) {
    this.depth=new Float32Array(size*size).fill(-256);
    const axis = Math.abs(dir.y)>.99 ? new THREE.Vector3(0,0,1) : new THREE.Vector3(0,1,0);
    const x = axis.cross(dir).normalize();
    const y = dir.clone().cross(x);
    const r = size/span;
    this.matrix = new THREE.Matrix4().set(
      x.x*r,x.y*r,x.z*r, size*.5-center.dot(x)*r,
      y.x*r,y.y*r,y.z*r, size*.5-center.dot(y)*r,
      dir.x,dir.y,dir.z, -center.dot(dir),
      0,0,0,1,
    );
  }

  private triangle(p:Float32Array,a:number,b:number,c:number):void {
    const ax=p[a],ay=p[a+1],az=p[a+2];
    const x0=Math.max(0,Math.ceil(Math.min(ax,p[b],p[c])-.5));
    const x1=Math.min(this.size-1,Math.floor(Math.max(ax,p[b],p[c])-.5));
    const y0=Math.max(0,Math.ceil(Math.min(ay,p[b+1],p[c+1])-.5));
    const y1=Math.min(this.size-1,Math.floor(Math.max(ay,p[b+1],p[c+1])-.5));
    if(x0>x1||y0>y1)return;
    const dx=p[b]-ax, dy=p[b+1]-ay, dz=p[b+2]-az;
    const ex=p[c]-ax, ey=p[c+1]-ay, ez=p[c+2]-az;
    const det=dx*ey-dy*ex;
    if(Math.abs(det)<1e-7)return;
    const du=ey/det, dv=-dy/det;
    for(let y=y0;y<=y1;y++){
      let u=((x0+.5-ax)*ey-(y+.5-ay)*ex)/det;
      let v=((y+.5-ay)*dx-(x0+.5-ax)*dy)/det;
      let k=y*this.size+x0;
      for(let x=x0;x<=x1;x++,k++,u+=du,v+=dv) {
        if(u<0 || v<0 || u+v>1)continue;
        this.depth[k]=Math.max(this.depth[k],az+u*dz+v*ez);
      }
    }
  }

  project(mesh:THREE.Mesh):void {
    const g=mesh.geometry, attr=g.getAttribute('position');
    const matrix=new THREE.Matrix4().multiplyMatrices(this.matrix,mesh.matrixWorld);
    const samples=new Float32Array(attr.count*3);
    const v=new THREE.Vector3();
    for(let i=0;i<attr.count;i++)v.fromBufferAttribute(attr,i).applyMatrix4(matrix).toArray(samples,3*i);
    const ids=g.index?.array;
    if(ids)for(let i=0;i<ids.length;i+=3)this.triangle(samples,ids[i]*3,ids[i+1]*3,ids[i+2]*3);
    else for(let i=0;i<samples.length;i+=9)this.triangle(samples,i,i+3,i+6);
  }
}

const sample = /* glsl */ `
  uniform highp sampler2D treeDepth;
  uniform mat4 treeSun, treeSky;
  uniform float treeStorm;
  float screenEdge(vec2 p){
    return 1. - smoothstep(.397,.495,max(abs(p.x-.5),abs(p.y-.5)));
  }
  vec2 shadeAt(vec3 P,vec3 N) {
    float size = float(textureSize(treeDepth,0).x);
    vec3 a=(treeSun*vec4(P+.067*N,1.)).xyz;
    vec3 b=(treeSky*vec4(P+.054*N,1.)).xyz;
    float sun=0.,sky=0.;
    // The first two bytes hold receiver-test depth. Near the ground the
    // broad crown term replaces the hard edge of a far-away occluder.
    float low=1.-smoothstep(.25,3.,b.z);
    vec2 uv=a.xy/size;
    vec2 radius=vec2(.118,.037)/70.;
    vec2 ortho=vec2(-radius.y,radius.x);
    float lod=log2(size*(.235/70.));
    float crown=textureLod(treeDepth,uv+radius,lod).a+textureLod(treeDepth,uv-radius,lod).a+
                textureLod(treeDepth,uv+ortho,lod).a+textureLod(treeDepth,uv-ortho,lod).a;
    // A weighted receiver filter keeps the contact attached to the roots.
    vec2 f=fract(a.xy)-.5;
    vec2 cell=floor(a.xy)-1.;
    vec2 w0=.5*(.5-f)*(.5-f),w1=.75-f*f,w2=.5*(.5+f)*(.5+f);
    for(int i=0;i<=2;i++){
      for(int j=0;j<=2;j++){
        vec2 delta=vec2(float(i),float(j));
        vec2 weight=vec2(i==0?w0.x:i==1?w1.x:w2.x,j==0?w0.y:j==1?w1.y:w2.y);
        vec4 packedDepth=texelFetch(treeDepth,ivec2(clamp(cell+delta,vec2(0.),vec2(size-1.))),0);
        float z=dot(packedDepth.rg,vec2(255.,255./256.))-128.;
        sun+=smoothstep(.005,.126,z-a.z)*weight.x*weight.y*(1.-low*packedDepth.a);
      }
    }
    vec2 base=b.xy/size;
    for(int i=0;i<4;i++){
      vec2 delta = vec2(float(i%2)-.5,float(i/2)-.5);
      float h=textureLod(treeDepth,base+delta*(.136/70.),.91).b*16.-4.;
      sky+=smoothstep(.0,.47,h-b.z);
    }
    sun=min(1.,sun+.22*low*crown);
    return vec2(sun*screenEdge(a.xy/size),sky*.25*screenEdge(b.xy/size));
  }
`;

const response = /* glsl */ `
  {
    mat3 frame = transpose(mat3(viewMatrix));
    vec3 P = cameraPosition - frame*vViewPosition;
    vec2 cover = shadeAt(P,frame*nonPerturbedNormal);
    vec3 occlusion = mix(vec3(1.),vec3(.62,.68,.79),cover.y);
    // Preserve the facets painted into these Views. The panorama IBL is
    // exposed for an interior, so the landscape receives less diffuse fill.
    reflectedLight.indirectDiffuse *= occlusion*vec3(.46,.525,.63);
    reflectedLight.indirectSpecular *= .6*occlusion;
    reflectedLight.directDiffuse *= mix(.48, .046, cover.x*(1.-.55*treeStorm));
    reflectedLight.directSpecular *= .65*(1.-cover.x);
    reflectedLight.indirectDiffuse+=vec3(.014,.026,.044)*cover.x;
  }
`;

/** A fixed light has no clock-dependent shadow. Only project the props
 * still present in the world group after the sky units were reparented. */
export function shadeCanopy(root:THREE.Object3D, terrain:Set<string>, sun:THREE.Vector3,
                            storm:THREE.IUniform, centerY:number, small:boolean):THREE.DataTexture {
  const size = small ? 1024 : 1536;
  const center = new THREE.Vector3(0,centerY,0);
  const beam = new Projection(size,70,center,sun);
  const sky = new Projection(size,70,center,new THREE.Vector3(0,1,0));
  const receivers = new Set<THREE.MeshStandardMaterial>();
  root.traverse(obj=>{
    if(!(obj instanceof THREE.Mesh))return;
    let opaque=false;
    for (const mat of Array.isArray(obj.material)?obj.material:[obj.material]) {
      if (!(mat instanceof THREE.MeshStandardMaterial) || mat.transparent) continue;
      opaque=true;
      receivers.add(mat);
    }
    if(!opaque)return;
    for(let n:THREE.Object3D|null=obj;n;n=n.parent)if(terrain.has(n.name))return;
    beam.project(obj);
    sky.project(obj);
  });
  // RG is signed depth at 1/256 m. B records nearby vertical cover and A
  // the portion of the sun occluder high enough for a broad penumbra.
  const values = new Uint8ClampedArray(4*size*size);
  const dy=beam.matrix.elements[5]*70/size;
  for(let y=0,k=0;y<size;y++){
    const elevation=(y+.5-size*.5)*(70/size)*dy;
    for (let x=0;x<size;x++,k++) {
      const z=beam.depth[k];
      const code=Math.max(0,Math.min(65535,Math.round((z+128)*256)));
      values[4*k]=code>>8;
      values[4*k+1]=code&255;
      values[4*k+2]=(sky.depth[k]+4)*(255/16);
      values[4*k+3]=255*THREE.MathUtils.smoothstep(elevation+z*sun.y,1.25,5.);
    }
  }
  const map = new THREE.DataTexture(new Uint8Array(values.buffer),size,size);
  map.generateMipmaps=true;
  map.minFilter=THREE.LinearMipmapLinearFilter;
  map.magFilter=THREE.LinearFilter;
  map.needsUpdate=true;
  for (const mat of receivers) {
    const prior=mat.onBeforeCompile;
    const key=mat.customProgramCacheKey();
    mat.customProgramCacheKey=()=>key+'-canopy';
    mat.onBeforeCompile=(shader,renderer)=>{
      prior.call(mat,shader,renderer);
      Object.assign(shader.uniforms,{
        treeDepth:{value:map},treeSun:{value:beam.matrix},treeSky:{value:sky.matrix},treeStorm:storm,
      });
      shader.fragmentShader=sample+shader.fragmentShader.replace('#include <aomap_fragment>',
        '#include <aomap_fragment>\n'+response);
    };
  }
  return map;
}

/**
 * One top-down survey for height, directional penumbra and contact.
 * An animated sun can sample it from either eye, even outside the Room's
 * orthographic shadow map. Rebuilds only with the landscape, not the clock.
 */
export function shadeTidalLandscape(root: THREE.Object3D, terrain: Set<string>,
    sky: THREE.ShaderMaterial, yaw: number, centerY: number, small: boolean) {
  const size = small ? 1024 : 2048;
  const span = 172;
  const origin=new THREE.Vector3(0,centerY,0);
  const up=new THREE.Vector3(0,1,0);
  const project = new Projection(size,span,origin,up);
  const closeSize=small ? 768 : 1536;
  const closeSpan=36;
  const outcrops:THREE.Mesh[]=[];
  const faceMaterials=new Set<THREE.Material>();
  const groundField=new Projection(closeSize,closeSpan,origin,up);
  const objects=new Projection(closeSize,closeSpan,origin,up);
  const terrainMats = new Set<THREE.MeshStandardMaterial>();
  const props = new Set<THREE.MeshStandardMaterial>();
  root.traverse(obj=>{
    if (!(obj instanceof THREE.Mesh)) return;
    let bed=false;
    for (let p: THREE.Object3D|null=obj; p; p=p.parent) if (terrain.has(p.name)) bed=true;
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
    for (const mat of mats) {
      if (!(mat instanceof THREE.MeshStandardMaterial)) continue;
      (bed ? terrainMats : props).add(mat);
    }
    if (bed) {
      groundField.project(obj);
    } else if (mats.some(mat=>!mat.transparent)) {
      if (!obj.geometry.boundingBox) obj.geometry.computeBoundingBox();
      const b = obj.geometry.boundingBox.clone().applyMatrix4(obj.matrixWorld);
      if (b.max.x > -span/2 && b.min.x < span/2 && b.max.z > -span/2 && b.min.z < span/2) {
        project.project(obj);
        if (obj.material instanceof THREE.MeshStandardMaterial && !obj.material.transparent
          && !obj.material.alphaTest && b.min.y<centerY-.62 && b.max.y>centerY+.1) {
          outcrops.push(obj);
          faceMaterials.add(obj.material);
        }
        if (b.max.x > -closeSpan/2 && b.min.x < closeSpan/2 &&
            b.max.z > -closeSpan/2 && b.min.z < closeSpan/2 && b.max.y-centerY < 4.6) {
          objects.project(obj);
        }
      }
    }
  });
  // At 2.3 cm per cell, a curled twig still leaves a soft contact.
  // Encode height above the local slope, not absolute height. Material
  // receivers and casting objects are no longer needed after this pass.
  const contactField=new Uint8Array(closeSize*closeSize);
  for(let i=0;i<contactField.length;i++) {
    if (groundField.depth[i] < -100) continue;
    const h=objects.depth[i]-groundField.depth[i];
    if(h>.002) contactField[i]=Math.min(255,18+450*h);
  }
  const contacts=new THREE.DataTexture(contactField,closeSize,closeSize,THREE.RedFormat);
  contacts.generateMipmaps=true;
  contacts.minFilter=THREE.LinearMipmapLinearFilter;
  contacts.magFilter=THREE.LinearFilter;
  contacts.needsUpdate=true;
  // The two scales separate a log a few centimetres high from a tall crown.
  // Empty cells filter to zero, so lower mips naturally approximate coverage.
  const data = new Uint8ClampedArray(4*size*size);
  for (let i=0; i<project.depth.length; i++) {
    const h=project.depth[i];
    data[4*i] = (h+1.5)*51;
    data[4*i+1] = (h+1.5)*9;
    data[4*i+2] = h>-100 ? 255 : 0;
    data[4*i+3] = 255*THREE.MathUtils.smoothstep(h,1.5,11);
  }
  const map = new THREE.DataTexture(new Uint8Array(data.buffer),size,size);
  map.generateMipmaps = true;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.magFilter = THREE.LinearFilter;
  map.needsUpdate = true;
  const yawBasis = new THREE.Vector2(Math.cos(yaw), Math.sin(yaw));
  for (const mat of [...terrainMats,...props]) {
    const ground = terrainMats.has(mat);
    const leaf = !ground && mat.alphaTest>0;
    if (leaf) mat.alphaToCoverage = true;
    const prior=mat.onBeforeCompile;
    const stone=faceMaterials.has(mat);
    const matte=small && !ground && !stone && !mat.transparent && !mat.metalness && mat.roughness>.7 &&
      (!(mat instanceof THREE.MeshPhysicalMaterial) ||
        !(mat.sheen || mat.transmission || mat.anisotropy || mat.clearcoat || mat.iridescence));
    if(small && leaf && mat.map)mat.map.anisotropy=Math.min(mat.map.anisotropy,2);
    const key=mat.customProgramCacheKey()+(small?'-compact':'')+(matte?'-matte':'');
    mat.customProgramCacheKey=()=>key+'-coastal-'+(ground?'ground':leaf?'leaf':stone?'rock':'prop');
    mat.onBeforeCompile=(shader,renderer)=>{
      prior.call(mat,shader,renderer);
      Object.assign(shader.uniforms, {
        coastContact: {value:contacts}, coastArea: {value:closeSpan},
        coastalDepth: {value:map}, coastYaw: {value:yawBasis},
        coastStorm:sky.uniforms.uStorm, coastSun:sky.uniforms.uSunDir,
        coastCenter: {value:centerY}, coastSpan: {value:span},
      });
      if (small)shader.defines!.COAST_COMPACT=1;
      if (small && leaf && matte) shader.defines!.FINE_FOLIAGE=1;
      if (matte) {
        // The leaf cards overlap many times per eye. Keep the same diffuse
        // sky probe, hemisphere and sun, then apply the survey and weather.
        // No second, glossy probe or punctual-light loops for dry vegetation.
        shader.fragmentShader=shader.fragmentShader.replace(
          /#include <lights_physical_fragment>[\s\S]*?vec3 outgoingLight = [^;]*;/, matteLighting);
      }
      if (stone) shader.fragmentShader=shader.fragmentShader
        .replace('#include <map_fragment>', projectedStone)
        .replace('#include <normal_fragment_maps>', `
          vec3 smoothNormal=normal;
          #include <normal_fragment_maps>
          #ifdef USE_MAP
            normal=normalize(mix(normal,smoothNormal,.74*weathered));
          #endif
        `);
      shader.fragmentShader = coastalLight+shader.fragmentShader.replace(
        '#include <opaque_fragment>',
        (ground ? groundShade : leaf ? needleLight : cliffLight)+'\n#include <opaque_fragment>');
    };
  }
  return {map,span,contacts,cliffs:cliffProbe(outcrops,centerY,small)};
}

const matteLighting = /* glsl */ `
  vec3 irradiance=ambientLightColor;
  #if NUM_HEMI_LIGHTS > 0
    irradiance += getHemisphereLightIrradiance(hemisphereLights[0], normal);
  #endif
  #if NUM_DIR_LIGHTS > 0
    float visibility=1.;
    #if !defined(FINE_FOLIAGE) && defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
      if(receiveShadow){
        DirectionalLightShadow s=directionalLightShadows[0];
        visibility=getShadow(directionalShadowMap[0],s.shadowMapSize,s.shadowIntensity,
                             s.shadowBias,s.shadowRadius,vDirectionalShadowCoord[0]);
      }
    #endif
    irradiance += directionalLights[0].color*max(0.,dot(normal,directionalLights[0].direction))*visibility;
  #endif
  #if defined(USE_ENVMAP) && defined(ENVMAP_TYPE_CUBE_UV)
    #ifdef FINE_FOLIAGE
      // Integrate diffuse skylight over the whole clump, without a
      // reflected-environment lookup for every crossing needle.
      #ifdef SNOW_LADEN
        irradiance += envMapIntensity*vec3(.76,.92,1.18);
      #else
        irradiance += envMapIntensity*vec3(.64,.82,1.03);
      #endif
    #else
    irradiance += getIBLIrradiance(normal);
    #endif
  #endif
  vec3 outgoingLight = (diffuseColor.rgb+.008)*RECIPROCAL_PI*irradiance + totalEmissiveRadiance;
`;

/** Two-sided, matte twig ribbons. Snow is part of their authored albedo;
 * let a flurry settle on top without obliterating the dark inner wood. */
export function lightFrostedTrees(root: THREE.Group, small: boolean) {
  const seen = new Set<THREE.MeshStandardMaterial>();
  root.traverse(obj => {
    if (!(obj instanceof THREE.Mesh)) return;
    const mat = obj.material;
    if (!(mat instanceof THREE.MeshStandardMaterial) || !mat.userData.locusFrost ||
        seen.has(mat) || mat.transparent || mat.metalness || mat.roughness < .7) return;
    seen.add(mat);
    if (mat.alphaTest) {
      mat.alphaToCoverage = true;
      mat.alphaTest *= .82;
      if (mat.map && small) mat.map.anisotropy = Math.min(2,mat.map.anisotropy);
    }
    if (!small && !mat.alphaTest) return;
    const key=mat.customProgramCacheKey();
    const prior=mat.onBeforeCompile;
    mat.customProgramCacheKey=()=>key+(small ? '-iced-branch' : '-branch-coverage');
    mat.onBeforeCompile=(shader,renderer)=>{
      prior.call(mat,shader,renderer);
      // Centre the MSAA coverage ramp on the authored cut. The default
      // one-sided ramp loses entire boughs when a twig is below a pixel.
      shader.fragmentShader = shader.fragmentShader.replace('#include <alphatest_fragment>',`
        #if defined(USE_ALPHATEST) && defined(ALPHA_TO_COVERAGE)
          float width = clamp(.52*fwidth(diffuseColor.a),.008,alphaTest);
          diffuseColor.a = smoothstep(alphaTest-width,alphaTest+width,diffuseColor.a);
          if(diffuseColor.a <= .0)discard;
        #else
          #include <alphatest_fragment>
        #endif
      `);
      if (!small) return;
      shader.defines!.SNOW_LADEN=1;
      shader.defines!.FINE_FOLIAGE=1;
      shader.fragmentShader = shader.fragmentShader.replace(
        /#include <lights_physical_fragment>[\s\S]*?vec3 outgoingLight = [^;]*;/, matteLighting);
    };
  });
}

const coastalLight = /* glsl */ `
  uniform highp sampler2D coastContact;
  uniform float coastArea;
  uniform highp sampler2D coastalDepth;
  uniform vec2 coastYaw;
  uniform vec3 coastSun;
  uniform float coastCenter, coastStorm, coastSpan;
  float coastNoise(vec2 p){
    vec2 i=floor(p), f=fract(p);
    // Hash each lattice point independently. Adjacent cells must
    // agree at their shared corners even for negative coordinates.
    vec4 x=fract(vec4(i.xx,i.xx+1.)*.1031);
    vec4 y=fract(vec4(i.y,i.y+1.,i.y,i.y+1.)*.1117);
    vec4 v=fract((x+y)*(19.19+x)*(41.64+y));
    f=f*f*(3.-2.*f);
    return mix(mix(v.x,v.z,f.x),mix(v.y,v.w,f.x),f.y);
  }
  vec3 coastSunWorld() {
    return vec3(dot(coastSun.xz,coastYaw), coastSun.y,dot(coastSun.xz,vec2(-coastYaw.y,coastYaw.x)));
  }
  vec3 coastPosition(vec3 pos) {
    return cameraPosition - transpose(mat3(viewMatrix))*pos - vec3(0.,coastCenter,0.);
  }
`;
const groundShade = /* glsl */ `
  {
    vec3 P = coastPosition(vViewPosition);
    vec2 uv = vec2(-P.x,P.z)/coastSpan+.5;
    float inside = 1.-smoothstep(.42,.49,max(abs(uv.x-.5),abs(uv.y-.5)));
    float contact=0.,direct=0.,crown=0.;
    if(inside>.001) {
      vec3 L=coastSunWorld();
      vec2 ds=vec2(-L.x,L.z)/coastSpan;
      vec4 roots = textureLod(coastalDepth,uv,.0);
      float touching=smoothstep(.0,.132,roots.r*5.-1.506-P.y);
      float penumbra=textureLod(coastalDepth,uv,1.95).b;
      float cover=textureLod(coastalDepth,uv,4.35).b;
      contact = (.48*touching+.52*penumbra)*(1.-.69*roots.a);
      crown = .69*textureLod(coastalDepth,uv,5.77).a+.31*cover;
      // Increase the footprint with travel to avoid hard-edged card shadows.
      float t=.071;
      #ifdef COAST_COMPACT
        const int samples=5;
        const float stepRatio=2.435;
      #else
        const int samples=7;
        const float stepRatio=1.81;
      #endif
      for(int i=0;i<samples;i++) {
        vec4 h = textureLod(coastalDepth,uv+ds*t,max(.62,6.*float(i)/float(samples-1)-2.15));
        float under = h.r*5.-1.5-P.y-L.y*t;
        float block=smoothstep(.012,.122+.043*t,under)*(1.-h.a*.84);
        direct=max(direct,block);
        t*=stepRatio;
      }
      float canopy=textureLod(coastalDepth,uv+ds*9.8,4.87).a;
      direct=max(direct,.73*canopy)*smoothstep(.0,.17,L.y)*(1.-.82*coastStorm);
    }
    float dim=inside*clamp(.47*direct+.39*crown+.31*contact,.0,.73);
    outgoingLight*=mix(vec3(1.),vec3(.115,.16,.22),dim);
    outgoingLight*=1.-.25*inside*contact;

    vec2 closeUV=vec2(-P.x,P.z)/coastArea+.5;
    float rangeFade=1.-smoothstep(.408,.49,max(abs(closeUV.x-.5),abs(closeUV.y-.5)));
    if (rangeFade>.0) {
      vec3 L=coastSunWorld();
      float foot=textureLod(coastContact,closeUV,.53).r;
      float dust=textureLod(coastContact,closeUV,2.17).r;
      float occlusion=.57*smoothstep(.004,.115,foot)+.43*smoothstep(.001,.23,dust);
      float objectShade=0.;
      float d=.017;
      #ifdef COAST_COMPACT
        const int samples=4;
        const float stepRatio=3.527;
      #else
        const int samples=6;
        const float stepRatio=2.13;
      #endif
      for(int j=0;j<samples;j++) {
        vec2 point=closeUV+vec2(-L.x,L.z)*(d/coastArea);
        float height=textureLod(coastContact,point,.11+1.35*float(j)/float(samples-1)).r;
        objectShade=max(objectShade,smoothstep(.023,.116+.14*d,height-d*L.y*1.76));
        d*=stepRatio;
      }
      objectShade*=smoothstep(.002,.13,L.y)*(1.-.78*coastStorm);
      outgoingLight*=mix(vec3(1.),vec3(.37,.43,.52),objectShade*rangeFade);
      outgoingLight*=1.-.66*occlusion*rangeFade;
    }
    // Meter-scale deposits under the much smaller tiled sediment grain.
    // The leeward edge of the ridges gathers darker shell fragments.
    vec2 tangent=P.xz*mat2(coastYaw.x,coastYaw.y,-coastYaw.y,coastYaw.x);
    float tide=coastNoise(tangent*.28);
    float drift=coastNoise(tangent*vec2(.29,1.18)+tide*1.16);
    float grit=coastNoise(tangent*vec2(1.82,4.16)+drift*.62);
    float bank=coastNoise(tangent*vec2(.081,.27));
    float variation=.39*drift+.42*bank+.27*tide+.17*grit;
    // Avoid recoloring the green berm and the understory.
    float pale=smoothstep(.015,.088,diffuseColor.r-diffuseColor.b);
    outgoingLight*=mix(vec3(1.),mix(vec3(.54,.57,.64),vec3(1.17,1.12,1.05),
       smoothstep(.24,.93,variation)),pale);
    float ledges=sin(tangent.y*31.+18.*drift+6.*grit);
    outgoingLight*=1.+.041*ledges*pale*(1.-smoothstep(.015,.095,fwidth(tangent.y)));
    outgoingLight+=vec3(.011,.016,.019)*smoothstep(.02,.57,coastSun.y)*crown;
    outgoingLight=mix(outgoingLight,vec3(.26,.32,.43)*smoothstep(-.08,.57,coastSun.y),
                      .20*smoothstep(31.,107.,length(vViewPosition)));
  }
`;
const needleLight = /* glsl */ `
  {
    vec3 P = coastPosition(vViewPosition);
    vec3 L = coastSunWorld();
    float day = smoothstep(-.05,.38,L.y)*(1.-coastStorm);
    float light = smoothstep(-.1,11.,P.y);
    vec3 V = normalize(cameraPosition-vec3(0.,coastCenter,0.)-P);
    float transmitted=pow(max(.0,dot(-V,L)),4.);
    // Needles transmit gold even on their unlit side. Smooth dark
    // discontinuities as a two-sided cutout turns away from the eye.
    outgoingLight*=mix(vec3(.69,.74,.73),vec3(.96,.95,.80),light);
    outgoingLight+=diffuseColor.rgb*vec3(.62,.67,.32)*day*(.33+.32*light+.57*transmitted);
    outgoingLight+=vec3(.0048,.0086,.0096)*day;
    float distanceFog=smoothstep(15.,154.,length(vViewPosition));
    outgoingLight=mix(outgoingLight,vec3(.163,.255,.354)*day,distanceFog*.24);
  }
`;
// Use the native strata on the faces and a planar projection where the
// vertical UVs compress onto the weathered cap or an undercut shelf.
const projectedStone = /* glsl */ `
  #include <map_fragment>
  #ifdef USE_MAP
    vec3 reliefPos=coastPosition(vViewPosition);
    vec3 dx=dFdx(reliefPos), dy=dFdy(reliefPos);
    vec3 plane=normalize(cross(dx,dy));
    vec2 bedUV=reliefPos.xz*mat2(coastYaw.x,coastYaw.y,-coastYaw.y,coastYaw.x);
    vec2 grid=plane.xz*mat2(coastYaw.x,coastYaw.y,-coastYaw.y,coastYaw.x);
    vec3 axis=pow(abs(vec3(grid.x,plane.y,grid.y)),vec3(3.6));
    axis/=axis.x+axis.y+axis.z;
    vec3 layers=texture2D(map,bedUV*.176).rgb*axis.y;
    layers+=texture2D(map,vec2(bedUV.x,reliefPos.y)*.169).rgb*axis.z;
    layers+=texture2D(map,vec2(bedUV.y,reliefPos.y)*.169).rgb*axis.x;
    vec2 u=dFdx(vMapUv),v=dFdy(vMapUv);
    float area=length(cross(dx,dy)), projected=abs(u.x*v.y-u.y*v.x);
    // Sum the two principal stretch ratios. Compare UV distortion in
    // real metres so walking along the face cannot change this blend.
    float distortion=(dot(u,u)*dot(dy,dy)+dot(v,v)*dot(dx,dx)-2.*dot(u,v)*dot(dx,dy))/
      max(1e-17,area*projected);
    float sparse=1.-smoothstep(.0035,.022,projected/max(1e-10,area));
    float weathered=max(max(sparse,smoothstep(2.4,4.2,distortion)),smoothstep(.19,.57,abs(plane.y)));
    diffuseColor.rgb=mix(diffuseColor.rgb,layers,.13+.87*weathered);
  #endif
`;
const cliffLight = /* glsl */ `
  {
    vec3 P= coastPosition(vViewPosition);
    float r=length(vViewPosition);
    float day=smoothstep(-.02,.43,coastSun.y)*(1.-coastStorm);
    // Aerial perspective ties the last outcrop into the painted ridge.
    outgoingLight=mix(outgoingLight,vec3(.19,.25,.33)*day,.23*smoothstep(28.,136.,r));
    vec2 uv=vec2(-P.x,P.z)/coastSpan+.5;
    float interior=1.-smoothstep(.405,.491,max(abs(uv.x-.5),abs(uv.y-.5)));
    float valley=smoothstep(.01,.39,textureLod(coastalDepth,uv,1.2).r*5.-1.5-P.y);
    outgoingLight*=1.-.39*valley*interior;
    // Skylight reflected from pale dry ground reaches the lower side
    // of a bleached trunk where the direct beam cannot reach.
    float lee=(1.-smoothstep(.41,1.61,P.y))*day;
    outgoingLight+=diffuseColor.rgb*vec3(.32,.22,.11)*lee;
    vec3 bounce=diffuseColor.rgb*vec3(.29,.32,.35)*day;
    bounce+=vec3(.009,.011,.014)*day;
    outgoingLight=max(outgoingLight,bounce);
    outgoingLight*=mix(.59,1.,smoothstep(-.72,.12,P.y));
  }
`;
