import { describe, expect, it } from 'vitest';
import {
  azElToDirection,
  computeRoomViewForwardYaw,
  computeSeatPose,
  computeViewEnvironmentRotationY,
  computeViewGroundY,
  computeViewRootYawRadians,
  evaluateSunPath,
  forwardVectorFromYaw,
  kelvinToLinearRGB,
  rotateYawY,
} from '../src/core/coordinates';
import { arrivalState, scenes } from '../src/core/scenes';
import { roomLights, parseShareParams, resolveInitialState, serializeShareUrl } from '../src/core/state';
import type { CatalogData, RoomManifest, ViewManifest } from '../src/types/catalog';

const mockRoom: RoomManifest = {
  id: 'space.horizon-atelier',
  internalId: 'space.horizon-atelier-example',
  title: 'Horizon Atelier',
  caption: '',
  license: 'CC-BY-4.0',
  downloadVersion: '1.2.4',
  sceneUrl: 'assets/room.glb',
  bounds: { min: [-6, 0, -4], max: [6, 3.7, 6] },
  stats: { meshCount: 10, triangleCount: 1000, materialCount: 5, animationCount: 0, glbByteCount: 1000 },
  anchors: {},
  animationNames: [],
  viewForwardYawRadians: null,
  viewGroundFloorOffsetMeters: null,
  viewGroundKeepOut: true,
  seats: [
    { id: 'work-desk', title: 'Window Desk', anchorXZ: [0.25, 0.5], sourceFloorOffset: 0.22, eyeHeight: 1.16, yawRadians: Math.PI },
    { id: 'terrace', title: 'Terrace', anchorXZ: [0.5, 0.8], sourceFloorOffset: 0.2, eyeHeight: 1.05, yawRadians: Math.PI },
  ],
  seatGroups: [],
  lighting: { luminaireGroups: [] },
  particleEffects: [],
  interactiveStates: [],
  ambientAnimations: [],
  features: [],
  support: { supported: [], degraded: [] },
  credit: 'Horizon Atelier by EnterLocus.com',
};

const mockView: ViewManifest = {
  id: 'destination.alpine-ridge',
  internalId: 'destination.alpine-ridge',
  title: 'Alpine Ridge',
  caption: '',
  license: 'LicenseRef-EnterLocus-Example',
  downloadVersion: '1.5.0',
  panorama: { url: 'assets/pano.webp', width: 4096, height: 2048, initialYawDegrees: 15 },
  skyRadiusMeters: 500,
  environment: {
    sunPath: {
      sunFreeSky: true,
      startHour: 9,
      maxElevationDegrees: 45,
      peakIlluminanceLux: 6000,
      panoramaBlend: { url: 'assets/night.webp', dayElevationDegrees: -1, nightElevationDegrees: -12 },
    },
  },
  fireflies: [],
  ambientAnimations: [],
  features: [],
  support: { supported: [], degraded: [] },
  credit: 'Locus',
};

const mockCatalog: CatalogData = {
  schemaVersion: 1,
  profile: 'slice',
  defaultRoomId: mockRoom.id,
  defaultViewId: mockView.id,
  rooms: [mockRoom],
  views: [mockView],
};

describe('Places, short links and lighting', () => {
  const train = {...mockRoom,id:'space.ocean-line-car',seats:[{...mockRoom.seats[0],id:'cab'}]};
  const ocean = {...mockView,id:'destination.ocean-line'};
  const catalog = {...mockCatalog, rooms:[mockRoom,train], views:[mockView,ocean]};

  it('starts on the train, tolerates campaigns and never overrides a shared seat', () => {
    for (const link of ['','?scene=ocean-line','?scene=unavailable','?lang=fr&utm_source=launch','?fbclid=x','?quality=smooth']) {
      const opened=arrivalState(catalog,link);
      expect(opened).toMatchObject({roomId:train.id,seatId:'cab',viewId:ocean.id});
      expect(opened.sunHour).toBeCloseTo(16.3);
    }
    expect(arrivalState(catalog,'?scene=ocean-line&sound=0&hour=14')).toMatchObject({
      roomId:train.id,viewId:ocean.id,soundEnabled:false,sunHour:14,
    });
    const specific='?room='+mockRoom.id+'&view='+mockView.id+'&seat=terrace&yaw=-52&scene=ocean-line';
    expect(arrivalState(catalog,specific)).toMatchObject({
      roomId:mockRoom.id,viewId:mockView.id,seatId:'terrace',yawDeg:-52
    });
  });

  it('keeps existing bookmarks without offering duplicate shows, rain or snow cards',()=>{
    for (const [current,old,roomId,viewId] of [
      ['fireworks',['hilltop-starmine','lighthouse-hanabi','winter-fireworks'],'hilltop-villa','tropical-shallow-bay'],
      ['winter',['snowy-alpine-ridge'],'christmas-cabin-living-room','snowy-alpine-ridge'],
      ['rainy-crescent',['cafe-rain'],'courtyard-gallery','sunlit-bay'],
      ['shallow-bay-lighthouse',['crescent-lighthouse'],'lighthouse-lantern-room','tropical-shallow-bay'],
    ] as const) {
      const room={...mockRoom,id:'space.'+roomId}, view={...mockView,id:'destination.'+viewId};
      const available={...catalog,rooms:[train,room],views:[ocean,view]};
      expect(scenes(available).map(s=>s.id)).toEqual(['ocean-line',current]);
      const opened=arrivalState(available,'?scene='+current+'&sound=0');
      expect(opened).toMatchObject({roomId:room.id,viewId:view.id,vista:false,soundEnabled:false});
      for(const name of old) {
        expect(arrivalState(available,'?scene='+name+'&sound=0')).toEqual(opened);
        expect(arrivalState(available,'?scene='+name+'&room='+train.id+'&view='+ocean.id).roomId).toBe(train.id);
      }
    }
  });

  it('requires both members of a Scene to be available',()=>{
    expect(scenes(catalog).map(s=>s.id)).toEqual(['ocean-line']);
    expect(scenes({...catalog,views:[mockView]})).toEqual([]);
    expect(scenes({...catalog,rooms:[mockRoom]})).toEqual([]);
  });

  it('switches at sunset and waits for two degrees of daylight before turning off',()=>{
    let on=false;
    expect([9,.4,0,-5,.1,1.99,2,6].map(h=>on=roomLights('auto',h,on)))
      .toEqual([false,false,true,true,true,true,false,false]);
    expect(roomLights('auto',NaN,true)).toBe(true);
    expect(roomLights('on',36)).toBe(true);
    expect(roomLights('off',-12,true)).toBe(false);
  });

  it('preserves manual light choices and recomputes automatic ones after reopening',()=>{
    for(const [key,expected,mode] of [['hour=0',true,'auto'],['hour=12',false,'auto'],
      ['hour=0&lights=0',false,'off'],['hour=12&lights=1',true,'on']] as const) {
      const initial=resolveInitialState(catalog,'?'+key);
      const link=new URL(serializeShareUrl(initial,'https://web.enterlocus.com/?scene=unrelated'));
      expect(link.searchParams.has('scene')).toBe(false);
      expect(link.searchParams.has('lights')).toBe(mode!=='auto');
      expect(arrivalState(catalog,link.search)).toMatchObject({lightMode:mode,lightsOn:expected});
    }
  });
});

describe('Locus coordinate and lighting math', () => {
  it('computes exact metric seat placement from bounds + anchorXZ with negated model yaw', () => {
    const pose = computeSeatPose(mockRoom, mockRoom.seats[0]);
    expect(pose.x).toBeCloseTo(-3.0, 5);
    expect(pose.z).toBeCloseTo(1.0, 5);
    expect(pose.floorY).toBeCloseTo(0.22, 5);
    expect(pose.eyeY).toBeCloseTo(1.38, 5);
    expect(pose.yawRadians).toBeCloseTo(-Math.PI, 5);

    // Non-0/180 seat yaw: model rotation +90° (e.g. Shiokaze cab) -> viewer yaw -90° facing +X;
    // model rotation -90° (e.g. Olive & Oak Café) -> viewer yaw +90° facing -X.
    const pos90Seat = { ...mockRoom.seats[0], yawRadians: Math.PI / 2 };
    const pos90Pose = computeSeatPose(mockRoom, pos90Seat);
    expect(pos90Pose.yawRadians).toBeCloseTo(-Math.PI / 2, 5);
    const fwdPos90 = forwardVectorFromYaw(pos90Pose.yawRadians);
    expect(fwdPos90[0]).toBeCloseTo(1, 5);
    expect(fwdPos90[1]).toBeCloseTo(0, 5);
    expect(fwdPos90[2]).toBeCloseTo(0, 5);

    const neg90Seat = { ...mockRoom.seats[0], yawRadians: -Math.PI / 2 };
    const neg90Pose = computeSeatPose(mockRoom, neg90Seat);
    expect(neg90Pose.yawRadians).toBeCloseTo(Math.PI / 2, 5);
    const fwdNeg90 = forwardVectorFromYaw(neg90Pose.yawRadians);
    expect(fwdNeg90[0]).toBeCloseTo(-1, 5);
    expect(fwdNeg90[1]).toBeCloseTo(0, 5);
    expect(fwdNeg90[2]).toBeCloseTo(0, 5);
  });

  it('keeps seat camera, view root, initialYaw, water envYaw, sun, audio, and PMREM aligned at ±π/2', () => {
    expect(computeRoomViewForwardYaw(mockRoom)).toBeCloseTo(Math.PI, 5);
    expect(computeViewGroundY(mockRoom)).toBeCloseTo(0.22, 5);
    const rootYaw = computeViewRootYawRadians(mockRoom, mockView);
    expect(rootYaw).toBeCloseTo(-Math.PI - (15 * Math.PI) / 180, 5);

    // Room with explicit +π/2 viewForwardYawRadians and matching +π/2 seat yaw, View initialYawDegrees=0
    const zeroInitView = { ...mockView, panorama: { ...mockView.panorama, initialYawDegrees: 0 } };
    const eastRoom: RoomManifest = {
      ...mockRoom,
      viewForwardYawRadians: Math.PI / 2,
      seats: [{ ...mockRoom.seats[0], yawRadians: Math.PI / 2 }],
    };
    const seatPose = computeSeatPose(eastRoom, eastRoom.seats[0]);
    const viewYaw = computeViewRootYawRadians(eastRoom, zeroInitView);
    expect(seatPose.yawRadians).toBeCloseTo(-Math.PI / 2, 5);
    expect(viewYaw).toBeCloseTo(-Math.PI / 2, 5);

    // Camera forward, View sky/midground forward, sun at az=0, and audio at az=0 all point to world +X!
    const camFwd = forwardVectorFromYaw(seatPose.yawRadians);
    const viewFwd = rotateYawY(azElToDirection(0, 0), viewYaw);
    expect(camFwd[0]).toBeCloseTo(1, 5);
    expect(camFwd[2]).toBeCloseTo(0, 5);
    expect(viewFwd[0]).toBeCloseTo(camFwd[0], 5);
    expect(viewFwd[2]).toBeCloseTo(camFwd[2], 5);

    // Water shader inverse transform R_y(-viewYaw) maps world +X back to View-local forward (0, 0, -1)
    const waterLocalDir = rotateYawY(camFwd, -viewYaw);
    expect(waterLocalDir[0]).toBeCloseTo(0, 5);
    expect(waterLocalDir[2]).toBeCloseTo(-1, 5);

    // Positive initialYawDegrees (+90°) rotates View -90° around +Y so panorama east aligns with Room forward
    const shiftedView = { ...mockView, panorama: { ...mockView.panorama, initialYawDegrees: 90 } };
    const shiftedYaw = computeViewRootYawRadians(eastRoom, shiftedView);
    expect(shiftedYaw).toBeCloseTo(-Math.PI, 5);
    // World forward (+X) mapped into shifted sky local space hits azimuth -90° (-X in View local)
    const localInShifted = rotateYawY(camFwd, -shiftedYaw);
    expect(localInShifted[0]).toBeCloseTo(-1, 5);
    expect(localInShifted[2]).toBeCloseTo(0, 5);

    // PMREM IBL rotation adds +π/2 to bridge Three.js u=0.5 (+X) to Locus u=0.5 (-Z)
    expect(computeViewEnvironmentRotationY(viewYaw)).toBeCloseTo(0, 5);
  });

  it('converts azimuth/elevation to Locus right-handed -Z forward, +X east, +Y up', () => {
    const fwd = azElToDirection(0, 0);
    expect(fwd[0]).toBeCloseTo(0, 5);
    expect(fwd[1]).toBeCloseTo(0, 5);
    expect(fwd[2]).toBeCloseTo(-1, 5);

    const east = azElToDirection(90, 0);
    expect(east[0]).toBeCloseTo(1, 5);
    expect(east[2]).toBeCloseTo(0, 5);

    const zenith = azElToDirection(0, 90);
    expect(zenith[1]).toBeCloseTo(1, 5);
  });

  it('evaluates 24-hour sunPath day/night transitions deterministically', () => {
    const noon = evaluateSunPath(mockView.environment.sunPath!, 12);
    const midnight = evaluateSunPath(mockView.environment.sunPath!, 0);
    expect(noon.elevationDegrees).toBeCloseTo(45, 2);
    expect(noon.nightBlend).toBe(0);
    expect(noon.suggestRoomLightsOn).toBe(false);

    expect(midnight.elevationDegrees).toBeLessThan(-15);
    expect(midnight.nightBlend).toBe(1);
    expect(midnight.suggestRoomLightsOn).toBe(true);
  });

  it('maps Planckian color temperatures from warm 2700K to cool 6500K', () => {
    const warm = kelvinToLinearRGB(2700);
    const cool = kelvinToLinearRGB(6500);
    expect(warm[0]).toBeGreaterThan(warm[2]);
    expect(cool[2]).toBeGreaterThan(warm[2]);
  });
});

describe('Share URL serialization and validation', () => {
  it('frames a seated start without tilting a free view or a shared level shot', () => {
    const seats = [{ ...mockRoom.seats[0], initialPitchDegrees: -12 }, mockRoom.seats[1]];
    const catalog = { ...mockCatalog, rooms: [{ ...mockRoom, seats }] };
    const start = resolveInitialState(catalog, '');
    expect(start.pitchDeg).toBe(-12);
    expect(resolveInitialState(catalog, '?seat=terrace').pitchDeg).toBe(0);
    expect(resolveInitialState(catalog, '?vista=1').pitchDeg).toBe(0);
    expect(resolveInitialState(catalog, '?room=space.horizon-atelier&pos=0,1,0').pitchDeg).toBe(0);
    const url = serializeShareUrl({ ...start, pitchDeg: 0 }, 'https://example.com/');
    expect(resolveInitialState(catalog, new URL(url).search).pitchDeg).toBe(0);
  });

  it('shares a close sky crop and constrains it to the flat camera range', () => {
    const initial = resolveInitialState(mockCatalog, '');
    const link = serializeShareUrl({ ...initial, fov: 19.2 }, 'https://example.com/');
    expect(resolveInitialState(mockCatalog, new URL(link).search).fov).toBeCloseTo(19.2);
    expect(parseShareParams('?fov=1', mockCatalog)?.fov).toBe(18);
    expect(parseShareParams('?fov=120', mockCatalog)?.fov).toBe(84);
    expect(parseShareParams('?fov=no', mockCatalog)?.fov).toBeUndefined();
  });

  it('round-trips full viewer state cleanly and ignores unknown IDs', () => {
    const initial = resolveInitialState(mockCatalog, '');
    const edited = {
      ...initial,
      seatId: 'terrace',
      yawDeg: -22.5,
      pitchDeg: 6.0,
      lightMode: 'on' as const,
      lightsOn: true,
      roomEV: 1.25,
      sunHour: 19.5,
      soundEnabled: false,
    };
    const url = serializeShareUrl(edited, 'https://example.com/');
    const parsed = parseShareParams(new URL(url).search, mockCatalog);
    expect(parsed).toMatchObject({
      roomId: 'space.horizon-atelier',
      viewId: 'destination.alpine-ridge',
      seatId: 'terrace',
      yawDeg: -22.5,
      pitchDeg: 6,
      lightsOn: true,
      roomEV: 1.25,
      sunHour: 19.5,
      soundEnabled: false,
    });

    const bad = resolveInitialState(mockCatalog, '?room=space.supporter-secret&view=bad&ev=999&pitch=-999');
    expect(bad.roomId).toBe('space.horizon-atelier');
    expect(bad.viewId).toBe('destination.alpine-ridge');
    expect(bad.roomEV).toBe(4);
    expect(bad.pitchDeg).toBe(-80);
  });
});
