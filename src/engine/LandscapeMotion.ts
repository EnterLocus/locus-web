import * as THREE from 'three';
import { clusterLandscape } from './LandscapeClusters';
import type { GroundFit } from './GroundFit';
import type { ViewMidgroundSpec } from '../types/catalog';

// A converted unit often consists of Name → Name.001 → several primitives.
// One matching hierarchy has one pivot, even if the exported names all match.
export function unitRoot(node: THREE.Object3D, prefixes: readonly string[]): boolean {
  if (!prefixes.some(p => node.name.startsWith(p))) return false;
  for (let parent=node.parent; parent; parent=parent.parent) {
    if (prefixes.some(p => parent!.name.startsWith(p))) return false;
  }
  return true;
}

type Flow = NonNullable<ViewMidgroundSpec['textureFlow']>[number];

// A scrolling emissive layer over a separate stationary mask represents
// the fine glints in a distant waterfall. Stretch the source strokes as
// they fall. Sample a second, thinner thread where the sheet breaks up.
function highlightFlow(m:THREE.MeshStandardMaterial) {
  const original=m.onBeforeCompile;
  const key=m.customProgramCacheKey();
  m.customProgramCacheKey=()=>key+'-cascade';
  m.onBeforeCompile=(shader,renderer)=>{
    original.call(m,shader,renderer);
    shader.fragmentShader=shader.fragmentShader.replace('#include <emissivemap_fragment>', /* glsl */ `
      {
        vec2 uv=vEmissiveMapUv;
        float y=clamp(vAlphaMapUv.y,0.,1.);
        float delay=fract(float(textureSize(alphaMap,0).y)*.024571);
        float fall=uv.y+delay+.55*y*(1.-y);
        float lane=uv.x+.021*sin(6.283*fall+4.*y)+.016*sin(12.566*fall-3.*y);
        float drift=.055*sin(14.*lane+4.*y)+.014*sin(57.*lane-7.*y);
        vec3 mainBand=texture2D(emissiveMap,vec2(lane,fall+drift)).rgb;
        vec3 thread=texture2D(emissiveMap,vec2(lane*2.42,fall*2.+.71-drift)).rgb;
        vec3 flow=mix(mainBand,thread,.32+.23*y);
        totalEmissiveRadiance*=flow;
      }
    `);
  };
}

function bindFlow(root: THREE.Object3D, flow: Flow, terrain: Set<string>) {
  // The same glTF sampler can be instanced in a static prop and two streams
  // with different speeds. Clone the transforms, retaining the image source.
  const [u,v] = flow.uvVelocity;
  const materials = new Map<THREE.Material,THREE.Material>();
  const maps = new Map<THREE.Texture,THREE.Texture>();
  const scrolls: Array<{tex:THREE.Texture,base:THREE.Vector2}> = [];
  function scroll(t: THREE.Texture) {
    let tex = maps.get(t);
    if (!tex) {
      tex = t.clone();
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
      tex.needsUpdate = true;
      maps.set(t,tex);
      scrolls.push({tex,base:t.offset.clone()});
    }
    return tex;
  }
  function bind(mat: THREE.Material) {
    if (!(mat instanceof THREE.MeshStandardMaterial)) return mat;
    const existing = materials.get(mat);
    if (existing) return existing;
    const copy = mat.clone();
    for (const key of ['map','emissiveMap','alphaMap','normalMap','roughnessMap','metalnessMap'] as const) {
      const tex = mat[key];
      // The second UV set is the stationary silhouette of a waterfall.
      // Scrolling it or changing its clamp mode opens holes in the cliff.
      if (tex && tex.channel===0) copy[key] = scroll(tex);
    }
    if(v<0 && u===0 && mat.transparent && mat.emissiveMap?.channel===0 &&
        mat.alphaMap?.channel===1) highlightFlow(copy);
    materials.set(mat,copy);
    return copy;
  }
  root.traverse(n => {
    if (terrain.has(n.name) || !unitRoot(n,flow.entities)) return;
    n.traverse(m => {
      if (m instanceof THREE.Mesh && !terrain.has(m.name)) {
        m.material = Array.isArray(m.material) ? m.material.map(bind) : bind(m.material);
      }
    });
  });
  // Sample against the desired displacement. glTF V runs down the image.
  return (time:number) => {
    for (const {tex,base} of scrolls) tex.offset.set(base.x-u*time%1,base.y+v*time%1);
  };
}

export type LandscapeMotion = (elapsed:number) => void;

/** Bind after the stage's world matrices are available, before relocating
 * sky-anchored units. Directions and wavelengths are in the View frame. */
export function landscapeMotion(root: THREE.Object3D, spec: ViewMidgroundSpec,
                                viewYaw: number) {
  const wind = spec.windSway;
  if (!wind && !spec.textureFlow?.length) return;
  const terrain = new Set(spec.terrainEntities);
  const flows = spec.textureFlow?.map(f=>bindFlow(root,f,terrain)) ?? [];
  let plants: Array<{
    unit: THREE.Object3D; base: THREE.Quaternion; axis: THREE.Vector3; phase: number;
  }> = [];
  const direction = THREE.MathUtils.degToRad(wind?.directionDegrees ?? 0) - viewYaw;
  const downwind = new THREE.Vector3(-Math.sin(direction),0,Math.cos(direction));
  const wavelength = wind?.wavelengthMeters;
  const angle = THREE.MathUtils.degToRad(wind?.amplitudeDegrees ?? 0);
  const omega = 2*Math.PI / Math.max(.5,wind?.periodSeconds ?? 5.5);
  const rotation = new THREE.Quaternion();
  const pos = new THREE.Vector3();
  if (wind && angle>0) root.traverse(unit => {
    if (terrain.has(unit.name) || !unitRoot(unit,wind.entities)) return;
    unit.getWorldPosition(pos);
    const phase = wavelength ? -2*Math.PI*pos.dot(downwind)/wavelength : pos.x*2.69+pos.z*4.14;
    const axis = new THREE.Vector3(downwind.z,0,-downwind.x);
    if (unit.parent) axis.applyQuaternion(unit.parent.getWorldQuaternion(rotation).invert());
    plants.push({unit,base:unit.quaternion.clone(),axis,phase});
  });
  const clock={value:-1};
  const update:LandscapeMotion = elapsed => {
    const wave = clock.value = omega*elapsed;
    for (const p of plants) {
      const wind = Math.sin(wave+p.phase);
      // Lean into the gust with a short crest and a slower recovery.
      const sway = wavelength ? .2+.6*wind+.2*wind*wind : wind;
      rotation.setFromAxisAngle(p.axis,angle*sway);
      p.unit.quaternion.copy(p.base).premultiply(rotation);
    }
    for (const flow of flows) flow(elapsed);
  };
  return Object.assign(update,{
    batch(stage:THREE.Group, ground:Pick<GroundFit,'conceal'>, broadGroves=false) {
      if(!wind || plants.length<32)return;
      const phases=new Map(plants.map(p=>[p.unit,p.phase]));
      clusterLandscape(root,stage,terrain,ground,phases,{
        wave:clock,axis:new THREE.Vector3(downwind.z,0,-downwind.x),amplitude:angle,travelling:!!wavelength
      },broadGroves);
      plants=plants.filter(p=>p.unit.parent && (p.unit instanceof THREE.Mesh || p.unit.children.length));
    }
  });
}

/** Both groups acquire View yaw at commit. Preserve the authored local
 * transform below the survey frame, without the Room yaw or floor offset.
 * In particular the mask of a distant fall must align with the panorama. */
export function anchorToSky(units: THREE.Object3D[], worldStage: THREE.Group, skyStage: THREE.Group) {
  if(!units.length)return;
  const fromWorld=worldStage.matrixWorld.clone().invert();
  for(const unit of units) {
    unit.matrix.multiplyMatrices(fromWorld,unit.matrixWorld);
    unit.matrix.decompose(unit.position,unit.quaternion,unit.scale);
    skyStage.add(unit);
  }
}
