import * as THREE from 'three';
import type { StagedRoom } from './RoomRenderer';
import type { RoomManifest } from '../types/catalog';
import { computeSeatPose } from '../core/coordinates';

// Use the material response from this frame, including the current
// panorama. The probe stores only the Room's opaque albedo and coverage.
// Its holes let the active View through, even after changing View or time.
const localReflection = /* glsl */ `
#if defined(USE_ENVMAP) && defined(RE_IndirectSpecular)
  mat3 toRoom = transpose(mat3(viewMatrix));
  vec3 P = cameraPosition - toRoom*vViewPosition;
  vec3 R = toRoom*reflect(-geometryViewDir,geometryNormal);
  vec3 clipP = clamp(P,uWallMin,uWallMax);
  vec3 extent = mix(uWallMin,uWallMax,step(vec3(0.),R));
  vec3 travel = abs(extent-clipP)/max(abs(R),vec3(.00001));
  float hit = min(travel.x,min(travel.y,travel.z));
  vec3 lookup = clipP+hit*R-uProbeEye;
  float sigma = material.roughness*material.roughness;
  vec4 walls = textureLod(uInterior,lookup,log2(max(1.,90.*sigma)));
  vec3 bounce = radiance*.18 + (.4*iblIrradiance + radiance*.8)*walls.rgb;
  vec3 light = mix(2.65*radiance,bounce,walls.a);
  if(uLampPower>.0) {
    vec3 lamp = textureLod(uLampShapes,lookup,log2(max(1.,58.*sigma))).rgb;
    light += uLampPower*(.043*vec3(1.,.59,.27)+walls.rgb*vec3(.91,.52,.26)+4.*lamp);
  }
  float coverage = 1.-smoothstep(.30,.57,material.roughness);
  radiance = mix(radiance,light,coverage*.85*metalnessFactor);
#endif
`;

// CubeCamera restores the current eye on normal completion. Also restore
// clear state, mip generation and the current eye when a draw is interrupted.
function capture(renderer: THREE.WebGLRenderer, camera: THREE.CubeCamera, scene: THREE.Scene) {
  const color = renderer.getClearColor(new THREE.Color());
  const alpha = renderer.getClearAlpha(), auto = renderer.autoClear;
  const target = renderer.getRenderTarget(), xr = renderer.xr.enabled;
  const face = renderer.getActiveCubeFace(), level = renderer.getActiveMipmapLevel();
  const { texture } = camera.renderTarget;
  const generate = texture.generateMipmaps;
  try {
    renderer.setClearColor(0, 0);
    renderer.autoClear = true;
    camera.update(renderer, scene);
  } finally {
    texture.generateMipmaps = generate;
    renderer.setRenderTarget(target, face, level);
    renderer.setClearColor(color, alpha);
    renderer.xr.enabled = xr;
    renderer.autoClear = auto;
  }
}

function proxy(source: THREE.Mesh, material: THREE.Material) {
  const copy = new THREE.Mesh(source.geometry, material);
  copy.matrixAutoUpdate = false;
  copy.matrix.copy(source.matrixWorld);
  return copy;
}

export function captureInterior(
  root: THREE.Object3D,
  room: RoomManifest,
  renderer: THREE.WebGLRenderer,
  lights: StagedRoom['luminaires'],
) {
  const polished = new Set<THREE.MeshStandardMaterial>();
  let panes = false;
  const sources: THREE.Mesh<THREE.BufferGeometry, THREE.MeshStandardMaterial>[] = [];
  root.traverseVisible(obj => {
    if (!(obj instanceof THREE.Mesh) || !(obj.material instanceof THREE.MeshStandardMaterial)) return;
    const m = obj.material;
    if (m.transparent) {
      if (m.userData.locusArchitecturalGlass && m.opacity > 0 && m.opacity <= .05) panes = true;
      return;
    }
    if (m.metalness > .52 && m.roughness < .42) polished.add(m);
    else if (!(obj instanceof THREE.SkinnedMesh) && !(obj instanceof THREE.InstancedMesh)) sources.push(obj);
  });
  if (!(polished.size || panes) || !sources.length || !room.seats.length) return;
  const scene = new THREE.Scene();
  const settings = { generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter };
  const rt = new THREE.WebGLCubeRenderTarget(128, settings);
  const camera = new THREE.CubeCamera(.06, 80, rt);
  const seat = computeSeatPose(room, room.seats[0]);
  const eye = camera.position.set(seat.x, seat.eyeY, seat.z);
  const mats = new Map<THREE.Material, THREE.MeshBasicMaterial>();
  const lamps = new THREE.Scene();
  const glows = new THREE.WebGLCubeRenderTarget(64, settings);
  const lampMap = new Map<THREE.Material, {group: string, material: THREE.MeshBasicMaterial}>();
  const power = { value: 0 };
  const glowCamera = new THREE.CubeCamera(.06, 80, glows);
  glowCamera.position.copy(eye);

  function dispose() {
    for (const entry of lampMap.values()) entry.material.dispose();
    glows.dispose();
    rt.dispose();
  }

  try {
    root.updateWorldMatrix(true, true);
    for (const source of sources) {
      const m = source.material;
      let flat = mats.get(m);
      if (!flat) {
        flat = new THREE.MeshBasicMaterial({
          color: m.color, map: m.map, side: m.side, vertexColors: m.vertexColors,
          toneMapped: false, fog: false, alphaTest: m.alphaTest,
        });
        mats.set(m, flat);
      }
      scene.add(proxy(source, flat));
      // Keep just the few lamp housings for subsequent light-group changes.
      for (const { group, emissives } of lights) {
        const emitter = emissives.find(em => em.material === m);
        if (!emitter) continue;
        let entry = lampMap.get(m);
        if (!entry) {
          const material = new THREE.MeshBasicMaterial({
            color: emitter.baseEmissive, side: m.side, toneMapped: false, fog: false,
          });
          entry = {group: group.id, material};
          lampMap.set(m, entry);
        }
        lamps.add(proxy(source, entry.material));
        break;
      }
    }
    capture(renderer, camera, scene);
  } catch (e) {
    dispose();
    throw e;
  } finally {
    for (const m of mats.values()) m.dispose();
  }

  const min = new THREE.Vector3(...room.bounds.min);
  const max = new THREE.Vector3(...room.bounds.max);
  min.y = Math.max(min.y,seat.floorY);
  const uniforms = {
    uLampShapes:{value:glows.texture},uLampPower:power,
    uInterior:{value:rt.texture},uWallMin:{value:min},uWallMax:{value:max},uProbeEye:{value:eye},
  };
  for (const metal of polished) {
    const prior = metal.onBeforeCompile;
    const key = metal.customProgramCacheKey();
    metal.customProgramCacheKey = () => key+'-interior';
    metal.onBeforeCompile = (shader,r)=>{
      prior.call(metal,shader,r);
      Object.assign(shader.uniforms, uniforms);
      shader.fragmentShader = `
        uniform highp samplerCube uInterior,uLampShapes;
        uniform float uLampPower;
        uniform vec3 uWallMin,uWallMax,uProbeEye;
      `+shader.fragmentShader.replace('#include <lights_fragment_maps>',
        '#include <lights_fragment_maps>\n'+localReflection);
    };
  }
  let lastMask: string | null = null;
  return {
    uniforms,
    setLights(on: boolean, off: ReadonlySet<string>, ev: number) {
      power.value = 0;
      if (!on || !lampMap.size) return;
      let count = 0, mask = '';
      for (const { group, material } of lampMap.values()) {
        const enabled = !off.has(group);
        material.visible = enabled;
        if (enabled) count++;
        mask += enabled ? '1' : '0';
      }
      if (!count) return;
      if (lastMask !== mask) {
        lastMask = null;
        capture(renderer, glowCamera, lamps);
        lastMask = mask;
      }
      power.value = ev * count / lampMap.size;
    },
    dispose,
  };
}
