import type { RoomField } from './RoomField';
import * as THREE from 'three';

const span = 48;

// Shadow near the base follows the exact authored clumps. The distributed
// blade geometry casts no extra shadow pass, regardless of the eye count.
export function grassDensity(blades: THREE.Mesh[], small: boolean) {
  const n = small ? 768 : 1536;
  const pixels = new Uint8Array(n*n);
  const point = new THREE.Vector3();
  const scale = n / span;
  const inverseRadius = 1 / (.076*scale)**2;
  for (const mesh of blades) {
    const pos = mesh.geometry.getAttribute('position');
    const col = mesh.geometry.getAttribute('color');
    for (let i=0; i<pos.count; ++i) {
      if (col.getY(i)>.51) continue;
      point.fromBufferAttribute(pos,i).applyMatrix4(mesh.matrixWorld);
      const u = point.x*scale+.5*n-.5, v = point.z*scale+.5*n-.5;
      if (u<4 || v<4 || u>n-5 || v>n-5) continue;
      const bias = (1-THREE.MathUtils.smoothstep(Math.max(Math.abs(point.x),Math.abs(point.z)),18,23));
      const gain = 16*bias*col.getZ(i);
      const x0 = Math.floor(u), z0 = Math.floor(v);
      for (let z=z0-2; z<=z0+3; z++) {
        for (let x=x0-2; x<=x0+3; x++) {
          const dx = x-u, dz = z-v;
          const f = Math.max(0, 1-(dx*dx+dz*dz)*inverseRadius);
          const j = z*n+x;
          pixels[j] = Math.min(255, pixels[j]+gain*f*f+.5);
        }
      }
    }
  }
  const map = new THREE.DataTexture(pixels,n,n,THREE.RedFormat);
  map.generateMipmaps = true;
  map.minFilter = THREE.LinearMipmapLinearFilter;
  map.magFilter = THREE.LinearFilter;
  map.needsUpdate = true;
  return map;
}

export const basalShade = /* glsl */ `
  #ifdef GRASS_ROOTS
    vec2 roots = (cameraPosition - toWorld*vViewPosition).xz / ${span.toFixed(1)} + .5;
    float nearShade = texture2D(rootWeight,roots).r;
    float offsetShade = texture2D(rootWeight,roots+L.xz*.0019).r;
    float depth = nearShade*.34 + offsetShade*.27*daytime;
    outgoingLight *= max(.37,1.-depth*(1.-terrainStorm*.73));
  #endif
`;

// A double-sided blade transmits more sunlight than a wall, especially
// on its back face. Keep the root fixed, bend the midrib in a coherent
// gust and let the thinner tips catch the light. Colours are baked by
// blades.py. The neutral white vertices are other objects on the palette.
export function lightBlades(mat: THREE.MeshStandardMaterial, sky: THREE.ShaderMaterial, yaw: number, coverage: GrassFootprint) {
  const prior = mat.onBeforeCompile;
  const key = mat.customProgramCacheKey();
  mat.customProgramCacheKey = () => key + '-rooted-blades';
  const dir = new THREE.Vector2(Math.cos(yaw), Math.sin(yaw));
  mat.onBeforeCompile = (shader, renderer) => {
    prior.call(mat, shader, renderer);
    Object.assign(shader.uniforms,coverage.uniforms);
    shader.uniforms.grassTime = sky.uniforms.uTime;
    shader.uniforms.grassGrade = sky.uniforms.uPanoramaGrade;
    shader.uniforms.grassSnow = sky.uniforms.uSnow;
    shader.uniforms.grassStorm = sky.uniforms.uStorm;
    shader.uniforms.grassSun = sky.uniforms.uSunDir;
    shader.uniforms.grassYaw = {value:dir};
    shader.vertexShader = /* glsl */ `
      uniform float grassTime;
      varying vec3 blade;
    ` + shader.vertexShader.replace('#include <begin_vertex>', /* glsl */ `
      #include <begin_vertex>
      blade = vec3(color.g*2.-1.,(color.r-.51)/.48,1.-step(.93,color.b));
      vec3 wp = (modelMatrix * vec4(position,1.)).xyz;
      float slow = dot(wp.xz,vec2(1.74,.62))-grassTime*2.27;
      float sway = dot(wp.xz,vec2(3.2,-1.47))-grassTime*3.9;
      float wind = .46*sin(slow)+.24*sin(sway)+.13*sin(.34*slow+sway+blade.y);
      float spring = blade.z*max(0.,color.b-.46)*.086;
      float lean = blade.x*blade.x;
      float scatter = (blade.y-.5)*1.88;
      transformed.xz += spring*lean*vec2(scatter,sin(20.*blade.y)*.91);
      transformed.xz += spring*lean*vec2(.42+wind,.36*wind+.14*sin(sway));
      transformed.y -= spring*lean*.18*wind*wind;
    `);
    shader.fragmentShader = plantedThroughFloor + /* glsl */ `
      varying vec3 blade;
      uniform vec2 grassYaw;
      uniform vec3 grassGrade,grassSun;
      uniform float grassSnow,grassStorm;
    ` + shader.fragmentShader
      .replace('#include <shadowmap_pars_fragment>', '#include <shadowmap_pars_fragment>\n'+grassLight)
      .replace('#include <color_fragment>', '')
      .replace('#include <opaque_fragment>', /* glsl */ `
        if(onFloor(cameraPosition-transpose(mat3(viewMatrix))*vViewPosition))discard;
        if (blade.z>.5) {
          vec3 L = grassSun;
          L.xz = vec2(dot(L.xz,grassYaw),dot(L.xz,vec2(-grassYaw.y,grassYaw.x)));
          float sun = smoothstep(-.09,.39,L.y);
          vec3 V = normalize(transpose(mat3(viewMatrix))*vViewPosition);
          float forward = pow(max(0.,dot(-V,L)),3.);
          float light = .55+.56*blade.y+1.38*blade.x;
          vec3 tint = mix(vec3(.76,.93,.55),vec3(1.,.96,.71),blade.y);
          vec3 leaf = diffuseColor.rgb*tint*light;
          leaf += vec3(.17,.15,.071)*blade.x;
          leaf += sun*vec3(.162,.118,.038)*forward;
          float winter = grassSnow*smoothstep(.17,.92,grassStorm);
          leaf = mix(leaf,vec3(.96,.87,.81)*dot(leaf,vec3(.24,.68,.08)),winter*.91);
          float dust=grassSnow*grassStorm*blade.x*(.29+.63*blade.y);
          leaf = mix(leaf,vec3(.62,.68,.71),dust);
          leaf *= grassGrade*mix(.041,1.18,sun)*(1.-.69*grassStorm);
          leaf *= mix(vec3(1.),vec3(.48,.65,.96),grassStorm);
          leaf += dust*smoothstep(.43,.94,grassStorm)*grassGrade*vec3(.13,.14,.14)*sun;
          leaf+=grassSnow*grassStorm*vec3(.012,.016,.022);
          leaf *= mix(.70,1.,smoothstep(.02,.43,L.y));
          leaf *= .63+.45*smoothstep(.0,.62,blade.x);
          outgoingLight = leaf * grassLight(sun,grassStorm);
        }
        #include <opaque_fragment>
      `);
  };
}

// Distances in centimetres from the nearest zero. An unoccupied border
// represents the open air outside the survey. The floor also needs the
// converse transform, for which there is no support beyond that border.
function setback(d:Uint8Array, w:number, step:number, open=true) {
  const straight=Math.round(100*step), slant=Math.round(141.42*step);
  const edge=open?0:255;
  for(let k=0; k<d.length; ++k) {
    if (!d[k]) continue;
    const left=k%w>0, right=k%w<w-1, up=k>=w;
    d[k]=Math.min(255,straight+(left?d[k-1]:edge),straight+(up?d[k-w]:edge),
      slant+(left && up?d[k-w-1]:edge),slant+(right && up?d[k-w+1]:edge));
  }
  for(let k=d.length-1; k>=0; --k) {
    if (!d[k]) continue;
    const left=k%w>0, right=k%w<w-1, down=k+w<d.length;
    d[k]=Math.min(d[k],straight+(right?d[k+1]:edge),straight+(down?d[k+w]:edge),
      slant+(left && down?d[k+w-1]:edge),slant+(right && down?d[k+w+1]:edge));
  }
}

// A Room may deliberately allow the terrain below its raised floor.
// When stems are tall enough to cross that floor, keep the underlying soil
// but stop growth just at the occupied columns. Use the walking survey so
// a high canopy or the open space between two platforms stays untouched.
export class GrassFootprint {
  readonly uniforms = {
    roomOn: { value: 1 },
    support: { value: null as THREE.DataTexture | null },
    footprint: { value:new THREE.Vector4() },
  };

  fit(field: RoomField, grade:number) {
    const {width,depth,spacing}=field;
    const [x,,z]=field.bounds.min;
    // R is the signed distance to the supporting floor (positive inside).
    // G is the depth under the eaves, independent of the floor beneath.
    const n=width*depth, mask=new Uint8Array(2*n);
    const inside=new Uint8Array(n), outside=new Uint8Array(n), canopy=new Uint8Array(n);
    for(let j=0,k=0; j<depth; ++j) for(let i=0; i<width; ++i,++k) {
      if(field.floorAt(x+i*spacing,z+j*spacing,grade)!==null) inside[k]=255;
      else outside[k]=255;
      if(field.roof[k]>=grade+.24) canopy[k]=255;
    }
    setback(inside,width,spacing);
    setback(outside,width,spacing,false);
    setback(canopy,width,spacing);
    for (let k=0;k<n;k++) {
      mask[2*k]=Math.round((255+inside[k]-outside[k])*.5);
      mask[2*k+1]=canopy[k];
    }
    const tex=new THREE.DataTexture(mask,width,depth,THREE.RGFormat);
    tex.minFilter=tex.magFilter=THREE.LinearFilter;
    tex.unpackAlignment=1;
    tex.needsUpdate=true;
    this.uniforms.footprint.value.set(x-.5*spacing,z-.5*spacing,1/(width*spacing),1/(depth*spacing));
    this.uniforms.support.value=tex;
  }
}

export const plantedThroughFloor = /* glsl */ `
  uniform float roomOn;
  uniform vec4 footprint;
  uniform sampler2D support;
  bool onFloor(vec3 root){
    vec2 uv=(root.xz-footprint.xy)*footprint.zw;
    if (roomOn==0. || min(uv.x,uv.y)<0. || max(uv.x,uv.y)>1.) return false;
    ivec2 size=textureSize(support,0);
    return texelFetch(support,min(size-1,ivec2(uv*vec2(size))),0).r>.5;
  }
`;

// Both the low shoots and the original long blades transmit direct sunlight.
// Reuse the directional light's filtered visibility at each actual blade tip.
// Under the eaves only cool skylight remains.
export const grassLight = /* glsl */ `
  vec3 grassLight(float sun, float storm){
    #if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0
      DirectionalLightShadow shadow=directionalLightShadows[0];
      float exposed=getShadow(directionalShadowMap[0],shadow.shadowMapSize,
        shadow.shadowIntensity,shadow.shadowBias,shadow.shadowRadius,vDirectionalShadowCoord[0]);
      return mix(vec3(1.),vec3(.047,.071,.15),(1.-exposed)*sun*(1.-.72*storm));
    #else
      return vec3(1.);
    #endif
  }
`;
