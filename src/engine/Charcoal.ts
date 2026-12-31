import * as THREE from 'three';
import type { FireInstance } from './FireSimulation';

// Grain is expressed in the burner's metric frame, including for logs
// merged into a single mesh. Keep the fissures stationary as heat changes.
const charcoal = /* glsl */ `
uniform vec4 uFuelOrigin;
uniform vec2 uFiber;
uniform vec3 uHeat;
float ashHash(vec3 p) {
  vec3 h=fract(p*.1031);
  h+=dot(h,h.yzx+33.33);
  return fract((h.x+h.y)*h.z);
}
float cinder(vec3 p){
  vec3 i=floor(p), f=fract(p);
  f=f*f*(3.-2.*f);
  return mix(
    mix(mix(ashHash(i),ashHash(i+vec3(1,0,0)),f.x),
        mix(ashHash(i+vec3(0,1,0)),ashHash(i+vec3(1,1,0)),f.x),f.y),
    mix(mix(ashHash(i+vec3(0,0,1)),ashHash(i+vec3(1,0,1)),f.x),
        mix(ashHash(i+vec3(0,1,1)),ashHash(i+1.),f.x),f.y),f.z);
}
vec3 glowingWood(vec3 rel, vec3 n) {
  vec3 p = vec3(dot(uFiber,rel.xz),rel.y,dot(vec2(-uFiber.y,uFiber.x),rel.xz));
  float core = 1.-smoothstep(.24,.63,abs(p.x)*uFuelOrigin.w);
  float knots = cinder(p*vec3(10.,16.,11.)+6.6);
  float chips = cinder(p*vec3(20.,72.,67.)+4.8);
  // Burning timber splits parallel to the fibres first. Cross cuts
  // release short flakes where the crust has fractured.
  vec3 ridges = p*vec3(12.,134.,129.)+knots*.53+chips*.31;
  float fibre = cinder(ridges+6.);
  float dust = cinder(ridges*vec3(7.,2.5,2.5)+8.5);
  float cleft = abs(fibre-.5);
  float joint = abs(cinder(p*vec3(37.,6.,7.)+chips*.43+dust*.16)-.53);
  float line = min(cleft,1.28*joint);
  float aa = clamp(fwidth(fibre),.018,.5);
  float split = mix(1.-smoothstep(.024-.2*aa,.024+.25*aa,line),
                    .088,smoothstep(.07,.43,aa));
  float lower = 1.-smoothstep(-.076,.041,p.y+.02*n.y);
  float coal = smoothstep(.49,1.09,knots*.94+chips*.35+lower*.54-.22*n.y);
  float ash = smoothstep(.22,.8,.5*chips+.34*fibre+.56*dust-.22*knots);
  float crust = (.038+ash*ash)*(.16+.84*smoothstep(.0,.096,line));
  // Cooler flakes on top catch the narrow edges of the glowing fissures.
  float curling = smoothstep(.46,.79,dust*.49+fibre*.47+chips*.24-.2*knots);
  crust *= .47+1.27*curling;
  float pulse = uHeat.y;
  float contact = smoothstep(.15,.77,lower+.26*chips-.2*n.y);
  vec3 surface = vec3(.050,.046,.042)*crust*(.2+.8*core)*uHeat.x;
  float burn = mix(uHeat.x,max(uHeat.x,uHeat.z*.49),contact);
  vec3 smoulder = vec3(.248,.011,.0004)*(lower+.044)*(.11+chips*.47);
  vec3 splitGlow = vec3(1.18,.124,.005)*split*(.17+1.17*dust)*(.195+lower);
  return surface + (smoulder+splitGlow)*coal*coal*burn*core*pulse;

}
`;

/** Burner intensity is shared with the flame, including Off and still mode. */
export function shadeFirewood(mat: THREE.MeshStandardMaterial, fire: FireInstance) {
  const { group, domain } = fire;
  const theta = group.rotation.y + (domain.longAxisIsX ? 0 : Math.PI/2);
  const origin = new THREE.Vector4(...group.position.toArray(), 1 / domain.burnerLength);
  const fiber = new THREE.Vector2(Math.cos(theta), -Math.sin(theta));
  const heat = new THREE.Vector3();
  const previous = mat.onBeforeCompile;
  const previousKey = mat.customProgramCacheKey();
  mat.customProgramCacheKey = () => previousKey + '|charcoal';
  mat.onBeforeCompile = (shader, renderer) => {
    previous.call(mat, shader, renderer);
    shader.uniforms.uFuelOrigin = { value: origin };
    shader.uniforms.uFiber = { value: fiber };
    shader.uniforms.uHeat = { value: heat };
    shader.fragmentShader = charcoal + shader.fragmentShader.replace(
      '#include <emissivemap_fragment>', `
        #include <emissivemap_fragment>
        if(max(uHeat.x,uHeat.z)>.001) {
          vec3 fuelP = cameraPosition - transpose(mat3(viewMatrix))*vViewPosition;
          totalEmissiveRadiance += glowingWood(fuelP-uFuelOrigin.xyz,
            transpose(mat3(viewMatrix))*nonPerturbedNormal);
        }`);
  };
  return (bed:number) => heat.set(fire.getIntensity(),fire.getBreathingFactor(),Math.min(bed,1));
}
