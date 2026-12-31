import { scalarField } from './ScalarField';
import * as THREE from 'three';
import type { Atmosphere } from '../core/atmosphere';
import type { RoomField } from './RoomField';

// World-space particle cells, with one wrapping origin shared by both XR eyes.
// A camera move reveals a different part of the field; the flakes never move
// with the head. Fade before the wrap or the near stereo comfort boundary.
const precipitationVertex = /* glsl */ `
  attribute vec4 seed;
  uniform float uTime, uSnow, uFloor, uLight, uPower, uRoofOn;
  uniform vec3 uOrigin;
  uniform vec4 uRelativeAir;
  uniform vec4 uRoofBounds;
  uniform sampler2D uRoof;
  varying vec2 vUv;
  varying float vAlpha, vShape;
  varying vec3 vTint;

  float roof(vec2 p) {
    vec2 t = (p-uRoofBounds.xy)*uRoofBounds.zw;
    if (uRoofOn < .5 || min(t.x,t.y) < .0 || max(t.x,t.y) > 1.) return uFloor;
    // Corners are packed for the surface shader. Drop trajectories use
    // only the unfiltered height at the lower corner of their own cell.
    ivec2 last = textureSize(uRoof,0)-1;
    ivec2 index = min(last,ivec2(t*vec2(last))+1);
    return max(uFloor,texelFetch(uRoof,index,0).r);
  }

  void main(){
    const vec3 box = vec3(25.,15.,25.);
    vec3 home = seed.xyz * box;
    float size = seed.w;
    float spark = fract(19.41*size);
    float t = uTime;
    float a = seed.z*131. + t*(.76 + spark*.41);
    vec3 p = home;
    vec3 axis = vec3(.093,-1.,-.041);
    float wide, tall;
    vShape = spark;
    if(uSnow > .5){
      float phase = t*.51 + home.z*.29;
      float gust = t*.29 + home.x*.5;
      p.y -= t*(.46+size*.63);
      p.y += .068*sin(a);
      p.xz += vec2(.28*t + .54*sin(phase), -.085*t + .28*cos(gust));
      p.xz += .105*vec2(cos(a*1.84), sin(a*.87));
      wide = (.008 + .014*size*size)*(.85+.15*sin(a*3.1));
      tall = wide*(.82+.23*cos(a*4.));
    } else {
      float speed = 7.5+4.6*size;
      axis.xz += uRelativeAir.zw/speed;
      axis.x += .04*sin(t*.72+home.z*.16);
      // Integrate wind, rather than multiplying the varying speed by elapsed time.
      p += vec3(.093,-1.,-.041)*(speed*t);
      p.x -= speed*.04/.72*cos(t*.72+home.z*.16);
      wide = .0024+size*.0025;
      tall = (.05+.079*size)*(.6+.4*uPower);
    }
    p.xz += uRelativeAir.xy;
    vec3 cell = mod(p-uOrigin+box*.5,box) - box*.5;
    p = cell+uOrigin;
    float dist = length(cell);
    float fade = smoothstep(.58,1.64,dist)*(1.-smoothstep(8.5,12.4,dist));
    fade *= 1. - smoothstep(5.9,7.48,abs(cell.y));
    float cover = roof(p.xz);
    // Test the upwind column as well so a flake cannot immediately blow
    // out from beneath a lintel. The same roof data includes glass canopies.
    if (uRoofOn > .5) cover = max(cover,roof(p.xz-axis.xz*.12));
    float height = p.y - cover;
    fade *= smoothstep(-.018,tall+.015,height);
    if (fade < .002) { gl_Position=vec4(2.,2.,2.,1.); return; }
    vec4 vert = viewMatrix * vec4(p,1.);
    float minSize = max(-vert.z,.01)*.00132;
    float coverage = min(1.,wide/minSize);
    wide = max(wide,minSize);
    vec2 corner = position.xy;
    if (uSnow > .5) {
      vert.xy += corner*vec2(wide,max(tall,minSize));
      vAlpha = (.7+.15*spark+.15*sin(a*2.51))*coverage;
      vTint = vec3(1.24,1.47,1.68)*(.47+1.35*uLight);
    } else {
      vec3 d = mat3(viewMatrix)*axis;
      vec2 tangent = d.xy - vert.xy/max(.01,-vert.z)*(-d.z);
      vec2 right = vec2(tangent.y,-tangent.x)/max(.0001,length(tangent));
      vert.xy += right*wide*corner.x;
      vert.xyz += d*tall*corner.y;
      vAlpha = (.47+.22*spark)*coverage*(.7+.3*uPower);
      vTint = vec3(.51,.62,.72)*(.33+.74*uLight);
    }
    vAlpha *= fade;
    vUv = corner;
    gl_Position = projectionMatrix * vert;
  }
`;

const precipitationFragment = /* glsl */ `
  varying vec2 vUv;
  varying float vAlpha, vShape;
  varying vec3 vTint;
  uniform float uSnow;
  void main(){
    float a;
    if (uSnow > .5) {
      float r = dot(vUv,vUv);
      float edge = .76+vShape*.2;
      a = (1.-smoothstep(.11,edge,r))*(1.-.22*r);
    } else {
      a = (1.-abs(vUv.x))*(1.-vUv.y*vUv.y)*(.86+.14*vUv.y);
    }
    gl_FragColor = vec4(vTint, vAlpha * a);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

const maxCount = 24000;

/** Store the four roof heights surrounding a texel together. The leading
 * row/column and missing far neighbours are open air. Compare heights before
 * interpolating so the low side of a balcony never becomes a slanted roof. */
export function roofCorners({ width, depth, roof }: Pick<RoomField,'width'|'depth'|'roof'>, reuse?: Float32Array) {
  const stride = (width+1)*4;
  const data = reuse ?? new Float32Array(stride*(depth+1)).fill(-1000);
  for (let z=0,k=0; z<depth; z++) {
    for (let x=0,i=(z+1)*stride+4; x<width; x++,i+=4,k++) {
      data[i] = roof[k];
      data[i-3] = roof[k];
      data[i-stride+2] = roof[k];
      data[i-stride-1] = roof[k];
    }
  }
  return data;
}

export function roofSurvey(field: RoomField) {
  const texture = new THREE.DataTexture(roofCorners(field),field.width+1,field.depth+1,THREE.RGBAFormat,THREE.FloatType);
  texture.needsUpdate = true;
  const step = field.spacing;
  const bounds = new THREE.Vector4(field.bounds.min[0]-step/2,field.bounds.min[2]-step/2,
    1/(step*field.width),1/(step*field.depth));
  return {texture,bounds};
}

export class Weather {
  readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  private field: RoomField | null = null;
  private roofRevision = 0;
  private roof: THREE.DataTexture | null = null;
  private noise = scalarField();

  constructor() {
    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(
      [-1,-1,0, 1,-1,0, -1,1,0, 1,1,0], 3));
    geo.setIndex([0,1,2, 1,3,2]);
    const data = new Float32Array(maxCount * 4);
    let s = 0x3bd7815d;
    for (let i = 0; i < data.length; i++) {
      s = (Math.imul(1664525,s)+1013904223) >>> 0;
      data[i] = s / 4294967296;
    }
    geo.setAttribute('seed', new THREE.InstancedBufferAttribute(data, 4));
    const mat = new THREE.ShaderMaterial({
      vertexShader: precipitationVertex, fragmentShader: precipitationFragment,
      transparent: true, depthWrite: false, side: THREE.DoubleSide, forceSinglePass: true,
      uniforms: {
        uSlipstream: { value:new THREE.Vector2() }, uOrigin: { value: new THREE.Vector3() }, uRelativeAir: { value: new THREE.Vector4(0,0,0,0) }, uTime: { value: 0 },
        uWeatherOn: { value: 0 }, uPower: { value: 0 }, uSnow: { value: 0 }, uLight: { value: 1 },
        uFloor: { value: 0 }, uRoofOn: { value: 0 },
        uLattice: { value:this.noise },
        uRoofBounds: { value: new THREE.Vector4() }, uRoof: { value: null },
      },
    });
    this.mesh = new THREE.Mesh(geo,mat);
    this.mesh.name = 'Precipitation';
    this.mesh.visible = false;
    this.mesh.renderOrder = 2.5;
    this.mesh.frustumCulled = false;
  }

  refreshRoof() {
    if (!this.field || !this.roof || this.roofRevision === this.field.roofRevision) return;
    this.roofRevision = this.field.roofRevision;
    roofCorners(this.field,this.roof.image.data as Float32Array);
    this.roof.needsUpdate = true;
  }

  configure(field: RoomField | null, floor: number, vista: boolean, air: Atmosphere, light: number): void {
    const u = this.mesh.material.uniforms;
    if (this.field !== field) {
      this.roof?.dispose();
      this.field = field;
      this.roofRevision = field?.roofRevision ?? 0;
      this.roof = null;
      if (field) {
        const {texture,bounds}=roofSurvey(field);
        this.roof=texture;
        u.uRoofBounds.value.copy(bounds);
      }
      u.uRoof.value = this.roof;
    }
    u.uRoofOn.value = field && !vista ? 1 : 0;
    u.uFloor.value = floor;
    u.uLight.value = THREE.MathUtils.clamp(light, 0, 1);
    u.uPower.value = air.amount;
    u.uSnow.value = air.weather === 'snow' ? 1 : 0;
    this.mesh.visible = air.weather !== 'clear';
    u.uWeatherOn.value = this.mesh.visible ? 1 : 0;
    this.mesh.geometry.instanceCount = Math.floor((.08 + .92*air.amount) *
      (air.weather === 'snow' ? .99 : 1) * maxCount);
  }

  update(time: number, center: THREE.Vector3, dt: number, velocity?: THREE.Vector3, rate = 0): void {
    if (!this.mesh.visible) return;
    const u = this.mesh.material.uniforms;
    // Integrate the moving frame separately. Repeating a route or changing
    // the throttle must never jump a field of already visible snowflakes.
    const drift: THREE.Vector4 = u.uRelativeAir.value;
    if (dt>0) {
      drift.z = (velocity?.x ?? 0)*rate;
      drift.w = (velocity?.z ?? 0)*rate;
      const slip: THREE.Vector2 = u.uSlipstream.value;
      const ramp = 1-Math.exp(-4*dt);
      slip.x += ramp*(drift.z-slip.x);
      slip.y += ramp*(drift.w-slip.y);
      drift.x = (drift.x+dt*drift.z)%25;
      drift.y = (drift.y+dt*drift.w)%25;
    }
    u.uTime.value = time;
    u.uOrigin.value.copy(center);
  }

  dispose(): void {
    this.noise.dispose();
    this.roof?.dispose();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
