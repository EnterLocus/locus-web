import { ViewFrustum } from './TerrainRange';
import { flameField } from './ScalarField';
import * as THREE from 'three';
import type { ParticleEffectSpec, Vec3 } from '../types/catalog';

export interface FireInstance {
  id: string;
  group: THREE.Group;
  lights: THREE.PointLight[];
  readonly domain: FireDomainLayout;
  readonly field: {
    dye: THREE.IUniform<THREE.Texture>;
    blend: THREE.IUniform<number>;
    visible: THREE.IUniform<number>;
  };
  setIntensity: (intensity: number, immediate?: boolean) => void;
  getIntensity: () => number;
  getBreathingFactor: () => number;
  isUsingGPUFluid: () => boolean;
  update: (
    renderer: THREE.WebGLRenderer,
    elapsed: number,
    delta: number,
    camera: THREE.Camera | null,
    motionEnabled: boolean,
  ) => void;
  dispose: () => void;
}

export interface FireDomainLayout {
  longAxisIsX: boolean;
  burnerLength: number;
  burnerDepth: number;
  flameHeight: number;
  domainX: number;
  domainY: number;
  domainZ: number;
  cellMeters: number;
  nx: number;
  ny: number;
  nz: number;
  maxRaySteps: number;
}

export interface FireLightProfile {
  baseIntensity: number;
  attenuationRadius: number;
  dualLightOffset: number;
  heightMeters: number;
}

const REFERENCE_BURNER_DEPTH = 0.14;
const REFERENCE_FLAME_HEIGHT = 0.55;
const REFERENCE_FOOTPRINT_AREA = 0.14 * 0.6;
const ACROSS_MARGIN_METERS = 0.032;
const MIN_BURNER_METERS = 0.06;
const STEPS_PER_SECOND = 45;
const SUBSTEP_DT = 1 / STEPS_PER_SECOND;
const WARMUP_SUBSTEPS = 40;
const JACOBI_ITERATIONS = 4;

// The fractional part is the display position between two consecutive
// temperature fields. Cross 1 to solve one more. Preserve phase across
// distance changes and drop debt on slow GPUs, never burst to catch up.
export function advanceFirePhase(phase: number, delta: number, distant: boolean): number {
  return phase + Math.min(1, Math.max(0, delta) * (distant ? 22 : STEPS_PER_SECOND));
}

let fireInstanceCounter = 0;

/**
 * Recovers the upright world-+Y yaw (radians) from an authored fire anchor quaternion.
 *
 * Buoyancy always rises strictly against gravity (+Y). In addition, early Blender USD->GLB
 * anchor exports conjugated Y-up USD prims via `basis @ M @ basis^-1`, injecting a spurious
 * +90 deg X pitch (`[0.7071, 0, 0, 0.7071]`) onto upright anchors. Detecting `|localY.y| < 0.5`
 * and `|localZ.y| > 0.7` cleanly undoes that conjugation before extracting pure Y yaw, so both
 * legacy catalogs and freshly exported upright catalogs produce identical vertical flames while
 * preserving any authored diagonal fireplace yaw.
 */
export function resolveFireAnchorYaw(anchorQuat?: [number, number, number, number]): number {
  if (!anchorQuat) return 0;
  const q = new THREE.Quaternion(anchorQuat[0], anchorQuat[1], anchorQuat[2], anchorQuat[3]);
  if (q.lengthSq() < 1e-8) return 0;
  q.normalize();

  const localY = new THREE.Vector3(0, 1, 0).applyQuaternion(q);
  const localZ = new THREE.Vector3(0, 0, 1).applyQuaternion(q);

  if (Math.abs(localY.y) < 0.5 && Math.abs(localZ.y) > 0.7) {
    // Undo Blender Z-up/Y-up conjugation Rx(±90°): Rx(+90°) maps +Z -> -Y, Rx(-90°) maps +Z -> +Y
    const fixAngle = localZ.y < 0 ? -Math.PI * 0.5 : Math.PI * 0.5;
    const fixQuat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), fixAngle);
    q.multiply(fixQuat);
  }

  // Project local +X onto world XZ plane to recover exact yaw about world +Y
  const localX = new THREE.Vector3(1, 0, 0).applyQuaternion(q);
  const horizLen = Math.hypot(localX.x, localX.z);
  if (horizLen < 1e-5) return 0;
  return Math.atan2(-localX.z, localX.x);
}

/**
 * Computes physical flame domain, long-axis orientation, cubic-proportioned 3D voxel grid,
 * and a per-pixel march budget from the burner size and target device.
 */
export function computeFireDomain(sizeMeters: Vec3, isMobileOrXR = false, clearAbove = false): FireDomainLayout {
  const sx = Math.max(0.02, Number.isFinite(sizeMeters[0]) ? sizeMeters[0] : 0.6);
  const sy = Math.max(0.01, Number.isFinite(sizeMeters[1]) ? sizeMeters[1] : 0.04);
  const sz = Math.max(0.02, Number.isFinite(sizeMeters[2]) ? sizeMeters[2] : 0.14);

  const longAxisIsX = sx >= sz;
  const burnerLength = Math.max(Math.max(sx, sz), MIN_BURNER_METERS);
  const burnerDepth = Math.max(Math.min(sx, sz), MIN_BURNER_METERS);

  // A deep gas burner has a taller buoyant column. Keep the conservative
  // box cap unless a room survey confirms open air over the burner.
  const powerLawHeight = THREE.MathUtils.clamp(
    REFERENCE_FLAME_HEIGHT * Math.pow(burnerDepth / REFERENCE_BURNER_DEPTH, 0.4),
    0.3,
    0.78,
  );
  const flameHeight = !clearAbove && sy >= 0.2 ? Math.min(powerLawHeight, Math.max(0.28, sy * 1.18)) : powerLawHeight;

  const targetExtentX = burnerLength + 0.05;
  const targetExtentY = flameHeight;
  const targetExtentZ = burnerDepth + 2 * ACROSS_MARGIN_METERS;

  const maxCells = isMobileOrXR ? 9_600 : 26_000;
  let cell = isMobileOrXR ? 0.019 : 0.0135;

  const calcDims = (h: number): [number, number, number] => [
    Math.max(12, Math.min(92, Math.round(targetExtentX / h))),
    Math.max(22, Math.min(48, Math.round(targetExtentY / h))),
    Math.max(8, Math.min(24, Math.round(targetExtentZ / h))),
  ];

  let [nx, ny, nz] = calcDims(cell);
  while (nx * ny * nz > maxCells) {
    const ratio = (nx * ny * nz) / maxCells;
    cell *= Math.max(Math.cbrt(ratio), 1.02);
    [nx, ny, nz] = calcDims(cell);
  }
  // Ensure packed 2D width stays comfortably <= 2048 even on wide linear hearths
  while (nx * nz > 1792 && nx > 16) {
    cell *= 1.05;
    [nx, ny, nz] = calcDims(cell);
  }

  const domainX = nx * cell;
  const domainY = ny * cell;
  const domainZ = nz * cell;

  return {
    longAxisIsX,
    burnerLength,
    burnerDepth,
    flameHeight,
    domainX,
    domainY,
    domainZ,
    cellMeters: cell,
    nx,
    ny,
    nz,
    maxRaySteps: isMobileOrXR ? 34 : 56,
  };
}

/**
 * Footprint-scaled dynamic firelight sizing matching real hearth radiance without over-lighting rooms.
 * Long linear hearths (>= 1.1 m) distribute warmth across two offset point lights.
 */
export function computeFireLightProfile(sizeMeters: Vec3): FireLightProfile {
  const layout = computeFireDomain(sizeMeters);
  const area = layout.burnerLength * layout.burnerDepth;
  const areaRatio = THREE.MathUtils.clamp(area / REFERENCE_FOOTPRINT_AREA, 0.55, 2.35);
  // Concentrate the warm falloff around the fuel. Reference power at
  // the lip of the burner keeps reflections alive on the surround while
  // the room's indirect light carries the colour beyond the hearth.
  const baseIntensity = THREE.MathUtils.clamp(.367 * Math.pow(areaRatio, .62), .26, .646);
  const attenuationRadius = THREE.MathUtils.clamp(1.37 + layout.burnerLength * .58, 1.6, 2.55);
  const dualLightOffset = layout.burnerLength >= 1.1 ? layout.burnerLength * 0.22 : 0;
  const heightMeters = THREE.MathUtils.clamp(layout.flameHeight * 0.28, 0.12, 0.19);
  return { baseIntensity, attenuationRadius, dualLightOffset, heightMeters };
}

/**
 * Multi-frequency organic fire flicker: slow breathing swell (~1.35 Hz) + crisp licking harmonics (8.7–14.3 Hz),
 * bounded strictly within ±28% so firelight feels alive without distracting strobe artifacts.
 */
export function evaluateFireFlicker(
  elapsed: number,
  phaseOffset: number,
): { intensityFactor: number; tempShift: number; swell: number } {
  const t = elapsed;
  const swell = Math.sin(2 * Math.PI * 1.35 * t + phaseOffset);
  const f1 = Math.sin(2 * Math.PI * 8.7 * t + phaseOffset * 1.7);
  const f2 = Math.sin(2 * Math.PI * 11.4 * t + phaseOffset * 2.9 + 1.3);
  const f3 = Math.sin(2 * Math.PI * 14.3 * t + phaseOffset * 4.1 + 2.7);
  const raw = 0.12 * swell + 0.09 * f1 + 0.06 * f2 + 0.04 * f3;
  const variation = THREE.MathUtils.clamp(raw, -0.28, 0.28);
  return {
    intensityFactor: 1.0 + variation,
    tempShift: variation,
    swell,
  };
}

// ============================================================================
// Shared GLSL packing & noise helpers for 2D-packed 3D Eulerian WebGL2 fluid
// ============================================================================

const COMPUTE_VERT = /* glsl */ `
  void main() {
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const PACKED_3D_COMMON = /* glsl */ `
  precision highp float;

  uniform vec3 uGrid;      // (nx, ny, nz)
  uniform vec2 uAtlasSize; // (nx * nz, ny)

  vec3 getCellCoord() {
    float px = floor(gl_FragCoord.x);
    float cy = floor(gl_FragCoord.y);
    float cz = floor(px / uGrid.x);
    float cx = px - cz * uGrid.x;
    return vec3(cx, cy, cz);
  }

  vec4 load3D(sampler2D tex, vec3 c) {
    ivec3 i = ivec3(clamp(floor(c+.5), vec3(0.),uGrid-1.));
    return texelFetch(tex,ivec2(i.z*int(uGrid.x)+i.x,i.y),0);
  }

  // Interpolate inside each packed slice with WebGL2's native RGBA16F
  // bilinear filter. Clamp to texel centres to avoid adjacent slices.
  vec4 sample3D(sampler2D tex, vec3 pos) {
    vec3 p = clamp(pos,vec3(0.),uGrid-1.);
    float z0 = floor(p.z), z1 = min(z0+1.,uGrid.z-1.);
    vec2 uv = p.xy+.5;
    vec2 a = (uv+vec2(z0*uGrid.x,0.))/uAtlasSize;
    vec2 b = (uv+vec2(z1*uGrid.x,0.))/uAtlasSize;
    return mix(textureLod(tex,a,0.),textureLod(tex,b,0.),p.z-z0);
  }

  float loadPressure(sampler2D tex, vec3 c) {
    // Open top and four open sides (p = 0) so plumes rise freely and cool room air entrains inward;
    // slip floor (zero normal gradient) at y = 0.
    if (c.x < 0.0 || c.x >= uGrid.x || c.z < 0.0 || c.z >= uGrid.z || c.y >= uGrid.y) return 0.0;
    c.y = max(c.y, 0.0);
    return load3D(tex, c).x;
  }

  bool outsideOpenBoundary(vec3 back) {
    return back.y > (uGrid.y - 1.0)
        || back.x < 0.0 || back.x > (uGrid.x - 1.0)
        || back.z < 0.0 || back.z > (uGrid.z - 1.0);
  }

  vec3 backtraceRK2(sampler2D velTex, vec3 pos, float dt) {
    vec3 v = load3D(velTex, pos).xyz;
    vec3 mid = pos - 0.5 * dt * v;
    vec3 vMid = sample3D(velTex, mid).xyz;
    return pos - dt * vMid;
  }

  float hash31(vec3 p) {
    p = fract(p * vec3(0.1031, 0.1030, 0.0973));
    p += dot(p, p.yxz + 33.33);
    return fract((p.x + p.y) * p.z);
  }

  float vnoise3(vec3 x) {
    vec3 i = floor(x);
    vec3 f = x - i;
    vec3 u = f * f * (3.0 - 2.0 * f);
    float a = hash31(i + vec3(0.0, 0.0, 0.0));
    float b = hash31(i + vec3(1.0, 0.0, 0.0));
    float c = hash31(i + vec3(0.0, 1.0, 0.0));
    float d = hash31(i + vec3(1.0, 1.0, 0.0));
    float e = hash31(i + vec3(0.0, 0.0, 1.0));
    float f2 = hash31(i + vec3(1.0, 0.0, 1.0));
    float g = hash31(i + vec3(0.0, 1.0, 1.0));
    float h = hash31(i + vec3(1.0, 1.0, 1.0));
    return mix(
      mix(mix(a, b, u.x), mix(c, d, u.x), u.y),
      mix(mix(e, f2, u.x), mix(g, h, u.x), u.y),
      u.z
    );
  }

  float fbm3(vec3 x) {
    return 0.65 * vnoise3(x) + 0.35 * vnoise3(x * 2.07 + vec3(7.3, 1.9, 4.1));
  }
`;

// Pass 1a: Update Dye (Fuel, Temperature, Age) via source injection + combustion + cooling
const SOURCE_DYE_FRAG = /* glsl */ `
  ${PACKED_3D_COMMON}
  uniform sampler2D uDyeIn;
  uniform float uDt;
  uniform float uTime;
  uniform float uSourceCenterRow;
  uniform float uSourceHalfHeight;
  uniform vec4 uBurnerBounds;    // (minX, maxX, minZ, maxZ) in cell coords
  uniform vec2 uSourceFalloff;   // (falloffX, falloffZ) in cells
  uniform float uSourceFuelRate;
  uniform float uSourceTemp;
  uniform float uSourceNoiseFreq;
  uniform float uMinFeed;

  float sourceMask(vec3 c) {
    float dy = (c.y - uSourceCenterRow) / max(uSourceHalfHeight, 0.001);
    float vertical = exp(-dy * dy * 2.1);
    if (vertical < 0.001) return 0.0;

    float along = smoothstep(uBurnerBounds.x, uBurnerBounds.x + uSourceFalloff.x, c.x)
                * (1.0 - smoothstep(uBurnerBounds.y - uSourceFalloff.x, uBurnerBounds.y, c.x));
    float across = smoothstep(uBurnerBounds.z, uBurnerBounds.z + uSourceFalloff.y, c.z)
                 * (1.0 - smoothstep(uBurnerBounds.w - uSourceFalloff.y, uBurnerBounds.w, c.z));
    float footprint = along * across;
    if (footprint <= 0.0) return 0.0;

    // Drifting multi-lobe fuel bed so discrete flame tongues split, dance, and breathe with rich height rhythm
    vec3 nc1 = vec3(c.x * uSourceNoiseFreq * 1.15, -uTime * 2.5, c.z * uSourceNoiseFreq * 1.15);
    vec3 nc2 = vec3(c.x * uSourceNoiseFreq * 2.35 + 5.7, -uTime * 4.2, c.z * uSourceNoiseFreq * 2.0 - 3.1);
    float n = 0.62 * fbm3(nc1) + 0.38 * vnoise3(nc2);
    float lobes = mix(uMinFeed, 1., smoothstep(.28, .82, n));

    float flick = 1.0 - 0.28 * (0.5 + 0.5 * sin(uTime * 54.0 + c.x * 0.29 + c.z * 0.19));
    return vertical * footprint * lobes * flick;
  }

  void main() {
    vec3 c = getCellCoord();
    vec4 dye = load3D(uDyeIn, c);
    float fuel = dye.x;
    float temp = dye.y;
    float age = dye.z;

    float mask = sourceMask(c);
    if (mask > 0.0 && uSourceFuelRate > 0.0001) {
      float added = uSourceFuelRate * mask * uDt;
      age = mix(age, 0.0, clamp(added / max(fuel + added, 0.0001), 0.0, 1.0));
      fuel += added;
      float targetT = uSourceTemp * mask;
      temp = max(temp, mix(temp, targetT, min(1.0, 13.0 * uDt)));
    }

    // Combustion: fuel converts into heat above ignition temp -> luminous energetic cores
    if (temp > 0.22 && fuel > 0.0) {
      float burned = min(fuel, 2.75 * uDt);
      fuel -= burned;
      temp += burned * 0.68;
    }

    // Radiative + convective cooling: linear drop produces clean tapered tips rather than foggy clouds
    temp = max(0.0, temp * exp(-0.36 * uDt) - .87 * uDt);
    fuel = max(0.0, fuel * exp(-1.42 * uDt));
    if (fuel < 0.001 && temp < 0.001) age = 0.0;

    // Hold the *unadvected* previous temperature of this cell in alpha.
    gl_FragColor = vec4(min(fuel, 4.0), min(temp, 4.0), age, dye.y);
  }
`;

// Pass 1b + 2: Buoyancy + Thermal Entrainment Pinch + RK2 Velocity Advection + Curl Turbulence
const VEL_ADVECT_FRAG = /* glsl */ `
  ${PACKED_3D_COMMON}
  uniform sampler2D uVelIn;
  uniform sampler2D uDyeIn;
  uniform float uDt;
  uniform float uTime;
  uniform float uBuoyancy;
  uniform float uFuelWeight;
  uniform float uTurbStrength;
  uniform float uTurbFreq;

  vec3 potential3(vec3 p) {
    return vec3(
      vnoise3(p + vec3(11.3, 4.1, 7.7)),
      vnoise3(p + vec3(27.9, 19.3, 2.5)),
      vnoise3(p + vec3(5.2, 31.7, 17.1))
    );
  }

  vec3 curlNoise3(vec3 p) {
    float e = 0.16;
    vec3 px0 = potential3(p - vec3(e, 0.0, 0.0));
    vec3 px1 = potential3(p + vec3(e, 0.0, 0.0));
    vec3 py0 = potential3(p - vec3(0.0, e, 0.0));
    vec3 py1 = potential3(p + vec3(0.0, e, 0.0));
    vec3 pz0 = potential3(p - vec3(0.0, 0.0, e));
    vec3 pz1 = potential3(p + vec3(0.0, 0.0, e));
    return vec3(
      (py1.z - py0.z) - (pz1.y - pz0.y),
      (pz1.x - pz0.x) - (px1.z - px0.z),
      (px1.y - px0.y) - (py1.x - py0.x)
    ) / (2.0 * e);
  }

  void main() {
    vec3 c = getCellCoord();
    vec3 back = backtraceRK2(uVelIn, c, uDt);
    vec3 v = sample3D(uVelIn, back).xyz;

    vec4 d = load3D(uDyeIn, c);
    float fuel = d.x;
    float temp = d.y;
    float age = d.z;

    // Thermal buoyancy drives rising plumes
    v.y += uDt * (uBuoyancy * temp - uFuelWeight * fuel);

    // Natural air entrainment gently pinches rising tongues inward toward hot cores so tips taper cleanly
    if (temp > 0.02) {
      float tL = load3D(uDyeIn, c - vec3(1.0, 0.0, 0.0)).y;
      float tR = load3D(uDyeIn, c + vec3(1.0, 0.0, 0.0)).y;
      float tB = load3D(uDyeIn, c - vec3(0.0, 0.0, 1.0)).y;
      float tF = load3D(uDyeIn, c + vec3(0.0, 0.0, 1.0)).y;
      float yNorm = c.y / max(uGrid.y - 1.0, 1.0);
      float pinch = uDt * uBuoyancy * 0.235 * smoothstep(0.08, 0.5, yNorm);
      v.x += pinch * (tR - tL);
      v.z += pinch * (tF - tB);
    }

    // Divergence-free curl turbulence decays with parcel age for crisp rising wisps
    if (temp > 0.002) {
      vec3 np = c * uTurbFreq + vec3(uTime * 0.42, -age * 2.2 - uTime * 0.65, uTime * 0.27 + age * 0.48);
      vec3 curl = curlNoise3(np);
      float decay = exp(-age * 0.92);
      v += uDt * uTurbStrength * min(temp, 1.5) * decay * curl;
    }

    gl_FragColor = vec4(v, 0.0);
  }
`;

// Pass 3a: 3D Vorticity
const VORTICITY_FRAG = /* glsl */ `
  ${PACKED_3D_COMMON}
  uniform sampler2D uVelIn;
  void main() {
    vec3 c = getCellCoord();
    vec3 l = load3D(uVelIn, c - vec3(1.0, 0.0, 0.0)).xyz;
    vec3 r = load3D(uVelIn, c + vec3(1.0, 0.0, 0.0)).xyz;
    vec3 b = load3D(uVelIn, c - vec3(0.0, 1.0, 0.0)).xyz;
    vec3 t = load3D(uVelIn, c + vec3(0.0, 1.0, 0.0)).xyz;
    vec3 k = load3D(uVelIn, c - vec3(0.0, 0.0, 1.0)).xyz;
    vec3 f = load3D(uVelIn, c + vec3(0.0, 0.0, 1.0)).xyz;
    vec3 w = 0.5 * vec3(
      (t.z - b.z) - (f.y - k.y),
      (f.x - k.x) - (r.z - l.z),
      (r.y - l.y) - (t.x - b.x)
    );
    gl_FragColor = vec4(w, length(w));
  }
`;

// Pass 3b: Fedkiw Vorticity Confinement
const CONFINEMENT_FRAG = /* glsl */ `
  ${PACKED_3D_COMMON}
  uniform sampler2D uVelIn;
  uniform sampler2D uVortTex;
  uniform float uDt;
  uniform float uVortStrength;
  void main() {
    vec3 c = getCellCoord();
    vec3 grad = 0.5 * vec3(
      load3D(uVortTex, c + vec3(1.0, 0.0, 0.0)).w - load3D(uVortTex, c - vec3(1.0, 0.0, 0.0)).w,
      load3D(uVortTex, c + vec3(0.0, 1.0, 0.0)).w - load3D(uVortTex, c - vec3(0.0, 1.0, 0.0)).w,
      load3D(uVortTex, c + vec3(0.0, 0.0, 1.0)).w - load3D(uVortTex, c - vec3(0.0, 0.0, 1.0)).w
    );
    float glen = length(grad);
    vec3 v = load3D(uVelIn, c).xyz;
    if (glen > 0.00002) {
      vec3 n = grad / glen;
      vec3 w = load3D(uVortTex, c).xyz;
      v += uDt * uVortStrength * cross(n, w);
    }
    gl_FragColor = vec4(v, 0.0);
  }
`;

// Pass 4: Divergence
const DIVERGENCE_FRAG = /* glsl */ `
  ${PACKED_3D_COMMON}
  uniform sampler2D uVelIn;
  void main() {
    vec3 c = getCellCoord();
    float div = 0.5 * (
      load3D(uVelIn, c + vec3(1.0, 0.0, 0.0)).x - load3D(uVelIn, c - vec3(1.0, 0.0, 0.0)).x +
      load3D(uVelIn, c + vec3(0.0, 1.0, 0.0)).y - load3D(uVelIn, c - vec3(0.0, 1.0, 0.0)).y +
      load3D(uVelIn, c + vec3(0.0, 0.0, 1.0)).z - load3D(uVelIn, c - vec3(0.0, 0.0, 1.0)).z
    );
    gl_FragColor = vec4(div, 0.0, 0.0, 0.0);
  }
`;

// Pass 5: Jacobi Pressure Iteration
const JACOBI_FRAG = /* glsl */ `
  ${PACKED_3D_COMMON}
  uniform sampler2D uPresIn;
  uniform sampler2D uDivTex;
  void main() {
    vec3 c = getCellCoord();
    float sum =
      loadPressure(uPresIn, c - vec3(1.0, 0.0, 0.0)) + loadPressure(uPresIn, c + vec3(1.0, 0.0, 0.0)) +
      loadPressure(uPresIn, c - vec3(0.0, 1.0, 0.0)) + loadPressure(uPresIn, c + vec3(0.0, 1.0, 0.0)) +
      loadPressure(uPresIn, c - vec3(0.0, 0.0, 1.0)) + loadPressure(uPresIn, c + vec3(0.0, 0.0, 1.0));
    float div = load3D(uDivTex, c).x;
    gl_FragColor = vec4((sum - div) / 6.0, 0.0, 0.0, 0.0);
  }
`;

// Pass 6: Projection + Slip Floor + Stability Damping
const PROJECT_FRAG = /* glsl */ `
  ${PACKED_3D_COMMON}
  uniform sampler2D uVelIn;
  uniform sampler2D uPresTex;
  uniform sampler2D uDyeTex;
  uniform float uDt;
  uniform float uMaxVel;
  void main() {
    vec3 c = getCellCoord();
    vec3 grad = 0.5 * vec3(
      loadPressure(uPresTex, c + vec3(1.0, 0.0, 0.0)) - loadPressure(uPresTex, c - vec3(1.0, 0.0, 0.0)),
      loadPressure(uPresTex, c + vec3(0.0, 1.0, 0.0)) - loadPressure(uPresTex, c - vec3(0.0, 1.0, 0.0)),
      loadPressure(uPresTex, c + vec3(0.0, 0.0, 1.0)) - loadPressure(uPresTex, c - vec3(0.0, 0.0, 1.0))
    );
    vec3 v = load3D(uVelIn, c).xyz - grad;
    if (c.y < 0.5) v.y = max(v.y, 0.0);

    float hot = smoothstep(0.0, 0.15, load3D(uDyeTex, c).y);
    float damp = exp(-0.42 * uDt) * mix(exp(-1.55 * uDt), 1.0, hot);
    v *= damp;
    float spd = length(v);
    if (spd > uMaxVel) v *= uMaxVel / spd;
    gl_FragColor = vec4(v, 0.0);
  }
`;

// Pass 7a: Semi-Lagrangian Dye Advection (+1 forward / -1 backward)
const DYE_ADVECT_FRAG = /* glsl */ `
  ${PACKED_3D_COMMON}
  uniform sampler2D uVelTex;
  uniform sampler2D uDyeIn;
  uniform float uDt;
  uniform float uDirection;
  void main() {
    vec3 c = getCellCoord();
    vec3 back = backtraceRK2(uVelTex, c, uDt * uDirection);
    vec4 s = sample3D(uDyeIn, back);
    // Continue the linear filter into a one-cell shell of cold air. A
    // binary cutoff at the last cell centre lets tiny sign changes in
    // the velocity punch alternating holes in a flame near the boundary.
    if (uDirection > 0.0) {
      vec3 extent = clamp(uGrid-back,0.,1.);
      vec2 inlet = clamp(1.+back.xz,0.,1.);
      s.xy *= extent.x*extent.y*extent.z*inlet.x*inlet.y;
    }
    // Nearest-neighbor lookup for age preserves sharp turbulence-decay evolution
    float age = load3D(uDyeIn, floor(back + 0.5)).z + max(uDirection, 0.0) * uDt;
    gl_FragColor = vec4(s.x, s.y, age, 0.0);
  }
`;

// Pass 7b: Clamped MacCormack Dye Correction
const MACCORMACK_FRAG = /* glsl */ `
  ${PACKED_3D_COMMON}
  uniform sampler2D uVelTex;
  uniform sampler2D uOrigTex;
  uniform sampler2D uFwdTex;
  uniform sampler2D uBwdTex;
  uniform float uDt;
  void main() {
    vec3 c = getCellCoord();
    vec3 back = backtraceRK2(uVelTex, c, uDt);
    vec4 fwd = load3D(uFwdTex, c);
    vec4 source = load3D(uOrigTex, c);
    if (outsideOpenBoundary(back)) {
      gl_FragColor = vec4(fwd.xyz, source.w);
      return;
    }
    vec2 corr = fwd.xy + 0.5 * (source.xy - load3D(uBwdTex, c).xy);

    vec3 hi = uGrid - 1.0;
    vec3 p = clamp(back, vec3(0.0), hi);
    vec3 i0 = floor(p);
    vec3 i1 = min(i0 + 1.0, hi);

    vec2 lo = vec2(1e6);
    vec2 up = vec2(-1e6);
    vec2 s0 = load3D(uOrigTex, vec3(i0.x, i0.y, i0.z)).xy; lo = min(lo, s0); up = max(up, s0);
    vec2 s1 = load3D(uOrigTex, vec3(i1.x, i0.y, i0.z)).xy; lo = min(lo, s1); up = max(up, s1);
    vec2 s2 = load3D(uOrigTex, vec3(i0.x, i1.y, i0.z)).xy; lo = min(lo, s2); up = max(up, s2);
    vec2 s3 = load3D(uOrigTex, vec3(i1.x, i1.y, i0.z)).xy; lo = min(lo, s3); up = max(up, s3);
    vec2 s4 = load3D(uOrigTex, vec3(i0.x, i0.y, i1.z)).xy; lo = min(lo, s4); up = max(up, s4);
    vec2 s5 = load3D(uOrigTex, vec3(i1.x, i0.y, i1.z)).xy; lo = min(lo, s5); up = max(up, s5);
    vec2 s6 = load3D(uOrigTex, vec3(i0.x, i1.y, i1.z)).xy; lo = min(lo, s6); up = max(up, s6);
    vec2 s7 = load3D(uOrigTex, vec3(i1.x, i1.y, i1.z)).xy; lo = min(lo, s7); up = max(up, s7);

    // Centred velocity differences cannot see a hot/cold oscillation
    // with a period of two cells. Dampen it after advection with a small
    // fourth difference. This preserves ramps, total heat and the curved
    // profiles of real plumes, unlike a blur over every cell.
    vec2 down = load3D(uFwdTex, c-vec3(0.,1.,0.)).xy;
    vec2 up1 = load3D(uFwdTex, c+vec3(0.,1.,0.)).xy;
    vec2 down2 = load3D(uFwdTex, c-vec3(0.,2.,0.)).xy;
    vec2 up2 = load3D(uFwdTex, c+vec3(0.,2.,0.)).xy;
    vec2 alternating = (down2+up2-4.*(down+up1)+6.*fwd.xy)/16.;
    vec2 limited = clamp(corr,lo,up) - .54*alternating;
    gl_FragColor = vec4(clamp(limited,min(lo,min(down,up1)),max(up,max(down,up1))), fwd.z, source.w);
  }
`;

// ============================================================================
// Fire volume. One convex exit surface gives an exact interval from
// either eye, including a user looking down the length of the burner.
// ============================================================================

const FIRE_VERT = /* glsl */ `
  varying vec3 vExit;
  varying vec3 vRay;
  varying vec4 vClip;
  flat varying float vSegment;

  void main() {
    // simRoot is a rigid, upright frame. Interpolate the unnormalised
    // eye ray, then normalise per pixel for nearby and oblique views.
    vec3 eye = transpose(mat3(modelMatrix)) * (cameraPosition - modelMatrix[3].xyz);
    vSegment=float(gl_InstanceID);
    vExit = position;
    vRay = position - eye;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.);
    vClip = vec4(projectionMatrix[3].zw,gl_Position.zw);
  }
`;

const FIRE_FRAG = /* glsl */ `
  ${PACKED_3D_COMMON}
  uniform highp sampler3D uEddies;
  vec4 wavelet(vec3 x) {
    vec3 f = fract(x);
    vec3 p = floor(x)+f*f*(3.-2.*f);
    return textureLod(uEddies,(p+.5)/vec3(32.,64.,32.),0.);
  }
  uniform sampler2D uDyeTex;
  uniform vec3 uDomainSize;
  uniform float uCellMeters;
  uniform float uTime;
  uniform float uFlicker;
  uniform float uBlendSteps;
  uniform float uDisplayGain;
  uniform vec2 uBurner;
  uniform float uUseProcedural;
  uniform float uProceduralIntensity;
  varying vec3 vExit;
  varying vec3 vRay;
  varying vec4 vClip;
  flat varying float vSegment;

  // High-chroma physical blackbody emission calibrated for ACESFilmicToneMapping + sRGB output:
  // Deep ruby-crimson wisps -> rich velvety flame orange -> glowing amber-gold -> selective warm gold-white core
  vec3 fireBlackbody(float t) {
    t = clamp(t, 0.0, 1.0);
    vec3 deepRed = vec3(0.46, 0.012, 0.001);
    vec3 crimson = vec3(1.08, 0.10, 0.003);
    vec3 orange  = vec3(1.64, 0.31, 0.009);
    vec3 gold    = vec3(2.87, 1.12, 0.117);
    vec3 core    = vec3(6.31, 3.54, 1.31);
    if (t < 0.20) return mix(deepRed, crimson, t / 0.20);
    if (t < 0.50) return mix(crimson, orange, (t - 0.20) / 0.30);
    if (t < 0.80) return mix(orange, gold, (t - 0.50) / 0.30);
    return mix(gold, core, (t - 0.80) / 0.20);
  }

  float edgeFade(vec3 cellPos, float localY) {
    float fadeCells = max(0.024 / uCellMeters, 1.35);
    float sideX = min(cellPos.x + 0.5, uGrid.x - 0.5 - cellPos.x);
    float sideZ = min(cellPos.z + 0.5, uGrid.z - 0.5 - cellPos.z);
    float topFrac = (uGrid.y - 0.5 - cellPos.y) / max(0.24 * uGrid.y, 2.0);
    // Smooth entry right at the ember bed plane (localY = 0) prevents stepped horizontal cards from above
    float bottom = smoothstep(-0.004, 0.012, localY);
    return smoothstep(0.0, 1.0, sideX / fadeCells)
         * smoothstep(0.0, 1.0, sideZ / fadeCells)
         * smoothstep(0.0, 1.0, topFrac)
         * bottom;
  }

  float proceduralTemp(vec3 localP) {
    vec3 uvw = vec3(
      localP.x / max(uDomainSize.x, 0.01) + 0.5,
      localP.y / max(uDomainSize.y, 0.01),
      localP.z / max(uDomainSize.z, 0.01) + 0.5
    );
    if (uvw.x < 0.0 || uvw.x > 1.0 || uvw.y < 0.0 || uvw.y > 1.0 || uvw.z < 0.0 || uvw.z > 1.0) return 0.0;
    float edgeX = smoothstep(0.04, 0.18, uvw.x) * (1.0 - smoothstep(0.82, 0.96, uvw.x));
    float edgeZ = smoothstep(0.08, 0.38, uvw.z) * (1.0 - smoothstep(0.62, 0.92, uvw.z));
    float hLim = mix(0.32, 0.96, clamp(uProceduralIntensity, 0.0, 1.0));
    float vert = (1.0 - smoothstep(0.0, hLim, uvw.y)) * smoothstep(0.0, 0.06, uvw.y);
    vec3 p = localP * 7.8 - vec3(0.0, uTime * 2.4, 0.0);
    float n1 = fbm3(p);
    float n2 = vnoise3(p * 2.15 + vec3(4.3, -uTime * 1.4, 2.1));
    float shape = (0.65 * n1 + 0.35 * n2) * edgeX * edgeZ;
    return max(0.0, (shape * 1.45 + vert * 0.62 - 0.52) * vert * uProceduralIntensity * 1.7);
  }

  void main() {
    float tExit = length(vRay);
    vec3 dir = vRay / max(tExit, .0001);
    vec3 lo = uDomainSize * vec3(-.5,0.,-.5);
    vec3 hi = lo + uDomainSize;
    vec3 widths = mix(vExit-lo,hi-vExit,lessThan(dir,vec3(0.)));
    vec3 sides = widths/max(abs(dir),vec3(.000001));
    float travel = min(tExit,min(sides.x,min(sides.y,sides.z)));
    if (travel < .0001) discard;
    // Draw consecutive ray intervals back to front. Each interval
    // can independently pass the opaque depth test, so a log can be
    // lit from behind and still have wisps in front of it.
    float segment = travel / float(SEGMENTS);
    float back = vSegment * segment;
    vec3 start = vExit-dir*(back+segment);
    // At grazing angles the line of pilot light is much thinner
    // than a fluid cell. Spend extra steps only along the long axis.
    float spacing = .70;
    #if SEGMENTS == 1
      spacing = mix(spacing,.36,smoothstep(.55,.92,abs(dir.x)));
    #endif
    float stride = max(uCellMeters*spacing,segment/float(MAX_STEPS));
    float transmittance = 1.;
    vec3 accumCol = vec3(0.);
    float depthSum = 0.;
    for (int i=0; i<MAX_STEPS; i++) {
      float t = float(i)*stride;
      if (t>=segment || transmittance<.008) break;
      float stepMeters = min(stride,segment-t);
      t += stepMeters*.5;
      vec3 sampleLocal = start + dir*t;
      float yNorm = sampleLocal.y/uDomainSize.y;
      // Smooth upward-advected 3D domain warp converts discrete voxel contours into crisp,
      // organic curling flame tongues while staying anchored tight at the ember base.
      vec3 warpCoord = sampleLocal * vec3(12., 12.6, 14.) - vec3(0.0, uTime * 11.9, 0.0);
      vec3 warp = wavelet(warpCoord).xyz-.5;
      float warpAmp = 0.005 + 0.054 * smoothstep(0.018, 0.65, yNorm);
      vec3 warpedLocal = sampleLocal + warpAmp * warp * vec3(1.,.55,1.);

      // Convert warped local meters -> fluid cell coords
      vec3 cellPos = vec3(
        (warpedLocal.x + uDomainSize.x * 0.5) / uCellMeters - 0.5,
        warpedLocal.y / uCellMeters - 0.5,
        (warpedLocal.z + uDomainSize.z * 0.5) / uCellMeters - 0.5
      );

      float fade = edgeFade(cellPos, sampleLocal.y);
      if (fade <= 0.001) continue;

      float rawTemp;
      if (uUseProcedural > 0.5) {
        rawTemp = proceduralTemp(warpedLocal);
      } else {
        // Reconstruct at display rate with the same two hardware taps.
        vec4 history = sample3D(uDyeTex, cellPos);
        rawTemp = max(mix(history.w, history.y, uBlendSteps), 0.0);
      }

      #if SEGMENTS == 1
        // The feed slots keep a small pilot along the emitter. It
        // touches the metal even while individual plumes split above.
        float source = 1.-smoothstep(.91,1.,abs(sampleLocal.x)*2./uBurner.x);
        float seat = abs(sampleLocal.z)*2./max(.04,uBurner.y);
        source *= (1.-smoothstep(.08,.39,seat))*(1.-smoothstep(.0,.038,sampleLocal.y));
        rawTemp = max(rawTemp,source*sqrt(uProceduralIntensity)*.83);
      #endif
      if(rawTemp<.012) continue;
      // The hot reaction sheets fold into cooler, entrained air. Break
      // up the tips along the transported vertical axis, not on a screen
      // plane. Fine scale follows the broad eddies instead of drifting.
      vec3 sheet = warpedLocal * vec3(44., 14., 33.);
      sheet.y -= uTime * 11.8;
      sheet += warp.zxy*1.49;
      float crease = .65*wavelet(sheet).a+.35*wavelet(sheet*2.07).a-.5;
      float height = smoothstep(.035,.76,yNorm);
      float tip = smoothstep(.71,1.,yNorm);
      float temp = rawTemp * uDisplayGain * uFlicker;
      temp = max(0.,temp*(1.+(.59+1.03*height)*crease) -
                 (.071+.55*height)*max(.22-crease,0.) - .22*tip);
      if (temp <= 0.02) continue;

      // Balanced optical absorption preserves semi-translucent internal flame depth & warm back-wall glow
      // Luminous sheets lie between the hot gas and entrained air.
      // Preserve the transparent gaps between individual folded flames.
      float layer = 1.-smoothstep(.07,.32,abs(temp-.56));
      float density = smoothstep(.17,.456,temp)*fade*(.56+.68*layer);
      float alphaStep = 1.0 - exp(-37.0 * stepMeters * density);

      // Height-cooled outer tips lean richer amber-crimson while lower combustion zone glows warm gold
      float tempMapped = clamp(temp*mix(1.07,.58,yNorm)+.1*layer-.088,0.,.984);
      vec3 col = fireBlackbody(tempMapped);

      float w = transmittance * alphaStep;
      depthSum += t*w;
      accumCol += w * col;
      transmittance *= (1.0-alphaStep);
    }
    float opacity = 1.-transmittance;
    if (opacity<.008) discard;

    // Test against opaque logs, grate and furniture at the optical
    // centre of each interval. Do not write depth for transparency.
    vec2 zw = mix(vClip.xy,vClip.zw,1.-(back+segment-depthSum/opacity)/tExit);
    gl_FragDepth = .5+.5*zw.x/zw.y;
    gl_FragColor = vec4(accumCol/opacity,opacity);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

// ============================================================================
// GPU-Animated 3D Rising Sparks / Floating Embers
// ============================================================================

const SPARKS_VERT = /* glsl */ `
  attribute vec4 aSeed; // (phase, lifeSec, xNorm, zNorm)
  attribute vec2 aDrift; // (swirlFreq, sizePx)

  uniform float uTime;
  uniform float uIntensity;
  uniform vec3 uEmitterSpan; // (burnerLength, flameHeight, burnerDepth)

  varying float vLife;
  varying float vTwinkle;

  void main() {
    float lifeSec = aSeed.y;
    float age = fract((uTime + aSeed.x * lifeSec) / lifeSec);
    vLife = age;

    // Spawn across burner footprint; rise with slight deceleration and turbulent curl drift
    float rise = pow(age, 0.82) * uEmitterSpan.y * mix(0.65, 1.48, clamp(uIntensity, 0.0, 1.2));
    float swayX = sin(age * 6.2831 * aDrift.x + aSeed.x * 19.3 + uTime * 1.6) * (0.045 + 0.08 * age);
    float swayZ = cos(age * 5.2 * aDrift.x + aSeed.x * 31.7 - uTime * 1.3) * (0.025 + 0.05 * age);

    vec3 localPos = vec3(
      aSeed.z * uEmitterSpan.x * 0.44 + swayX,
      0.03 + rise,
      aSeed.w * uEmitterSpan.z * 0.42 + swayZ
    );

    vTwinkle = 0.65 + 0.35 * sin(uTime * 18.0 + aSeed.x * 62.8);
    vec4 mvPos = modelViewMatrix * vec4(localPos, 1.0);
    float dist = max(-mvPos.z, 0.35);
    float sizeFade = smoothstep(0.0, 0.12, age) * (1.0 - smoothstep(0.65, 1.0, age));
    gl_PointSize = clamp((aDrift.y * 2.8 / dist) * sizeFade * step(0.05, uIntensity), 0.0, 9.0);
    gl_Position = projectionMatrix * mvPos;
  }
`;

const SPARKS_FRAG = /* glsl */ `
  precision highp float;
  uniform float uIntensity;
  varying float vLife;
  varying float vTwinkle;

  void main() {
    if (uIntensity <= 0.05) discard;
    // Slightly vertically elongated rising ember streak feels cinematic rather than static round dots
    vec2 uv = (gl_PointCoord - 0.5) * vec2(2.6, 1.65);
    float d2 = dot(uv, uv);
    if (d2 > 1.0) discard;
    float glow = exp(-d2 * 4.4);
    float fade = smoothstep(0.0, 0.10, vLife) * (1.0 - smoothstep(0.55, 1.0, vLife));
    vec3 hotCol = vec3(2.8, 1.42, 0.30);
    vec3 coolCol = vec3(1.15, 0.20, 0.015);
    vec3 col = mix(hotCol, coolCol, smoothstep(0.15, 0.9, vLife));
    float alpha = glow * fade * vTwinkle * min(uIntensity, 1.15);
    if (alpha < 0.01) discard;
    gl_FragColor = vec4(col * alpha, alpha);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

// ============================================================================
// Capability check & geometry builder
// ============================================================================

let cachedFloatFboSupport: boolean | null = null;

function canRenderHalfFloatFBO(renderer: THREE.WebGLRenderer): boolean {
  if (cachedFloatFboSupport !== null) return cachedFloatFboSupport;
  try {
    const gl = renderer.getContext();
    if (!renderer.capabilities.isWebGL2) {
      cachedFloatFboSupport = false;
      return false;
    }
    const ext = gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float');
    if (!ext) {
      cachedFloatFboSupport = false;
      return false;
    }
    // Quick completeness test with a 4x4 HalfFloat FBO
    const testRt = new THREE.WebGLRenderTarget(4, 4, {
      type: THREE.HalfFloatType,
      format: THREE.RGBAFormat,
      depthBuffer: false,
      stencilBuffer: false,
      minFilter: THREE.NearestFilter,
      magFilter: THREE.NearestFilter,
    });
    const prev = renderer.getRenderTarget();
    renderer.setRenderTarget(testRt);
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    renderer.setRenderTarget(prev);
    testRt.dispose();
    cachedFloatFboSupport = status === gl.FRAMEBUFFER_COMPLETE;
  } catch {
    cachedFloatFboSupport = false;
  }
  return cachedFloatFboSupport;
}

function buildSparksGeometry(burnerLength: number): THREE.BufferGeometry {
  const count = THREE.MathUtils.clamp(Math.round(18 + burnerLength * 18), 18, 44);
  const positions = new Float32Array(count * 3);
  const seeds = new Float32Array(count * 4);
  const drifts = new Float32Array(count * 2);

  // Deterministic LCG so spark distribution is organic and reproducible
  let rng = 1337 + fireInstanceCounter * 97;
  const nextRand = () => {
    rng = (rng * 1664525 + 1013904223) >>> 0;
    return rng / 4294967296;
  };

  for (let i = 0; i < count; i++) {
    positions[i * 3] = 0;
    positions[i * 3 + 1] = 0;
    positions[i * 3 + 2] = 0;

    seeds[i * 4] = nextRand(); // phase
    seeds[i * 4 + 1] = 0.85 + nextRand() * 0.95; // lifeSec (0.85..1.8s)
    seeds[i * 4 + 2] = (nextRand() - 0.5) * 2.0; // xNorm
    seeds[i * 4 + 3] = (nextRand() - 0.5) * 2.0; // zNorm

    drifts[i * 2] = 0.8 + nextRand() * 1.4; // swirlFreq
    drifts[i * 2 + 1] = 1.6 + nextRand() * 2.1; // base size
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 4));
  geo.setAttribute('aDrift', new THREE.BufferAttribute(drifts, 2));
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.5, 0), Math.max(1.5, burnerLength));
  return geo;
}

// ============================================================================
// Factory: createFireEffect
// ============================================================================

export function createFireEffect(
  spec: ParticleEffectSpec,
  anchorPos: Vec3,
  anchorQuat?: [number, number, number, number],
  options: {
    renderer?: THREE.WebGLRenderer | null;
    isMobileOrXR?: boolean;
    initialIntensity?: number;
    wood?: boolean;
    clearAbove?: boolean;
  } = {},
): FireInstance {
  const instanceIdx = fireInstanceCounter++;
  const phaseOffset = instanceIdx * 2.17 + 0.43;
  const simStartTime = instanceIdx * 41.7;
  let currentIntensity = THREE.MathUtils.clamp(options.initialIntensity ?? 1.0, 0, 2);

  const isMobileOrXR = Boolean(options.isMobileOrXR);
  const layout = computeFireDomain(spec.sizeMeters, isMobileOrXR, !options.wood && options.clearAbove);
  // Compact gas burners feed a central jet. Linear slots and split logs
  // feed a row of tongues along the full length of the bed.
  const aspect = layout.burnerLength / layout.burnerDepth;
  const centre = options.wood ? 0 : 1 - THREE.MathUtils.smoothstep(aspect, 1.72, 3.8);
  const lightProfile = computeFireLightProfile(spec.sizeMeters);

  // Outer anchor group sits at exact USD anchor position with upright world-+Y yaw only
  const group = new THREE.Group();
  group.name = `LocusFire_${spec.id}`;
  group.position.set(anchorPos[0], anchorPos[1], anchorPos[2]);
  const uprightYaw = resolveFireAnchorYaw(anchorQuat);
  group.rotation.set(0, uprightYaw, 0);

  // Inner simulation root aligns local +X with the burner's long axis (quarter turn about +Y when Z is longer)
  const simRoot = new THREE.Group();
  simRoot.name = `LocusFireSimRoot_${spec.id}`;
  if (!layout.longAxisIsX) {
    simRoot.rotation.y = Math.PI * 0.5;
  }
  group.add(simRoot);

  // Determine GPU Eulerian 3D fluid vs procedural volumetric fallback
  const useGPUFluid = Boolean(options.renderer && canRenderHalfFloatFBO(options.renderer));

  const atlasW = layout.nx * layout.nz;
  const atlasH = layout.ny;
  const gridVec = new THREE.Vector3(layout.nx, layout.ny, layout.nz);
  const atlasVec = new THREE.Vector2(atlasW, atlasH);
  const domainVec = new THREE.Vector3(layout.domainX, layout.domainY, layout.domainZ);

  // Optional GPU Fluid solver resources
  let computeScene: THREE.Scene | null = null;
  let computeCam: THREE.OrthographicCamera | null = null;
  let computeQuad: THREE.Mesh | null = null;
  let computeGeo: THREE.PlaneGeometry | null = null;

  let velA: THREE.WebGLRenderTarget | null = null;
  let velB: THREE.WebGLRenderTarget | null = null;
  let dyeA: THREE.WebGLRenderTarget | null = null;
  let dyeB: THREE.WebGLRenderTarget | null = null;
  let dyeFwd: THREE.WebGLRenderTarget | null = null;
  let dyeBwd: THREE.WebGLRenderTarget | null = null;
  let vortRt: THREE.WebGLRenderTarget | null = null;
  let divRt: THREE.WebGLRenderTarget | null = null;
  let presA: THREE.WebGLRenderTarget | null = null;
  let presB: THREE.WebGLRenderTarget | null = null;

  let matSourceDye: THREE.ShaderMaterial | null = null;
  let matVelAdvect: THREE.ShaderMaterial | null = null;
  let matVorticity: THREE.ShaderMaterial | null = null;
  let matConfinement: THREE.ShaderMaterial | null = null;
  let matDivergence: THREE.ShaderMaterial | null = null;
  let matJacobi: THREE.ShaderMaterial | null = null;
  let matProject: THREE.ShaderMaterial | null = null;
  let matDyeAdvect: THREE.ShaderMaterial | null = null;
  let matMacCormack: THREE.ShaderMaterial | null = null;

  const fallbackZeroTex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1);
  fallbackZeroTex.needsUpdate = true;

  const makeRT = (): THREE.WebGLRenderTarget =>
    new THREE.WebGLRenderTarget(atlasW, atlasH, {
      type: THREE.HalfFloatType,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      wrapS: THREE.ClampToEdgeWrapping,
      wrapT: THREE.ClampToEdgeWrapping,
      depthBuffer: false,
      stencilBuffer: false,
      generateMipmaps: false,
    });

  const makeComputeMat = (fragmentShader: string, uniforms: Record<string, THREE.IUniform>): THREE.ShaderMaterial =>
    new THREE.ShaderMaterial({
      vertexShader: COMPUTE_VERT,
      fragmentShader,
      uniforms: {
        uGrid: { value: gridVec },
        uAtlasSize: { value: atlasVec },
        ...uniforms,
      },
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
      blending: THREE.NoBlending,
    });

  const h = layout.cellMeters;
  const lengthCells = layout.burnerLength * (1 - centre * .28) / h;
  const depthCells = layout.burnerDepth * (1 - centre * .17) / h;
  const centerX = (layout.nx - 1) * 0.5;
  const centerZ = (layout.nz - 1) * 0.5;
  const sourceHalfHeightCells = 0.028 / h;
  const sourceCenterRow = sourceHalfHeightCells - 0.5;
  const burnerBounds = new THREE.Vector4(
    centerX - lengthCells * 0.5,
    centerX + lengthCells * 0.5,
    centerZ - depthCells * 0.5,
    centerZ + depthCells * 0.5,
  );
  const sourceFalloff = new THREE.Vector2(
    Math.max(1.0, Math.min(0.085 / h, 0.16 * lengthCells)),
    Math.max(0.8, 0.34 * depthCells),
  );

  if (useGPUFluid) {
    velA = makeRT();
    velB = makeRT();
    dyeA = makeRT();
    dyeB = makeRT();
    dyeFwd = makeRT();
    dyeBwd = makeRT();
    vortRt = makeRT();
    divRt = makeRT();
    presA = makeRT();
    presB = makeRT();

    matSourceDye = makeComputeMat(SOURCE_DYE_FRAG, {
      uDyeIn: { value: dyeA.texture },
      uDt: { value: SUBSTEP_DT },
      uTime: { value: simStartTime },
      uSourceCenterRow: { value: sourceCenterRow },
      uSourceHalfHeight: { value: sourceHalfHeightCells },
      uBurnerBounds: { value: burnerBounds },
      uSourceFalloff: { value: sourceFalloff },
      uSourceFuelRate: { value: 6.2 },
      uSourceTemp: { value: 1.65 },
      uMinFeed: { value: options.wood ? .25 : .14 + .1 * centre },
      uSourceNoiseFreq: { value: (options.wood ? 7.55 : 9.2) * h },
    });

    matVelAdvect = makeComputeMat(VEL_ADVECT_FRAG, {
      uVelIn: { value: velA.texture },
      uDyeIn: { value: dyeB.texture },
      uDt: { value: SUBSTEP_DT },
      uTime: { value: simStartTime },
      // A short log bed loses more heat at the sides. Preserve the upper
      // tongues without increasing the brightness of the entire flame.
      uBuoyancy: { value: (3.97 + 1.2 * centre + 1.07 * (1 - THREE.MathUtils.smoothstep(layout.burnerLength, 0.6, 1.15))) / h },
      uFuelWeight: { value: 0.16 / h },
      uTurbStrength: { value: 1.35 / h },
      uTurbFreq: { value: 16.0 * h },
    });

    matVorticity = makeComputeMat(VORTICITY_FRAG, {
      uVelIn: { value: velB.texture },
    });

    matConfinement = makeComputeMat(CONFINEMENT_FRAG, {
      uVelIn: { value: velB.texture },
      uVortTex: { value: vortRt.texture },
      uDt: { value: SUBSTEP_DT },
      uVortStrength: { value: 5.5 },
    });

    matDivergence = makeComputeMat(DIVERGENCE_FRAG, {
      uVelIn: { value: velA.texture },
    });

    matJacobi = makeComputeMat(JACOBI_FRAG, {
      uPresIn: { value: presA.texture },
      uDivTex: { value: divRt.texture },
    });

    matProject = makeComputeMat(PROJECT_FRAG, {
      uVelIn: { value: velA.texture },
      uPresTex: { value: presA.texture },
      uDyeTex: { value: dyeB.texture },
      uDt: { value: SUBSTEP_DT },
      uMaxVel: { value: 1.75 / h },
    });

    matDyeAdvect = makeComputeMat(DYE_ADVECT_FRAG, {
      uVelTex: { value: velB.texture },
      uDyeIn: { value: dyeB.texture },
      uDt: { value: SUBSTEP_DT },
      uDirection: { value: 1.0 },
    });

    matMacCormack = makeComputeMat(MACCORMACK_FRAG, {
      uVelTex: { value: velB.texture },
      uOrigTex: { value: dyeB.texture },
      uFwdTex: { value: dyeFwd.texture },
      uBwdTex: { value: dyeBwd.texture },
      uDt: { value: SUBSTEP_DT },
    });

    computeGeo = new THREE.PlaneGeometry(2, 2);
    computeQuad = new THREE.Mesh(computeGeo, matSourceDye);
    computeQuad.frustumCulled = false;
    computeScene = new THREE.Scene();
    computeScene.add(computeQuad);
    computeCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  }

  const volumeGeo = new THREE.BoxGeometry(layout.domainX,layout.domainY,layout.domainZ);
  volumeGeo.translate(0,layout.domainY*.5,0);
  const segments=options.wood ? (isMobileOrXR ? 4 : 6) : 1;
  const eddies = flameField();
  const volumeMat = new THREE.ShaderMaterial({
    vertexShader: FIRE_VERT,
    fragmentShader: FIRE_FRAG,
    defines: { MAX_STEPS: segments === 1 ? layout.maxRaySteps*2 : Math.ceil(layout.maxRaySteps/segments), SEGMENTS: segments },
    transparent: true,
    depthTest: true,
    depthWrite: false,
    blending: THREE.NormalBlending,
    side: THREE.BackSide,
    uniforms: {
      uGrid: { value: gridVec },
      uAtlasSize: { value: atlasVec },
      uEddies: { value: eddies },
      uDyeTex: { value: dyeA ? dyeA.texture : fallbackZeroTex },
      uDomainSize: { value: domainVec },
      uCellMeters: { value: h },
      uTime: { value: simStartTime },
      uFlicker: { value: 1.0 },
      uBlendSteps: { value: 1.0 },
      uDisplayGain: { value: 1.05 },
      uBurner: { value: new THREE.Vector2(layout.burnerLength, layout.burnerDepth) },
      uUseProcedural: { value: useGPUFluid ? 0.0 : 1.0 },
      uProceduralIntensity: { value: currentIntensity },
    },
  });
  const volumeMesh = new THREE.InstancedMesh(volumeGeo,volumeMat,segments);
  volumeMesh.name = `LocusFireVolume_${spec.id}`;
  volumeMesh.renderOrder = 4;
  simRoot.add(volumeMesh);

  // Rising GPU ember sparks (1 draw call)
  const sparksGeo = buildSparksGeometry(layout.burnerLength);
  const sparksMat = new THREE.ShaderMaterial({
    vertexShader: SPARKS_VERT,
    fragmentShader: SPARKS_FRAG,
    transparent: true,
    depthTest: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uTime: { value: simStartTime },
      uIntensity: { value: currentIntensity },
      uEmitterSpan: { value: new THREE.Vector3(layout.burnerLength, layout.flameHeight, layout.burnerDepth) },
    },
  });
  const sparksPoints = new THREE.Points(sparksGeo, sparksMat);
  sparksPoints.name = `LocusFireSparks_${spec.id}`;
  sparksPoints.renderOrder = 5;
  if (options.wood) simRoot.add(sparksPoints);

  // Organic dynamic warm golden-amber firelight(s) (~2250K avoids salmon/pink cast against twilight shadows)
  const lights: THREE.PointLight[] = [];
  const baseLightCol = new THREE.Color(0xffa23e);
  const hotLightCol = new THREE.Color(0xffc36c);
  const coolLightCol = new THREE.Color(0xf0721e);
  const tmpLightCol = new THREE.Color();

  const lightPositionsX = lightProfile.dualLightOffset > 0
    ? [-lightProfile.dualLightOffset, lightProfile.dualLightOffset]
    : [0];
  const perLightBaseIntensity = lightProfile.baseIntensity / lightPositionsX.length;

  for (let i = 0; i < lightPositionsX.length; i++) {
    const pt = new THREE.PointLight(baseLightCol.getHex(), perLightBaseIntensity, lightProfile.attenuationRadius, 2);
    pt.position.set(lightPositionsX[i], lightProfile.heightMeters, 0);
    pt.castShadow = false;
    simRoot.add(pt);
    lights.push(pt);
  }

  // Runtime state
  let simTime = simStartTime;
  let phase = 1;
  let zeroSubsteps = currentIntensity <= 0.001 ? 90 : 0;
  let settledAtZero = currentIntensity <= 0.001;
  let warmedUp = false;
  let lastBreathing = 1.0;

  // Scratch vectors (zero per-frame heap allocations)
  const tmpFireWorld = new THREE.Vector3();
  const tmpCamWorld = new THREE.Vector3();
  const fireEyes = new ViewFrustum();
  const worldBox = new THREE.Box3();
  // Include the high, windblown sparks as well as the simulation domain.
  volumeGeo.computeBoundingBox();
  const fireBox = volumeGeo.boundingBox!.clone().expandByScalar(.08);
  if (options.wood) {
    const x = layout.burnerLength*.44+.16, z = layout.burnerDepth*.42+.11;
    fireBox.expandByPoint(new THREE.Vector3(-x,0,-z));
    fireBox.expandByPoint(new THREE.Vector3(x,.08+1.65*layout.flameHeight,z));
    sparksGeo.boundingSphere = fireBox.getBoundingSphere(new THREE.Sphere());
  }

  const runComputePass = (
    renderer: THREE.WebGLRenderer,
    mat: THREE.ShaderMaterial,
    target: THREE.WebGLRenderTarget,
  ) => {
    computeQuad!.material = mat;
    renderer.setRenderTarget(target);
    renderer.render(computeScene!, computeCam!);
  };

  const clearAllTargets = (renderer: THREE.WebGLRenderer) => {
    if (!useGPUFluid || !velA || !velB || !dyeA || !dyeB || !presA || !presB) return;
    const prevTarget = renderer.getRenderTarget();
    const prevXr = renderer.xr.enabled;
    const prevClearCol = renderer.getClearColor(new THREE.Color());
    const prevClearAlpha = renderer.getClearAlpha();
    renderer.xr.enabled = false;
    renderer.setClearColor(0x000000, 0);
    for (const rt of [velA, velB, dyeA, dyeB, dyeFwd!, dyeBwd!, vortRt!, divRt!, presA, presB]) {
      renderer.setRenderTarget(rt);
      renderer.clear(true, false, false);
    }
    renderer.setClearColor(prevClearCol, prevClearAlpha);
    renderer.xr.enabled = prevXr;
    renderer.setRenderTarget(prevTarget);
  };

  const stepFluidSubsteps = (renderer: THREE.WebGLRenderer, count: number) => {
    if (
      !useGPUFluid || count <= 0
      || !velA || !velB || !dyeA || !dyeB || !dyeFwd || !dyeBwd
      || !vortRt || !divRt || !presA || !presB
      || !matSourceDye || !matVelAdvect || !matVorticity || !matConfinement
      || !matDivergence || !matJacobi || !matProject || !matDyeAdvect || !matMacCormack
    ) return;

    let vA: THREE.WebGLRenderTarget = velA;
    let vB: THREE.WebGLRenderTarget = velB;
    const dA: THREE.WebGLRenderTarget = dyeA;
    const dB: THREE.WebGLRenderTarget = dyeB;
    let pA: THREE.WebGLRenderTarget = presA;
    let pB: THREE.WebGLRenderTarget = presB;

    const prevTarget = renderer.getRenderTarget();
    const prevXr = renderer.xr.enabled;
    const prevAutoClear = renderer.autoClear;
    const prevShadowAuto = renderer.shadowMap.autoUpdate;

    renderer.xr.enabled = false;
    renderer.autoClear = false;
    renderer.shadowMap.autoUpdate = false;

    for (let s = 0; s < count; s++) {
      simTime += SUBSTEP_DT;
      const activeFuel = currentIntensity > 0.001;
      const fuelRate = activeFuel ? (options.wood ? 6.5 : 6.2) * currentIntensity : 0.0;
      const srcTemp = activeFuel ? (options.wood ? 1.76 : 1.65) * Math.min(1.18, 0.48 + 0.52 * currentIntensity) : 0.0;

      // 1a. Source + Combustion + Cooling: dA -> dB
      matSourceDye.uniforms.uDyeIn.value = dA.texture;
      matSourceDye.uniforms.uTime.value = simTime;
      matSourceDye.uniforms.uSourceFuelRate.value = fuelRate;
      matSourceDye.uniforms.uSourceTemp.value = srcTemp;
      runComputePass(renderer, matSourceDye, dB);

      // 1b + 2. Buoyancy + Velocity Advection + Curl Turbulence: vA + dB -> vB
      matVelAdvect.uniforms.uVelIn.value = vA.texture;
      matVelAdvect.uniforms.uDyeIn.value = dB.texture;
      matVelAdvect.uniforms.uTime.value = simTime;
      runComputePass(renderer, matVelAdvect, vB);

      // 3a. Vorticity: vB -> vortRt
      matVorticity.uniforms.uVelIn.value = vB.texture;
      runComputePass(renderer, matVorticity, vortRt);

      // 3b. Vorticity Confinement: vB + vortRt -> vA
      matConfinement.uniforms.uVelIn.value = vB.texture;
      matConfinement.uniforms.uVortTex.value = vortRt.texture;
      runComputePass(renderer, matConfinement, vA);

      // 4. Divergence: vA -> divRt
      matDivergence.uniforms.uVelIn.value = vA.texture;
      runComputePass(renderer, matDivergence, divRt);

      // 5. Pressure Jacobi iterations (pA <-> pB)
      for (let j = 0; j < JACOBI_ITERATIONS; j++) {
        matJacobi.uniforms.uPresIn.value = pA.texture;
        matJacobi.uniforms.uDivTex.value = divRt.texture;
        runComputePass(renderer, matJacobi, pB);
        const tmp = pA;
        pA = pB;
        pB = tmp;
      }

      // 6. Projection + Slip Wall + Damping: vA + pA + dB -> vB
      matProject.uniforms.uVelIn.value = vA.texture;
      matProject.uniforms.uPresTex.value = pA.texture;
      matProject.uniforms.uDyeTex.value = dB.texture;
      runComputePass(renderer, matProject, vB);
      // Swap so vA holds latest projected velocity
      const tmpV = vA;
      vA = vB;
      vB = tmpV;

      // 7a. MacCormack Forward Dye Advection: dB -> dyeFwd
      matDyeAdvect.uniforms.uVelTex.value = vA.texture;
      matDyeAdvect.uniforms.uDyeIn.value = dB.texture;
      matDyeAdvect.uniforms.uDirection.value = 1.0;
      runComputePass(renderer, matDyeAdvect, dyeFwd);

      // 7b. MacCormack Backward Dye Advection: dyeFwd -> dyeBwd
      matDyeAdvect.uniforms.uDyeIn.value = dyeFwd.texture;
      matDyeAdvect.uniforms.uDirection.value = -1.0;
      runComputePass(renderer, matDyeAdvect, dyeBwd);

      // 7c. MacCormack Clamped Correction: dB + dyeFwd + dyeBwd -> dA
      matMacCormack.uniforms.uVelTex.value = vA.texture;
      matMacCormack.uniforms.uOrigTex.value = dB.texture;
      matMacCormack.uniforms.uFwdTex.value = dyeFwd.texture;
      matMacCormack.uniforms.uBwdTex.value = dyeBwd.texture;
      runComputePass(renderer, matMacCormack, dA);

      if (!activeFuel) {
        zeroSubsteps++;
        if (zeroSubsteps >= 65) {
          settledAtZero = true;
          break;
        }
      } else {
        zeroSubsteps = 0;
        settledAtZero = false;
      }
    }

    velA = vA;
    velB = vB;
    presA = pA;
    presB = pB;
    volumeMat.uniforms.uDyeTex.value = dA.texture;
    volumeMat.uniforms.uBlendSteps.value = 1;
    volumeMat.uniforms.uTime.value = sparksMat.uniforms.uTime.value = simTime;

    renderer.shadowMap.autoUpdate = prevShadowAuto;
    renderer.autoClear = prevAutoClear;
    renderer.xr.enabled = prevXr;
    renderer.setRenderTarget(prevTarget);
  };

  // Run synchronous init warm-up if renderer is available and fire starts active
  if (useGPUFluid && options.renderer) {
    clearAllTargets(options.renderer);
    if (currentIntensity > 0.001) {
      stepFluidSubsteps(options.renderer, WARMUP_SUBSTEPS);
      warmedUp = true;
    } else {
      warmedUp = true;
      volumeMesh.visible = false;
      sparksPoints.visible = false;
      for (const l of lights) l.intensity = 0;
    }
  } else if (currentIntensity <= 0.001) {
    volumeMesh.visible = false;
    sparksPoints.visible = false;
    for (const l of lights) l.intensity = 0;
  }

  return {
    id: spec.id,
    group,
    lights,
    domain: layout,
    field: {
      dye: volumeMat.uniforms.uDyeTex,
      blend: volumeMat.uniforms.uBlendSteps,
      visible: { get value() { return volumeMesh.visible ? 1 : 0; } },
    },
    setIntensity: (intensity: number, immediate = false) => {
      const clamped = THREE.MathUtils.clamp(intensity, 0, 2);
      // A paused simulation cannot burn down or build a new plume.
      // Initialise one settled frame when the user explicitly changes fuel.
      if (immediate && clamped !== currentIntensity && useGPUFluid) {
        warmedUp = false;
        phase = 1;
      }
      currentIntensity = clamped;
      sparksMat.uniforms.uIntensity.value = clamped;
      volumeMat.uniforms.uProceduralIntensity.value = clamped;

      if (clamped <= 0.001) {
        if (immediate || !useGPUFluid) {
          settledAtZero = true;
          zeroSubsteps = 90;
          volumeMesh.visible = false;
          sparksPoints.visible = false;
          for (const l of lights) l.intensity = 0;
        } else {
          // Allow fluid flames to burn down organically over ~1 second before hiding
          sparksPoints.visible = false;
          for (const l of lights) l.intensity = 0;
        }
      } else {
        settledAtZero = false;
        zeroSubsteps = 0;
        volumeMesh.visible = true;
        sparksPoints.visible = true;
      }
    },
    getIntensity: () => currentIntensity,
    getBreathingFactor: () => lastBreathing,
    isUsingGPUFluid: () => useGPUFluid,
    update: (renderer, elapsed, delta, camera, motionEnabled) => {
      // Lazy warmup if renderer wasn't passed at construction
      if (useGPUFluid && !warmedUp) {
        clearAllTargets(renderer);
        if (currentIntensity > 0.001) {
          stepFluidSubsteps(renderer, WARMUP_SUBSTEPS);
        }
        warmedUp = true;
      }

      if ((settledAtZero || !motionEnabled) && currentIntensity <= 0.001) {
        settledAtZero = true;
        volumeMesh.visible = false;
        sparksPoints.visible = false;
        for (const l of lights) l.intensity = 0;
        lastBreathing = 1.0;
        return;
      }

      // A fire on another floor can be visible from a balcony or in flight.
      let culled = false;
      let farThrottled = false;
      if (camera) {
        simRoot.updateWorldMatrix(true,false);
        worldBox.copy(fireBox).applyMatrix4(simRoot.matrixWorld);
        worldBox.getCenter(tmpFireWorld);
        tmpCamWorld.setFromMatrixPosition(camera.matrixWorld);
        fireEyes.update(camera,renderer.xr.isPresenting ? renderer.xr.getCamera() : null);
        culled = !fireEyes.intersects(worldBox);
        farThrottled = tmpFireWorld.distanceToSquared(tmpCamWorld)>81;
      }

      // Flicker & warm color temperature feedback
      const flickerState = evaluateFireFlicker(elapsed, phaseOffset);
      lastBreathing = 1.0 + 0.11 * flickerState.swell;

      if (currentIntensity > 0.001) {
        const effInt = perLightBaseIntensity * Math.min(currentIntensity, 1.35);
        for (let i = 0; i < lights.length; i++) {
          const lf = i === 0 ? flickerState : evaluateFireFlicker(elapsed, phaseOffset + 1.9);
          lights[i].intensity = effInt * lf.intensityFactor;
          if (lf.tempShift >= 0) {
            tmpLightCol.copy(baseLightCol).lerp(hotLightCol, Math.min(1, lf.tempShift * 2.2));
          } else {
            tmpLightCol.copy(baseLightCol).lerp(coolLightCol, Math.min(1, -lf.tempShift * 2.2));
          }
          lights[i].color.copy(tmpLightCol);
        }
      } else {
        // Gentle ember tail while burning down
        const burnDownFrac = Math.max(0, 1 - zeroSubsteps / 45);
        for (const l of lights) {
          l.intensity = perLightBaseIntensity * 0.25 * burnDownFrac * burnDownFrac;
        }
      }

      // The off-camera light still flickers and an extinguished fire must
      // finish cooling down, even while both eyes are turned away.
      if (!motionEnabled || (culled && currentIntensity > .001)) return;

      if (useGPUFluid) {
        phase = advanceFirePhase(phase, delta, farThrottled);
        if (phase > 1) {
          phase -= 1;
          stepFluidSubsteps(renderer, 1);
          if (settledAtZero && currentIntensity <= 0.001) {
            volumeMesh.visible = false;
            sparksPoints.visible = false;
            for (const l of lights) l.intensity = 0;
            return;
          }
        }
        volumeMat.uniforms.uBlendSteps.value = phase;
      } else {
        simTime += Math.max(0, delta);
      }

      const presentationTime = simTime + (phase - 1) * SUBSTEP_DT;
      volumeMat.uniforms.uTime.value = presentationTime;
      volumeMat.uniforms.uFlicker.value = 1.0 + 0.12 * (flickerState.intensityFactor - 1.0) / 0.28;
      sparksMat.uniforms.uTime.value = presentationTime;
    },
    dispose: () => {
      volumeMesh.dispose();
      volumeGeo.dispose();
      volumeMat.dispose();
      eddies.dispose();
      sparksGeo.dispose();
      sparksMat.dispose();
      fallbackZeroTex.dispose();
      computeGeo?.dispose();
      for (const m of [
        matSourceDye,
        matVelAdvect,
        matVorticity,
        matConfinement,
        matDivergence,
        matJacobi,
        matProject,
        matDyeAdvect,
        matMacCormack,
      ]) {
        m?.dispose();
      }
      for (const rt of [velA, velB, dyeA, dyeB, dyeFwd, dyeBwd, vortRt, divRt, presA, presB]) {
        rt?.dispose();
      }
    },
  };
}
