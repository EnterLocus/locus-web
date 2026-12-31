import * as THREE from 'three';
import type { RoomManifest } from '../types/catalog';

// The route is painted. Paper windows and lamp glasses have their own
// light in that painting. Preserve it after dusk in the reflected pass too.
// The converter explicitly marks the panels that use this pigment.
export const routeGrade = /* glsl */ `
  uniform vec3 uCoastGrade;
  vec3 coastalLight(vec3 source) {
    vec3 shaded = source * uCoastGrade;
    #ifdef WINDOW_LIGHT
      float dusk = 1.-smoothstep(.07,.62,uCoastGrade.g);
      // The painted glow is lighter and less blue than its timber frame.
      float wick = smoothstep(.46,.82,source.r) * smoothstep(.10,.39,source.g-source.b);
      float fire = wick*smoothstep(.18,.54,source.g)*dusk;
      shaded += fire*source*vec3(1.22,.74,.34);
    #endif
    return shaded;
  }
`;

// The train projects a low fan across the track. Compute its footprint
// in Room coordinates, independently of the moving track and of the eye.
export const headlight = /* glsl */ `
  uniform vec3 uLampEye, uLampAxis;
  uniform float uBeam;
  float trackLight(vec3 position) {
    vec3 p=position-uLampEye;
    float x=dot(uLampAxis,p);
    vec3 lateral = p-x*uLampAxis;
    lateral.y+=x*.078;
    vec2 width = max(vec2(.26),vec2(.62,.36)+x*vec2(.175,.104));
    float q = dot(lateral.xz,lateral.xz)/(width.x*width.x) + pow(abs(lateral.y)/width.y,2.);
    return (exp(-1.7*q)+.14*exp(-.47*q))*smoothstep(.7,6.,x)*
           (1.-smoothstep(19.,65.,x))*uBeam;
  }
`;

/** Only the lens glass emits light. Leave the struts in front and the
 * metal roof in silhouette. Sample the same beacon in the mirror. */
export function bindBeacon(m:THREE.MeshBasicMaterial, shader:THREE.WebGLProgramParametersWithUniforms, time:{value:number}) {
  if (!m.userData.locusLens) return;
  shader.uniforms.uLens = {value:new THREE.Vector3().fromArray(m.userData.locusLens)};
  shader.uniforms.uLanternTime = time;
  shader.vertexShader = 'uniform vec3 uLens; varying vec3 vLens;\n'+shader.vertexShader.replace(
    '#include <project_vertex>', '#include <project_vertex>\nvLens = position-uLens;');
  shader.fragmentShader = 'varying vec3 vLens; uniform float uLanternTime;\n'+shader.fragmentShader
    .replace('return shaded;', `
      float aperture = (1.-smoothstep(.67,.86,abs(vLens.z))) *
                       (1.-smoothstep(.93,.992,length(vLens.xy)));
      float night = 1.-smoothstep(.11,.58,uCoastGrade.g);
      float turn = uLanternTime*.73;
      float beam = max(.0, dot(vec2(cos(turn),sin(turn)),vLens.xy)*1.04);
      float focus = 1.-smoothstep(.12,.52,abs(vLens.z));
      float lens = (.42+1.8*focus)*(1.+1.72*pow(beam,5.));
      return shaded + vec3(1.,.74,.40)*aperture*night*lens;
    `);
}

export class RouteLight {
  readonly grade = { value:new THREE.Vector3(1,1,1) };
  readonly sun = { value:new THREE.Vector3(0,-1,0) };
  readonly moon = { value:new THREE.Vector3(0,-1,0) };
  readonly lunar = { value:new THREE.Vector3() };
  readonly amber = { value:0 };

  readonly eye = { value:new THREE.Vector3() };
  readonly axis = { value:new THREE.Vector3() };
  readonly beam = { value:0 };
  hidden = false;

  mount(lamp: RoomManifest['lighting']['headlamp']) {
    if (!lamp) return;
    this.eye.value.fromArray(lamp.origin);
    this.axis.value.fromArray(lamp.axis).normalize();
  }

  update(sky:THREE.ShaderMaterial['uniforms'], angle:THREE.Vector2) {
    this.grade.value.copy(sky.uPanoramaGrade.value);
    this.beam.value = this.hidden || this.axis.value.lengthSq() === 0 ? 0 :
      1.-THREE.MathUtils.smoothstep(this.grade.value.y,.13,.64);
    this.amber.value = sky.uAmber.value;
    const {x,y,z} = sky.uSunDir.value;
    this.sun.value.set(angle.x*x+angle.y*z, y, angle.x*z-angle.y*x);
    this.moon.value.copy(sky.uWorldMoon.value);
    this.lunar.value.copy(sky.uLunarRadiance.value);
  }
}
