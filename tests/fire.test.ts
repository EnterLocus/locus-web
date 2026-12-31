import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  advanceFirePhase,
  computeFireDomain,
  createFireEffect,
  computeFireLightProfile,
  evaluateFireFlicker,
  resolveFireAnchorYaw,
} from '../src/engine/FireSimulation';

function quatFromEulerY(yawRad: number): [number, number, number, number] {
  const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yawRad);
  return [q.x, q.y, q.z, q.w];
}

function composeQuat(
  a: [number, number, number, number],
  b: [number, number, number, number],
): [number, number, number, number] {
  const qa = new THREE.Quaternion(...a);
  const qb = new THREE.Quaternion(...b);
  qa.multiply(qb);
  return [qa.x, qa.y, qa.z, qa.w];
}

function angleDiff(a: number, b: number): number {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return Math.abs(d);
}

describe('FireSimulation coordinate recovery (resolveFireAnchorYaw)', () => {
  const rxPlus90: [number, number, number, number] = [Math.SQRT1_2, 0, 0, Math.SQRT1_2];
  const rxMinus90: [number, number, number, number] = [-Math.SQRT1_2, 0, 0, Math.SQRT1_2];

  it('returns 0 for missing, identity, or degenerate quaternions', () => {
    expect(resolveFireAnchorYaw(undefined)).toBe(0);
    expect(resolveFireAnchorYaw([0, 0, 0, 1])).toBeCloseTo(0, 5);
    expect(resolveFireAnchorYaw([0, 0, 0, 0])).toBe(0);
  });

  it('undoes legacy Blender USD->GLB Rx(+90°) and Rx(-90°) conjugation cleanly', () => {
    expect(angleDiff(resolveFireAnchorYaw(rxPlus90), 0)).toBeLessThan(1e-4);
    expect(angleDiff(resolveFireAnchorYaw(rxMinus90), 0)).toBeLessThan(1e-4);
  });

  it('preserves authored diagonal fireplace yaw identically with or without legacy Rx(+90°)', () => {
    for (const yawDeg of [-135, -90, -45, 30, 45, 90, 150]) {
      const yawRad = (yawDeg * Math.PI) / 180;
      const upright = quatFromEulerY(yawRad);
      const legacyConjugated = composeQuat(upright, rxPlus90);

      expect(angleDiff(resolveFireAnchorYaw(upright), yawRad)).toBeLessThan(1e-3);
      expect(angleDiff(resolveFireAnchorYaw(legacyConjugated), yawRad)).toBeLessThan(1e-3);
    }
  });
});

describe('FireSimulation universal domain sizing across all 7 approved fireplaces', () => {
  const canonicalFixtures: Array<{ label: string; sizeMeters: [number, number, number]; expectLongX: boolean }> = [
    { label: 'horizon-atelier/hearth-fire', sizeMeters: [0.96, 0.04, 0.095], expectLongX: true },
    { label: 'lakeside-cabin/fireplace-fire', sizeMeters: [0.14, 0.04, 0.6], expectLongX: false },
    { label: 'hilltop-villa/fireplace-fire', sizeMeters: [0.16, 0.05, 1.9], expectLongX: false },
    { label: 'hilltop-villa/fire-table', sizeMeters: [1.5, 0.04, 0.14], expectLongX: true },
    { label: 'crossbeam-house/hearth', sizeMeters: [0.24, 0.42, 0.62], expectLongX: false },
    { label: 'crossbeam-house/roof-table', sizeMeters: [0.24, 0.32, 0.42], expectLongX: false },
    { label: 'christmas-cabin/fireplace-fire', sizeMeters: [0.13, 0.04, 0.64], expectLongX: false },
  ];

  const assertDomain = (label: string, sizeMeters: [number, number, number], expectLongX: boolean) => {
    const [sx, sy, sz] = sizeMeters;
    const desktop = computeFireDomain(sizeMeters, false);
    const mobile = computeFireDomain(sizeMeters, true);

    expect(desktop.longAxisIsX, label).toBe(expectLongX);
    expect(desktop.burnerLength, label).toBeCloseTo(Math.max(sx, sz), 4);
    expect(desktop.burnerDepth, label).toBeCloseTo(Math.min(sx, sz), 4);

    // Height stays physically proportioned (never exploding on 1.9m linear hearths or clipping tight niches)
    expect(desktop.flameHeight, label).toBeGreaterThanOrEqual(0.3);
    expect(desktop.flameHeight, label).toBeLessThanOrEqual(0.62);

    // Crossbeam-style tall box clearances stay well below lintels
    if (sy >= 0.2) {
      expect(desktop.flameHeight, label).toBeLessThanOrEqual(sy * 1.18 + 1e-6);
    }

    // GPU 2D-packed 3D volume budgets for both desktop and mobile/Quest 3 WebXR
    expect(desktop.nx * desktop.ny * desktop.nz, label).toBeLessThanOrEqual(26_000);
    expect(desktop.nx * desktop.nz, label).toBeLessThanOrEqual(2048);
    expect(mobile.nx * mobile.ny * mobile.nz, label).toBeLessThanOrEqual(9_600);
    expect(mobile.nx * mobile.nz, label).toBeLessThanOrEqual(2048);

    // The end-on ray is the longest path through a linear burner.
    expect(desktop.maxRaySteps, label).toBeGreaterThanOrEqual(desktop.nx*.55);
    expect(mobile.maxRaySteps, label).toBeLessThan(desktop.maxRaySteps);
    expect(mobile.maxRaySteps, label).toBeGreaterThanOrEqual(mobile.nz);
  };

  it('aligns long axis (X vs Z), respects firebox heights, and fits GPU voxel budgets across canonical specs', () => {
    for (const fx of canonicalFixtures) {
      assertDomain(fx.label, fx.sizeMeters, fx.expectLongX);
    }
  });
});

describe('room and fire interaction', () => {
  it('allows only unobstructed gas jets to rise beyond the conservative box', () => {
    const spec = { id:'jet', displayName:'Fire', preset:'fire' as const,
      anchorEntity:'burner', sizeMeters:[.24,.32,.42] as [number,number,number] };
    for (const mobile of [false,true]) {
      for (const [clearAbove, wood] of [[false,false],[true,false],[true,true]]) {
        const fire = createFireEffect(spec,[0,0,0],undefined,{clearAbove,wood,isMobileOrXR:mobile});
        try {
          const { flameHeight, nx, ny, nz } = fire.domain;
          expect(flameHeight>.5).toBe(clearAbove && !wood);
          expect(nx*ny*nz).toBeLessThanOrEqual(mobile ? 9600 : 26000);
          expect(fire.lights[0].decay).toBe(2);
          expect(fire.lights[0].distance).toBeLessThan(2);
        } finally {
          fire.dispose();
        }
      }
    }
  });
});

describe('FireSimulation dynamic lighting & flicker', () => {
  it('assigns dual offset point lights to wide linear hearths (>= 1.1m) and single light to compact hearths', () => {
    const compact = computeFireLightProfile([0.14, 0.04, 0.6]);
    const wide = computeFireLightProfile([0.16, 0.05, 1.9]);
    const table = computeFireLightProfile([1.5, 0.04, 0.14]);

    expect(compact.dualLightOffset).toBe(0);
    expect(wide.dualLightOffset).toBeGreaterThan(0.35);
    expect(table.dualLightOffset).toBeGreaterThan(0.28);
    expect(wide.baseIntensity).toBeGreaterThan(compact.baseIntensity);
    expect(wide.attenuationRadius).toBeGreaterThan(compact.attenuationRadius);
    expect(compact.heightMeters).toBeGreaterThanOrEqual(0.12);
    expect(compact.heightMeters).toBeLessThanOrEqual(0.19);
  });

  it('produces organic bounded flicker (±28%) that decorrelates across simultaneous fires', () => {
    let minVal = Infinity;
    let maxVal = -Infinity;
    let diffAccum = 0;

    for (let i = 0; i < 600; i++) {
      const t = i * 0.017;
      const a = evaluateFireFlicker(t, 0.43);
      const b = evaluateFireFlicker(t, 2.6);
      expect(a.intensityFactor).toBeGreaterThanOrEqual(0.72 - 1e-6);
      expect(a.intensityFactor).toBeLessThanOrEqual(1.28 + 1e-6);
      minVal = Math.min(minVal, a.intensityFactor);
      maxVal = Math.max(maxVal, a.intensityFactor);
      diffAccum += Math.abs(a.intensityFactor - b.intensityFactor);
    }

    expect(maxVal - minVal).toBeGreaterThan(0.25);
    expect(diffAccum / 600).toBeGreaterThan(0.05);
  });
});

describe('Burner optics', () => {
  it.each([[true, false, 6], [true, true, 4], [false, false, 1], [false, true, 1]] as const)(
    'separates logs and clean gas for wood=%s, mobile=%s', (wood, isMobileOrXR, count) => {
      const fire = createFireEffect({
        id:'test', displayName:'Hearth', preset:'fire', anchorEntity:'burner', sizeMeters:[.6,.05,.14],
      }, [0,0,0], undefined, { renderer:null, wood, isMobileOrXR });
      try {
        const volume = fire.group.getObjectByName('LocusFireVolume_test') as THREE.InstancedMesh;
        expect(volume.count).toBe(count);
        expect(Boolean(fire.group.getObjectByName('LocusFireSparks_test'))).toBe(wood);
        const material = volume.material as THREE.ShaderMaterial;
        expect(material.defines.SEGMENTS).toBe(count);
        expect(material.defines.MAX_STEPS * count).toBeGreaterThanOrEqual(fire.domain.maxRaySteps);
        fire.setIntensity(0, true);
        expect(volume.visible).toBe(false);
        fire.setIntensity(.6, true);
        expect(volume.visible).toBe(true);
      } finally {
        fire.dispose();
      }
    },
  );
});

describe('Fire presentation clock', () => {
  it.each([60, 72, 90, 120])('advances every display frame at %d Hz', hz => {
    let phase = 1, solved = 0;
    for (let i = 1; i <= 2 * hz; ++i) {
      phase = advanceFirePhase(phase, 1/hz, i > hz);
      if (phase > 1) {
        solved++;
        phase -= 1;
      }
      const presented = solved + phase - 1;
      expect(presented).toBeCloseTo((Math.min(i,hz)*45 + Math.max(0,i-hz)*22)/hz, 8);
    }
    expect(solved).toBeLessThanOrEqual(68);
  });

  it('caps GPU work at one solve per frame without replay after a stall', () => {
    expect(advanceFirePhase(.42, 3, false)).toBeCloseTo(1.42);
    expect(advanceFirePhase(.42, -1, false)).toBe(.42);
    expect(advanceFirePhase(.42, 0, true)).toBe(.42);
  });
});

describe('Off-camera hearth', () => {
  it('rests outside both eyes, keeps lighting the Room and resumes for either eye', () => {
    const fire = createFireEffect({
      id:'test', displayName:'Hearth', preset:'fire', anchorEntity:'burner', sizeMeters:[.6,.05,.14],
    }, [4,0,-2], undefined, { renderer:null, wood:true });
    const left = new THREE.PerspectiveCamera(45,1,.05,100);
    const right = left.clone();
    const eyes = new THREE.ArrayCamera([left,right]);
    const renderer = {xr:{isPresenting:true, getCamera:()=>eyes}} as THREE.WebGLRenderer;
    const volume = fire.group.getObjectByName('LocusFireVolume_test') as THREE.InstancedMesh;
    const presentation = (volume.material as THREE.ShaderMaterial).uniforms.uTime;
    try {
      fire.setIntensity(1,true);
      fire.update(renderer,2,.016,left,true);
      const stopped = presentation.value;
      const lamp = fire.lights[0].intensity;
      fire.update(renderer,2.3,.016,left,true);
      expect(presentation.value).toBe(stopped);
      expect(fire.lights[0].intensity).not.toBe(lamp);
      right.lookAt(4,.2,-2);
      right.updateMatrixWorld();
      fire.update(renderer,2.6,.016,left,true);
      expect(presentation.value).not.toBe(stopped);
    } finally {
      fire.dispose();
    }
  });
});
