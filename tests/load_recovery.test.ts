import { terrainRange } from '../src/engine/TerrainRange';
import { RoomPoseRig } from '../src/engine/RoomPoseRig';
import { uploadStageTextures } from '../src/engine/StageTextures';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import {
  defaultStateForPair,
  loadPersistedState,
  resolveInitialState,
  savePersistedState,
} from '../src/core/state';
import { sharedGltfLoader, sharedTextureLoader } from '../src/core/assets';
import { RoomField } from '../src/engine/RoomField';
import { RoomRenderer, type StagedRoom } from '../src/engine/RoomRenderer';
import { SkyViewRenderer, type StagedView } from '../src/engine/SkyViewRenderer';
import type { CatalogData, RoomManifest, ViewManifest } from '../src/types/catalog';

const STORAGE_KEY = 'locus-web.session.v1';

function makeRoom(id: string, title: string, sceneUrl: string): RoomManifest {
  return {
    id,
    internalId: id,
    title,
    caption: '',
    license: 'CC-BY-4.0',
    downloadVersion: '1.0.0',
    sceneUrl,
    bounds: { min: [-5, 0, -5], max: [5, 3.5, 5] },
    stats: { meshCount: 4, triangleCount: 15000, materialCount: 2, animationCount: 0, glbByteCount: 100000 },
    anchors: {},
    animationNames: [],
    viewForwardYawRadians: null,
    viewGroundFloorOffsetMeters: null,
    viewGroundKeepOut: true,
    seats: [
      { id: `${id}-seat-1`, title: 'Main Seat', anchorXZ: [0.5, 0.5], sourceFloorOffset: 0.2, eyeHeight: 1.2, yawRadians: Math.PI },
      { id: `${id}-seat-2`, title: 'Side Seat', anchorXZ: [0.7, 0.3], sourceFloorOffset: 0.2, eyeHeight: 1.15, yawRadians: 0 },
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

function makeView(id: string, title: string, panoUrl: string, condition = 'day'): ViewManifest {
  return {
    id,
    internalId: id,
    title,
    caption: '',
    license: 'LicenseRef-EnterLocus-Example',
    downloadVersion: '1.0.0',
    panorama: { url: panoUrl, width: 4096, height: 2048, initialYawDegrees: 0 },
    skyRadiusMeters: 500,
    environment: { condition },
    fireflies: [],
    ambientAnimations: [],
    features: [],
    support: { supported: [], degraded: [] },
    credit: 'Locus',
  };
}

const roomA = makeRoom('space.horizon-atelier', 'Horizon Atelier', 'assets/room-horizon-atelier-scene.glb');
const roomB = makeRoom('space.atrium-loft', 'Atrium Loft', 'assets/room-atrium-loft-scene.glb');
const viewA = makeView('destination.alpine-ridge', 'Alpine Ridge', 'assets/view-alpine-ridge-pano-4k.webp', 'day');
const viewB = makeView(
  'destination.aurora-black-ice-shore',
  'Black Ice Shore Under the Aurora',
  'assets/view-aurora-black-ice-shore-pano-4k.webp',
  'night',
);

const testCatalog: CatalogData = {
  schemaVersion: 1,
  profile: 'all',
  defaultRoomId: roomA.id,
  defaultViewId: viewA.id,
  rooms: [roomA, roomB],
  views: [viewA, viewB],
};

function installMockWindowStorage(initial?: Record<string, string>) {
  const store = new Map<string, string>(Object.entries(initial ?? {}));
  const localStorage = {
    getItem: vi.fn((key: string) => store.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => {
      store.set(key, value);
    }),
    removeItem: vi.fn((key: string) => {
      store.delete(key);
    }),
    clear: vi.fn(() => {
      store.clear();
    }),
  };
  const prevWindow = (globalThis as Record<string, unknown>).window;
  (globalThis as Record<string, unknown>).window = { localStorage };
  return {
    store,
    localStorage,
    restore: () => {
      if (prevWindow === undefined) {
        delete (globalThis as Record<string, unknown>).window;
      } else {
        (globalThis as Record<string, unknown>).window = prevWindow;
      }
    },
  };
}

function makeStagedRoom(room: RoomManifest): { stage: StagedRoom; disposeSpy: ReturnType<typeof vi.fn> } {
  const group = new THREE.Group();
  group.name = `RoomStage_${room.id}`;
  const sceneRoot = new THREE.Group();
  const geo = new THREE.BoxGeometry(1, 1, 1);
  const mat = new THREE.MeshStandardMaterial();
  sceneRoot.add(new THREE.Mesh(geo, mat));
  group.add(sceneRoot);

  const disposeSpy = vi.fn(() => {
    group.removeFromParent();
    geo.dispose();
    mat.dispose();
  });

  const stage: StagedRoom = {
    room,
    group,
    sceneRoot,
    field: new RoomField(room.bounds, sceneRoot),
    poses: new RoomPoseRig(sceneRoot, room.interactiveStates),
    mixer: null,
    linkedActions: new Map(),
    instruments: [], speedKmh: 0, indicatedKmh: 0,
    luminaires: [],
    emissivesByEntity: new Map(),
    bakedSpec: null,
    contact: null,
    bakedLayers: [],
    bakedSingle: null,
    bakedTexture: null,
    bakedHalfBuffer: null,
    bakedSumBuffer: null,
    bakedWidth: 0,
    bakedHeight: 0,
    bakedScaleUniform: { value: 0 },
    bakedMapUniform: { value: null },
    lastBakedMaskKey: null,
    waterInstances: [],
    fireInstances: new Map(),
    updateFuel: [],
    dispose: disposeSpy,
  };
  return { stage, disposeSpy };
}

function makeStagedView(view: ViewManifest, yaw: number, groundY: number): {
  stage: StagedView;
  disposeSpy: ReturnType<typeof vi.fn>;
} {
  const skyStageGroup = new THREE.Group();
  skyStageGroup.name = `ViewSkyStage_${view.id}`;
  const worldStageGroup = new THREE.Group();
  worldStageGroup.name = `ViewWorldStage_${view.id}`;
  const pano = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1);
  const skyMat = new THREE.ShaderMaterial({
    uniforms: {
      uPanoDay: { value: pano },
      uMotion: { value: 1.0 },
    },
  });

  const disposeSpy = vi.fn(() => {
    skyStageGroup.removeFromParent();
    worldStageGroup.removeFromParent();
    skyMat.dispose();
    pano.dispose();
  });

  const stage: StagedView = {
    compact: false,
    view,
    viewYaw: yaw,
    sunsetAzimuth: 0,
    viewGroundY: groundY,
    skyStageGroup,
    worldStageGroup,
    skyMat,
    textures: [pano],
    activeEnvPano: pano,
    iblTexture: null,
    sunState: null,
    celestialBody: null,
    celestialClouds: null,
    celestialRotSpeed: 0,
    celestialCloudDrift: 1,
    midgroundMixer: null,
    route: null,
    landscape: undefined,
    waterInstances: [],
    firefliesPoints: null,
    pointLightsGroup: null,
    upgrade8kUrl: null,
    dispose: disposeSpy,
  };
  return { stage, disposeSpy };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Upload scheduling at a transition', () => {
  it('applies the View pose before the first frame can trim ground with a swapped footprint', async () => {
    const view = makeStagedView(makeView('a', 'Hill', 'sky.webp'), Math.PI, .22).stage;
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(.5, .5, .5), new THREE.MeshStandardMaterial());
    mesh.position.set(0, 1, 4); // In front only after applying the View's half turn
    view.worldStageGroup.add(mesh);
    view.ranges = terrainRange(view.worldStageGroup, [mesh], []);
    const pose = { x: 0, z: 0, floorY: 0, eyeY: 1.22, yawRadians: 0 };
    await uploadStageTextures({ initTexture: vi.fn() }, view, null, pose, null, 1, false, () => false);
    const sky = new SkyViewRenderer();
    sky.commit(view);
    const attr = mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    attr.array = attr.array.slice();
    const camera = new THREE.PerspectiveCamera(30, 1, .1, 100);
    camera.position.y = pose.eyeY;
    camera.updateMatrixWorld();
    view.ranges(camera, null);
    expect(mesh.visible).toBe(true);
    expect(mesh.matrixWorld.elements[13]).toBeCloseTo(pose.eyeY);
    sky.dispose();
    mesh.geometry.dispose();
    mesh.material.dispose();
  });

  it('prioritizes the new seat, deduplicates maps and skips a hidden Room', async () => {
    const room = makeStagedRoom(makeRoom('a', 'Cab', 'cab.glb')).stage;
    const view = makeStagedView(makeView('b', 'Dunes', 'sand.webp'), 0, 0).stage;
    const maps = [-4, 4].map(z => {
      const map = new THREE.DataTexture(new Uint8Array(512 * 4), 512, 1);
      map.needsUpdate = true;
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshStandardMaterial({map, emissiveMap:map}));
      mesh.position.set(0, 1, z);
      room.sceneRoot.add(mesh);
      return map;
    });
    room.group.updateMatrixWorld(true);
    const restored = defaultStateForPair(room.room, view.view);
    const sink = {initTexture: vi.fn()};
    const show = (yawRadians: number, vista = false) => uploadStageTextures(sink, view, room, {
      x:0, z:0, floorY:0, eyeY:1, yawRadians,
    }, {...restored, vista}, 1.6, false, () => false);
    await show(0);
    await show(Math.PI);
    await show(0, true);
    expect(sink.initTexture.mock.calls).toEqual([[maps[0]], [maps[1]]]);
    room.dispose();
    view.dispose();
  });
});

describe('Session persistence & rollback invariants (src/core/state.ts)', () => {
  it('keeps committed session intact when a failed candidate switch is never persisted', () => {
    const env = installMockWindowStorage();
    try {
      const committed = {
        ...defaultStateForPair(roomA, viewA),
        seatId: roomA.seats[1].id,
        lightsOn: true,
        roomEV: 0.75,
        soundEnabled: false,
        soundVolume: 0.4,
        motionEnabled: false,
      };
      savePersistedState(committed);

      // Simulate an aborted/failed candidate transition that rolls back without calling savePersistedState
      const candidate = defaultStateForPair(roomB, viewB);
      expect(candidate.roomId).toBe(roomB.id);
      expect(candidate.viewId).toBe(viewB.id);

      const reloaded = loadPersistedState(testCatalog);
      expect(reloaded).toMatchObject({
        roomId: roomA.id,
        viewId: viewA.id,
        seatId: roomA.seats[1].id,
        lightsOn: true,
        roomEV: 0.75,
        soundEnabled: false,
        soundVolume: 0.4,
        motionEnabled: false,
      });

      const resolved = resolveInitialState(testCatalog, '');
      expect(resolved.roomId).toBe(roomA.id);
      expect(resolved.viewId).toBe(viewA.id);
      expect(resolved.seatId).toBe(roomA.seats[1].id);
    } finally {
      env.restore();
    }
  });

  it('recovers cleanly from corrupted, unknown, or out-of-range persisted storage entries', () => {
    const brokenJson = installMockWindowStorage({ [STORAGE_KEY]: '{not valid json' });
    try {
      expect(loadPersistedState(testCatalog)).toBeNull();
      const resolved = resolveInitialState(testCatalog, '');
      expect(resolved.roomId).toBe(roomA.id);
      expect(resolved.viewId).toBe(viewA.id);
      expect(resolved.seatId).toBe(roomA.seats[0].id);
    } finally {
      brokenJson.restore();
    }

    const dirtyValues = installMockWindowStorage({
      [STORAGE_KEY]: JSON.stringify({
        roomId: 'space.nonexistent-room',
        viewId: 'destination.nonexistent-view',
        seatId: 'deleted-seat',
        roomEV: 42,
        soundVolume: -3,
        sunHour: 27,
      }),
    });
    try {
      const loaded = loadPersistedState(testCatalog);
      expect(loaded?.roomId).toBeUndefined();
      expect(loaded?.viewId).toBeUndefined();
      expect(loaded?.roomEV).toBe(4);
      expect(loaded?.soundVolume).toBe(0);
      expect(loaded?.sunHour).toBe(3);

      const resolved = resolveInitialState(testCatalog, '');
      expect(resolved.roomId).toBe(roomA.id);
      expect(resolved.viewId).toBe(viewA.id);
      expect(resolved.seatId).toBe(roomA.seats[0].id);
      expect(resolved.roomEV).toBe(4);
      expect(resolved.soundVolume).toBe(0);
    } finally {
      dirtyValues.restore();
    }
  });

  it('swallows storage access exceptions safely without crashing state commits', () => {
    const env = installMockWindowStorage();
    env.localStorage.setItem.mockImplementation(() => {
      throw new Error('QuotaExceededError');
    });
    env.localStorage.getItem.mockImplementation(() => {
      throw new Error('SecurityError');
    });
    try {
      expect(() => savePersistedState(defaultStateForPair(roomA, viewA))).not.toThrow();
      expect(loadPersistedState(testCatalog)).toBeNull();
      const resolved = resolveInitialState(testCatalog, '');
      expect(resolved.roomId).toBe(roomA.id);
      expect(resolved.viewId).toBe(viewA.id);
    } finally {
      env.restore();
    }
  });

  it('prioritizes explicit share URL params over persisted localStorage without overwriting storage', () => {
    const env = installMockWindowStorage();
    try {
      savePersistedState(defaultStateForPair(roomA, viewA));
      const resolved = resolveInitialState(testCatalog, `?room=${roomB.id}&view=${viewB.id}&lights=0`);
      expect(resolved.roomId).toBe(roomB.id);
      expect(resolved.viewId).toBe(viewB.id);
      expect(resolved.lightsOn).toBe(false);

      // Persisted localStorage stays untouched until an explicit commit persists the new state
      const stillStored = loadPersistedState(testCatalog);
      expect(stillStored?.roomId).toBe(roomA.id);
      expect(stillStored?.viewId).toBe(viewA.id);
    } finally {
      env.restore();
    }
  });
});

describe('RoomRenderer atomic stage-then-commit and failure rollback', () => {
  it('preserves the active Room completely untouched when preparing a replacement GLB fails (HTTP 503)', async () => {
    const renderer = new RoomRenderer();
    const { stage: stageA, disposeSpy: disposeA } = makeStagedRoom(roomA);
    renderer.commit(stageA);

    expect(renderer.hasActiveRoom()).toBe(true);
    expect(renderer.root.children).toEqual([stageA.group]);

    vi.spyOn(sharedGltfLoader, 'loadAsync').mockRejectedValueOnce(
      new Error('Failed to load http://127.0.0.1:4188/cdn/assets/room-atrium-loft-scene.glb (503)'),
    );

    await expect(
      renderer.prepare(roomB, {
        envPano: null,
        envYaw: 0,
        sunDir: [0, 1, 0],
        sunColor: [1, 1, 1],
        skyTint: [1, 1, 1],
        maxAnisotropy: 4,
      }),
    ).rejects.toThrow(/503/);

    expect(renderer.hasActiveRoom()).toBe(true);
    expect(renderer.root.children).toEqual([stageA.group]);
    expect(disposeA).not.toHaveBeenCalled();

    renderer.dispose();
    expect(disposeA).toHaveBeenCalledTimes(1);
    expect(renderer.hasActiveRoom()).toBe(false);
    expect(renderer.root.children).toHaveLength(0);
  });

  it('disposes a superseded Room GLB on cancellation without disturbing the committed Room', async () => {
    const renderer = new RoomRenderer();
    const { stage: stageA, disposeSpy: disposeA } = makeStagedRoom(roomA);
    renderer.commit(stageA);

    const lateScene = new THREE.Group();
    const lateGeo = new THREE.BoxGeometry(2, 2, 2);
    const lateMat = new THREE.MeshStandardMaterial();
    const geoDisposeSpy = vi.spyOn(lateGeo, 'dispose');
    const matDisposeSpy = vi.spyOn(lateMat, 'dispose');
    lateScene.add(new THREE.Mesh(lateGeo, lateMat));

    let cancelled = false;
    vi.spyOn(sharedGltfLoader, 'loadAsync').mockImplementationOnce(async () => {
      cancelled = true;
      return { scene: lateScene, animations: [] } as unknown as GLTF;
    });

    await expect(
      renderer.prepare(roomB, {
        envPano: null,
        envYaw: 0,
        sunDir: [0, 1, 0],
        sunColor: [1, 1, 1],
        skyTint: [1, 1, 1],
        maxAnisotropy: 4,
        isCancelled: () => cancelled,
      }),
    ).rejects.toThrow('Cancelled');

    expect(geoDisposeSpy).toHaveBeenCalledTimes(1);
    expect(matDisposeSpy).toHaveBeenCalledTimes(1);
    expect(disposeA).not.toHaveBeenCalled();
    expect(renderer.root.children).toEqual([stageA.group]);

    renderer.dispose();
  });

  it('swaps rooms atomically on commit and disposes the previous stage exactly once', () => {
    const renderer = new RoomRenderer();
    const { stage: stageA, disposeSpy: disposeA } = makeStagedRoom(roomA);
    const { stage: stageB, disposeSpy: disposeB } = makeStagedRoom(roomB);

    renderer.commit(stageA);
    expect(renderer.root.children).toEqual([stageA.group]);

    renderer.commit(stageB);
    expect(renderer.root.children).toEqual([stageB.group]);
    expect(disposeA).toHaveBeenCalledTimes(1);
    expect(disposeB).not.toHaveBeenCalled();

    // Idempotent re-commit of the same stage must not self-dispose
    renderer.commit(stageB);
    expect(disposeB).not.toHaveBeenCalled();

    renderer.dispose();
    expect(disposeB).toHaveBeenCalledTimes(1);
  });
});

describe('SkyViewRenderer atomic stage-then-commit and failure rollback', () => {
  it('keeps the active View intact when loading a replacement panorama fails', async () => {
    const renderer = new SkyViewRenderer();
    const { stage: stageA, disposeSpy: disposeA } = makeStagedView(viewA, Math.PI, 0.2);
    renderer.commit(stageA);

    vi.spyOn(sharedTextureLoader, 'load').mockImplementationOnce((_url, _onLoad, _onProgress, onError) => {
      onError?.(new Error('HTTP 503 Service Unavailable'));
      return new THREE.Texture();
    });

    await expect(
      renderer.prepare(viewB, roomA, {
        maxTextureSize: 4096,
        maxAnisotropy: 4,
        isMobileOrXR: false,
        sunHour: null,
      }),
    ).rejects.toThrow(/503/);

    expect(renderer.getEnvPanorama()).toBe(stageA.activeEnvPano);
    expect(renderer.getViewYaw()).toBeCloseTo(Math.PI, 5);
    expect(renderer.skyGroup.children).toEqual([stageA.skyStageGroup]);
    expect(renderer.worldGroup.children).toEqual([stageA.worldStageGroup]);
    expect(disposeA).not.toHaveBeenCalled();

    renderer.dispose();
    expect(disposeA).toHaveBeenCalledTimes(1);
  });

  it('disposes a cancelled View panorama immediately and leaves the active View untouched', async () => {
    const renderer = new SkyViewRenderer();
    const { stage: stageA, disposeSpy: disposeA } = makeStagedView(viewA, 0.5, 0.25);
    renderer.commit(stageA);

    const latePano = new THREE.DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
    const panoDisposeSpy = vi.spyOn(latePano, 'dispose');
    let cancelled = false;

    vi.spyOn(sharedTextureLoader, 'load').mockImplementationOnce((_url, onLoad) => {
      cancelled = true;
      onLoad?.(latePano);
      return latePano;
    });

    await expect(
      renderer.prepare(viewB, roomA, {
        maxTextureSize: 4096,
        maxAnisotropy: 4,
        isMobileOrXR: false,
        sunHour: null,
        isCancelled: () => cancelled,
      }),
    ).rejects.toThrow('Cancelled');

    expect(panoDisposeSpy).toHaveBeenCalledTimes(1);
    expect(disposeA).not.toHaveBeenCalled();
    expect(renderer.getEnvPanorama()).toBe(stageA.activeEnvPano);

    renderer.dispose();
  });

  it('commits a replacement View atomically and disposes the prior View stage once', () => {
    const renderer = new SkyViewRenderer();
    const { stage: stageA, disposeSpy: disposeA } = makeStagedView(viewA, 0.4, 0.1);
    const { stage: stageB, disposeSpy: disposeB } = makeStagedView(viewB, -1.2, 0.35);

    renderer.commit(stageA);
    expect(renderer.getEnvPanorama()).toBe(stageA.activeEnvPano);
    expect(renderer.skyGroup.rotation.y).toBeCloseTo(0.4, 5);
    expect(renderer.worldGroup.position.y).toBeCloseTo(0.1, 5);

    renderer.commit(stageB);
    expect(renderer.getEnvPanorama()).toBe(stageB.activeEnvPano);
    expect(renderer.skyGroup.rotation.y).toBeCloseTo(-1.2, 5);
    expect(renderer.worldGroup.position.y).toBeCloseTo(0.35, 5);
    expect(renderer.skyGroup.children).toEqual([stageB.skyStageGroup]);
    expect(renderer.worldGroup.children).toEqual([stageB.worldStageGroup]);
    expect(disposeA).toHaveBeenCalledTimes(1);
    expect(disposeB).not.toHaveBeenCalled();

    renderer.dispose();
    expect(disposeB).toHaveBeenCalledTimes(1);
  });
});
