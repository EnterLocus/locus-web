import { describe, expect, it } from 'vitest';
import {
  computeRoomViewForwardYaw,
  computeSeatPose,
  computeViewGroundY,
  evaluateSunPath,
} from '../src/core/coordinates';
import { defaultLightsForView, resolveInitialState, serializeShareUrl } from '../src/core/state';
import type { CatalogData, RoomManifest, ViewManifest } from '../src/types/catalog';

function makeRoom(id: string, yaw: number, viewForwardYawRadians?: number | null): RoomManifest {
  return {
    id,
    internalId: id,
    title: id,
    caption: '',
    license: 'CC-BY-4.0',
    downloadVersion: '1.0.0',
    sceneUrl: 'assets/scene.glb',
    bounds: { min: [-5, 0.5, -5], max: [5, 4.0, 5] },
    stats: { meshCount: 5, triangleCount: 500, materialCount: 2, animationCount: 0, glbByteCount: 500 },
    anchors: {},
    animationNames: [],
    viewForwardYawRadians,
    viewGroundFloorOffsetMeters: 1.4,
    viewGroundKeepOut: true,
    seats: [
      { id: 'seat-a', title: 'A', anchorXZ: [0.5, 0.5], sourceFloorOffset: 0.2, eyeHeight: 1.2, yawRadians: yaw },
      { id: 'seat-b', title: 'B', anchorXZ: [0.8, 0.2], sourceFloorOffset: 0.2, eyeHeight: 1.1, yawRadians: 0 },
    ],
    seatGroups: [],
    lighting: { luminaireGroups: [] },
    particleEffects: [],
    interactiveStates: [],
    ambientAnimations: [],
    features: [],
    support: { supported: [], degraded: [] },
    credit: 'EnterLocus.com',
  };
}

function makeView(id: string, condition?: string): ViewManifest {
  return {
    id,
    internalId: id,
    title: id,
    caption: '',
    license: 'LicenseRef-EnterLocus-Example',
    downloadVersion: '1.0.0',
    panorama: { url: 'assets/p.webp', width: 4096, height: 2048, initialYawDegrees: 0 },
    skyRadiusMeters: 500,
    environment: { condition },
    fireflies: [],
    ambientAnimations: [],
    features: [],
    support: { supported: [], degraded: [] },
    credit: 'Locus',
  };
}

describe('Room/View composition edge cases', () => {
  it('honors explicit viewForwardYawRadians and viewGroundFloorOffsetMeters', () => {
    const r = makeRoom('space.custom', Math.PI, Math.PI / 2);
    expect(computeRoomViewForwardYaw(r)).toBeCloseTo(Math.PI / 2, 5);
    expect(computeViewGroundY(r)).toBeCloseTo(1.9, 5);
    const p2 = computeSeatPose(r, r.seats[1]);
    expect(p2.x).toBeCloseTo(3.0, 5);
    expect(p2.z).toBeCloseTo(-3.0, 5);
    expect(p2.floorY).toBeCloseTo(0.7, 5);
    expect(p2.eyeY).toBeCloseTo(1.8, 5);
  });

  it('turns Room lights on automatically for dusk/night Views and off for day Views', () => {
    expect(defaultLightsForView(makeView('v-night', 'night'), null)).toBe(true);
    expect(defaultLightsForView(makeView('v-dusk', 'dusk'), null)).toBe(true);
    expect(defaultLightsForView(makeView('v-day', 'day'), null)).toBe(false);
    expect(defaultLightsForView(makeView('v-default'), null)).toBe(false);
  });

  it('handles wrapped sunPath hours cleanly across midnight boundary', () => {
    const sp = {
      sunFreeSky: true,
      maxElevationDegrees: 50,
      peakIlluminanceLux: 5000,
      nightIlluminanceLux: 0,
    };
    const h0 = evaluateSunPath(sp, 0);
    const h24 = evaluateSunPath(sp, 24);
    const hNeg = evaluateSunPath(sp, -24);
    expect(h0.elevationDegrees).toBeCloseTo(h24.elevationDegrees, 5);
    expect(h0.elevationDegrees).toBeCloseTo(hNeg.elevationDegrees, 5);
  });

  it('preserves motion=0 and sound=0 flags in share URLs', () => {
    const catalog: CatalogData = {
      schemaVersion: 1,
      profile: 'all',
      defaultRoomId: 'space.r1',
      defaultViewId: 'destination.v1',
      rooms: [makeRoom('space.r1', 0)],
      views: [makeView('destination.v1', 'day')],
    };
    const st = resolveInitialState(catalog, '?room=space.r1&view=destination.v1&sound=0&motion=0&lights=1');
    expect(st.soundEnabled).toBe(false);
    expect(st.motionEnabled).toBe(false);
    expect(st.lightsOn).toBe(true);

    const url = serializeShareUrl(st, 'https://locus-web.example/');
    expect(url).toContain('sound=0');
    expect(url).toContain('motion=0');
    expect(url).toContain('lights=1');
  });
});
