import * as THREE from 'three';
import type { FireInstance } from './FireSimulation';

/** The light proxies are useful for diffuse bounce. On a polished hearth,
 * however, the specular source is the fire itself. Trace the reflection of
 * the current eye through the centre of the hot column. Filter a slice of
 * the solver's existing temperature history, without another render pass.
 */
const gloss = /* glsl */ `
uniform sampler2D uFlameAtlas;
uniform float uFlameBlend, uFlameVisible;
uniform vec3 uFlameOrigin, uFlameGrid;
uniform vec4 uFlameAxis;
float fuelSample(vec2 p, float depth) {
  vec2 tile = clamp(p*vec2(1./uFlameGrid.x,1./uFlameGrid.y)+vec2(.5,0.),
                    .5/uFlameGrid.xy, 1.-.5/uFlameGrid.xy);
  float z = floor(.5*uFlameGrid.z)+depth;
  vec4 h = textureLod(uFlameAtlas, vec2((tile.x+z)/uFlameGrid.z,tile.y),0.);
  return mix(h.w,h.y,uFlameBlend);
}
vec3 fireImage(vec3 rel,vec3 R,float roughness,float nv) {
  vec3 axis=vec3(uFlameAxis.x,0.,uFlameAxis.y);
  vec3 across=vec3(-axis.z,0.,axis.x);
  float rz=dot(R,across);
  if(abs(rz)<.09) return vec3(0.);
  float t=-dot(rel,across)/rz;
  vec3 point=rel+t*R;
  vec2 p=vec2(dot(point,axis),point.y);
  float edge = 1.-smoothstep(.48,.56,abs(p.x)*uFlameAxis.z);
  if(t<0. || edge<=0. || p.y<0. || p.y*uFlameAxis.w>=uFlameGrid.y) return vec3(0.);
  vec2 centre=p*uFlameAxis.w;
  float blur=(.008+.5*t*roughness*roughness)*uFlameAxis.w;
  vec2 a=vec2(.88,-.48)*blur;
  vec2 b=vec2(.43,.84)*blur;
  float core=fuelSample(centre,0.)*.32;
  core+=.17*(fuelSample(centre+a,0.)+fuelSample(centre-a,-1.)+
             fuelSample(centre+b,0.)+fuelSample(centre-b,-1.));
  float hot=smoothstep(.05,.90,core)*(1.-smoothstep(.84,1.,centre.y/uFlameGrid.y));
  float fresnel=.044+.65*pow(1.-clamp(nv,0.,1.),5.);
  return mix(vec3(1.,.15,.015),vec3(1.,.56,.14),hot)
    *(hot*5.75*edge*fresnel*smoothstep(.08,.26,abs(rz)));
}
`;

const pointEnd = '#if ( NUM_SPOT_LIGHTS > 0 ) && defined( RE_Direct )';
const lighting = THREE.ShaderChunk.lights_fragment_begin.replace(pointEnd, `
  reflectedLight.directSpecular *= 1.-flameMix;
  ${pointEnd}`);

function reflectFire(mat: THREE.MeshStandardMaterial, fire: FireInstance) {
  const frame = fire.group;
  const theta = frame.rotation.y + (fire.domain.longAxisIsX ? 0 : Math.PI/2);
  const d = fire.domain;
  const axis = new THREE.Vector4(Math.cos(theta),-Math.sin(theta),1/d.burnerLength,1/d.cellMeters);
  const prior = mat.onBeforeCompile;
  const key = mat.customProgramCacheKey();
  mat.customProgramCacheKey = () => key+'|flame-gloss';
  mat.onBeforeCompile = (shader,renderer) => {
    prior.call(mat,shader,renderer);
    Object.assign(shader.uniforms,{
      uFlameAtlas:fire.field.dye, uFlameBlend:fire.field.blend, uFlameVisible:fire.field.visible,
      uFlameOrigin:{value:frame.position}, uFlameAxis:{value:axis},
      uFlameGrid:{value:new THREE.Vector3(d.nx,d.ny,d.nz)},
    });
    shader.fragmentShader=gloss + shader.fragmentShader.replace('#include <lights_fragment_begin>',`
      mat3 invEye = transpose(mat3(viewMatrix));
      vec3 relFire = cameraPosition-invEye*vViewPosition-uFlameOrigin;
      vec3 faceFire = invEye*nonPerturbedNormal;
      float flameMix = smoothstep(.56,.90,faceFire.y) * (1.-smoothstep(.45,.76,material.roughness));
      flameMix *= 1.-smoothstep(.055,.095,abs(relFire.y));
      flameMix *= 1.-smoothstep(.67,.95,length(relFire.xz)*min(1.4,uFlameAxis.z));
      ${lighting}
      if(flameMix>.001 && uFlameVisible>.5) {
        vec3 refl=invEye*reflect(-geometryViewDir,geometryNormal);
        reflectedLight.directSpecular += flameMix * fireImage(relFire,refl,material.roughness,dot(geometryViewDir,geometryNormal));
      }
    `);
  };
}

// Only the polished slab or surround close to the burner needs the field.
export function bindHearthGloss(root: THREE.Object3D, fires: Iterable<FireInstance>) {
  const plumes = Array.from(fires).filter(f=>f.isUsingGPUFluid());
  if (!plumes.length) return;
  // A single mesh may contain a whole terrace made of the same stone.
  // Sample actual horizontal faces beside the slot, not the mesh bounds.
  root.updateWorldMatrix(true,true);
  const opaque: THREE.Mesh[] = [];
  root.traverse(obj => {
    if (obj instanceof THREE.Mesh && obj.material instanceof THREE.MeshStandardMaterial
        && !obj.material.transparent) opaque.push(obj);
  });
  const ray = new THREE.Raycaster(undefined,new THREE.Vector3(0,-1,0),0,.19);
  const bound = new Set<THREE.Material>();
  for(const fire of plumes) {
    const frame = fire.group;
    const turn = frame.rotation.y + (fire.domain.longAxisIsX ? 0 : Math.PI/2);
    const across = new THREE.Vector3(Math.sin(turn),0,Math.cos(turn));
    for (const side of [-1,1]) {
      for (const distance of [.065,.135,.22,.33]) {
        ray.ray.origin.copy(frame.position).addScaledVector(across,side*distance);
        ray.ray.origin.y += .09;
        const top = ray.intersectObjects(opaque,false)[0];
        if (!top) continue;
        const mat = (top.object as THREE.Mesh).material as THREE.MeshStandardMaterial;
        if (bound.has(mat) || mat.emissive.getHex() || mat.userData.locusCharredFuel
            || (!mat.roughnessMap && mat.roughness>.62)) continue;
        reflectFire(mat,fire);
        bound.add(mat);
      }
    }
  }
}
