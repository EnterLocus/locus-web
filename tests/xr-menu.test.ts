import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { SpatialMenu, resetQuestGuideMemory } from '../src/xr/SpatialMenu';
import { InputLayout } from '../src/xr/InputLayout';
import {
  CANVAS_H,
  CANVAS_W,
  LAYOUT,
  LOGICAL_H,
  LOGICAL_W,
  PANEL_HEIGHT,
  PANEL_WIDTH,
} from '../src/xr/SpatialTheme';
import type { CatalogData, RoomManifest, ViewManifest } from '../src/types/catalog';
import type { LocusEngine } from '../src/engine/LocusEngine';
import type { ViewerSessionState } from '../src/core/state';

interface RecordedText {
  text: string;
  x: number;
  y: number;
}

interface RecordedContext {
  texts: RecordedText[];
  clear: () => void;
}

function installMockCanvas(): { getCanvas: () => HTMLCanvasElement; recorded: RecordedContext } {
  const texts: RecordedText[] = [];
  let createdCanvas: HTMLCanvasElement | null = null;

  const mockCtx = {
    font: '',
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    shadowColor: 'transparent',
    shadowBlur: 0,
    shadowOffsetX: 0,
    shadowOffsetY: 0,
    setTransform: vi.fn(),
    scale: vi.fn(),
    translate: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    clearRect: vi.fn(() => {
      texts.length = 0;
    }),
    beginPath: vi.fn(),
    roundRect: vi.fn(),
    rect: vi.fn(),
    arc: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    clip: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
    fillRect: vi.fn(),
    drawImage: vi.fn(),
    createLinearGradient: vi.fn(() => ({ addColorStop: vi.fn() })),
    measureText: vi.fn((str: string) => ({ width: str.length * 8 })),
    fillText: vi.fn((str: string, x: number, y: number) => {
      texts.push({ text: String(str), x, y });
    }),
  };

  vi.stubGlobal('document', {
    documentElement: { lang: 'en' },
    createElement: (tag: string) => {
      if (tag === 'canvas') {
        const el = {
          width: 0,
          height: 0,
          getContext: () => mockCtx,
        } as unknown as HTMLCanvasElement;
        createdCanvas = el;
        return el;
      }
      return {};
    },
  });

  vi.stubGlobal(
    'Image',
    class {
      complete = false;
      naturalWidth = 0;
      naturalHeight = 0;
      onload: (() => void) | null = null;
      src = '';
    },
  );

  return {
    getCanvas: () => createdCanvas!,
    recorded: {
      texts,
      clear: () => {
        texts.length = 0;
      },
    },
  };
}

function makeCatalog(roomCount = 12, viewCount = 12): CatalogData {
  const rooms: RoomManifest[] = Array.from({ length: roomCount }, (_, i) => ({
    id: `room-${i + 1}`,
    title: `Room ${i + 1}`,
    thumbnailUrl: `./places/room-${i + 1}.webp`,
    modelUrl: `./rooms/room-${i + 1}.glb`,
    seats: [
      { id: 'seat-1', title: 'Window Bench', position: [0, 0, 0], yawDeg: 0 },
      { id: 'seat-2', title: 'Chart Desk', position: [1, 0, 0], yawDeg: 45 },
      { id: 'seat-3', title: 'Entry Hall Bench', position: [2, 0, 0], yawDeg: 90 },
    ],
    interactiveStates: [],
    lighting: {
      luminaireGroups: [
        { id: 'lamp-1', displayName: 'Window reading lamp' },
        { id: 'lamp-2', displayName: 'Chart Desk Lamp' },
      ],
    },
  })) as unknown as RoomManifest[];

  const views: ViewManifest[] = Array.from({ length: viewCount }, (_, i) => ({
    id: `view-${i + 1}`,
    title: `View ${i + 1}`,
    thumbnailUrl: `./places/view-${i + 1}.webp`,
    skyboxUrl: `./views/view-${i + 1}.webp`,
    environment: {
      sunPath: { enabled: true },
    },
  })) as unknown as ViewManifest[];

  return {
    version: 2,
    defaultRoomId: rooms[0].id,
    defaultViewId: views[0].id,
    rooms,
    views,
  } as unknown as CatalogData;
}

function makeEngine(catalog: CatalogData, withJourney = false) {
  let vrPreset: 'smooth' | 'balanced' | 'detail' = 'balanced';
  const state: ViewerSessionState = {
    roomId: catalog.rooms[0].id,
    viewId: catalog.views[0].id,
    seatId: catalog.rooms[0].seats[0].id,
    vista: false,
    lightsOn: true,
    lightMode: 'auto',
    roomEV: 0,
    sunHour: 12,
    disabledLuminaires: [],
    interactiveStates: {},
    soundEnabled: false,
    soundVolume: 0.75,
    musicVolume: 0.55,
    motionEnabled: true,
    flying: false,
    position: null,
    air: {
      weather: 'clear',
      amount: 0.5,
      sky: 'original',
      illumination: 0.84,
      progress: 0,
      playing: false,
      cycle: 0,
      surf: false,
      swell: 1,
      arc: 'authored',
    },
    journey: withJourney ? { time: 45, speed: 1, paused: false } : undefined,
  } as unknown as ViewerSessionState;

  const glideSettings = {
    motion: 'smooth' as 'smooth' | 'steps',
    course: 'stepped' as 'stepped' | 'locked',
    speed: 'medium' as 'slow' | 'medium' | 'fast',
    vignette: true,
    autoSteps: true,
  };

  const engine = {
    getState: vi.fn(() => state),
    getCurrentRoom: vi.fn(() => catalog.rooms.find((r) => r.id === state.roomId) ?? catalog.rooms[0]),
    getCurrentView: vi.fn(() => catalog.views.find((v) => v.id === state.viewId) ?? catalog.views[0]),
    getJourneyBounds: vi.fn(() =>
      withJourney ? { duration: 600, meters: 10000, speedRange: [0.5, 2] as [number, number] } : null,
    ),
    blockedOpening: false,
    music: { stored: new Set<string>(['room-1']) },
    glide: {
      settings: glideSettings,
      configure: vi.fn((patch: Partial<typeof glideSettings>) => Object.assign(glideSettings, patch)),
    },
    selectScene: vi.fn(async () => {}),
    selectRoom: vi.fn(async (id: string) => {
      state.roomId = id;
    }),
    selectView: vi.fn(async (id: string) => {
      state.viewId = id;
    }),
    selectSeat: vi.fn((id: string) => {
      state.seatId = id;
    }),
    resetPosition: vi.fn(),
    setVista: vi.fn((v: boolean) => {
      state.vista = v;
    }),
    setLightsOn: vi.fn((on: boolean) => {
      state.lightsOn = on;
    }),
    setLightMode: vi.fn((mode: 'auto' | 'on' | 'off') => {
      state.lightMode = mode;
    }),
    setRoomEV: vi.fn((ev: number) => {
      state.roomEV = ev;
    }),
    toggleLuminaire: vi.fn(),
    setInteractiveState: vi.fn(),
    setSoundEnabled: vi.fn((on: boolean) => {
      state.soundEnabled = on;
    }),
    setSoundVolume: vi.fn((v: number) => {
      state.soundVolume = v;
    }),
    setMusicVolume: vi.fn((v: number) => {
      state.musicVolume = v;
    }),
    setMotionEnabled: vi.fn((on: boolean) => {
      state.motionEnabled = on;
    }),
    setAtmosphere: vi.fn(),
    focusSky: vi.fn(),
    setSunHour: vi.fn(),
    showLowSun: vi.fn(),
    setJourney: vi.fn(),
    setDisc: vi.fn(),
    startLanding: vi.fn(() => true),
    confirmLanding: vi.fn(),
    stepFlight: vi.fn(),
    exitVR: vi.fn(async () => {}),
    getVrPreset: vi.fn(() => vrPreset),
    setVrPreset: vi.fn((p: 'smooth' | 'balanced' | 'detail') => {
      vrPreset = p;
    }),
  };

  return { engine: engine as unknown as LocusEngine, mock: engine, state };
}

/** Builds a visible 3D controller ray aimed directly at logical canvas coordinate `(cx, cy)`. */
function rayAtCanvasPoint(menu: SpatialMenu, cx: number, cy: number): THREE.Object3D {
  menu.panel.updateMatrixWorld(true);
  const localX = (cx / LOGICAL_W - 0.5) * PANEL_WIDTH;
  const localY = (0.5 - cy / LOGICAL_H) * PANEL_HEIGHT;
  const targetWorld = new THREE.Vector3(localX, localY, 0).applyMatrix4(menu.panel.matrixWorld);
  const originWorld = new THREE.Vector3(localX, localY, 0.8).applyMatrix4(menu.panel.matrixWorld);
  const ray = new THREE.Object3D();
  ray.visible = true;
  ray.position.copy(originWorld);
  ray.lookAt(targetWorld);
  // Three's Object3D.lookAt points +Z toward target for non-cameras; flip so -Z points at target.
  ray.rotateY(Math.PI);
  ray.updateMatrixWorld(true);
  return ray;
}

/** Inspect registered action button rects (white-box helper for precise click targeting). */
function getActions(menu: SpatialMenu): Array<{ x: number; y: number; w: number; h: number; label?: string }> {
  return (menu as unknown as { actions: Array<{ x: number; y: number; w: number; h: number; label?: string }> })
    .actions;
}

function findAction(menu: SpatialMenu, label: string) {
  return getActions(menu).find((a) => a.label === label);
}

function clickLabel(menu: SpatialMenu, label: string): void {
  const act = findAction(menu, label);
  if (!act) {
    throw new Error(
      `Action "${label}" not found. Available: ${getActions(menu)
        .map((a) => a.label)
        .join(', ')}`,
    );
  }
  const ray = rayAtCanvasPoint(menu, act.x + act.w / 2, act.y + act.h / 2);
  menu.select(ray, false);
  menu.update(0.016);
}

describe('SpatialMenu modern glass VR UI', () => {
  let canvasHarness: ReturnType<typeof installMockCanvas>;
  let camera: THREE.PerspectiveCamera;
  let inputs: InputLayout;
  let catalog: CatalogData;

  beforeEach(() => {
    resetQuestGuideMemory();
    canvasHarness = installMockCanvas();
    camera = new THREE.PerspectiveCamera(60, 1, 0.1, 100);
    camera.position.set(0, 1.6, 0);
    camera.updateMatrixWorld(true);
    inputs = new InputLayout();
    catalog = makeCatalog(12, 12);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('allocates a 2× high-DPI backing canvas (2160 × 1480)', () => {
    const { engine } = makeEngine(catalog);
    const menu = new SpatialMenu(engine, catalog, camera, [], inputs);
    expect(canvasHarness.getCanvas().width).toBe(CANVAS_W);
    expect(canvasHarness.getCanvas().height).toBe(CANVAS_H);
    expect(CANVAS_W).toBe(2160);
    expect(CANVAS_H).toBe(1480);
    menu.dispose();
  });

  it('renders all Web-aligned Dock buttons including Sound and Exit VR and executes them directly', () => {
    const { engine, mock } = makeEngine(catalog, true);
    const menu = new SpatialMenu(engine, catalog, camera, [], inputs);
    menu.begin();
    menu.update(0.016);

    expect(menu.pointable).toBe(true);
    expect(menu.open).toBe(false);

    const labels = getActions(menu).map((a) => a.label);
    expect(labels).toEqual(
      expect.arrayContaining(['Places', 'Seat', 'Light', 'Ride', 'Sky', 'Sound', 'Settings', 'Exit VR', 'Close']),
    );

    clickLabel(menu, 'Sound');
    expect(mock.setSoundEnabled).toHaveBeenCalledWith(true);

    clickLabel(menu, 'Exit VR');
    expect(mock.exitVR).toHaveBeenCalledTimes(1);

    menu.dispose();
  });

  it('triggers a 3-second non-blocking dismissHint countdown on hide() and skips it on hide(true)', () => {
    const { engine } = makeEngine(catalog);
    inputs.transient = true; // AVP gaze-pinch mode
    const menu = new SpatialMenu(engine, catalog, camera, [], inputs);
    menu.begin();
    menu.update(0.016);

    // Close via Dock × button -> enters 3s dismissHint
    clickLabel(menu, 'Close');
    expect(menu.inSpace).toBe(true);
    expect(menu.open).toBe(false);
    expect(menu.pointable).toBe(false);
    expect(menu.panel.visible).toBe(true);
    expect(canvasHarness.recorded.texts.some((item) => item.text.includes('Pinch anywhere to reopen'))).toBe(true);

    // Still visible at 2.0s at full opacity
    menu.update(2.0);
    expect(menu.panel.visible).toBe(true);
    expect(menu.panel.material.opacity).toBeCloseTo(1, 3);

    // Fades out smoothly during the final 0.45s (at 2.8s, 0.2s left)
    menu.update(0.8);
    expect(menu.panel.visible).toBe(true);
    expect(menu.panel.material.opacity).toBeGreaterThan(0);
    expect(menu.panel.material.opacity).toBeLessThan(1);

    // Auto-hides cleanly after 3.0s total
    menu.update(0.25);
    expect(menu.panel.visible).toBe(false);
    expect(menu.inSpace).toBe(true);

    // Reopen via toggle(), then verify silent hide(true) skips countdown immediately
    menu.toggle();
    menu.update(0.016);
    expect(menu.open).toBe(true);
    menu.hide(true);
    expect(menu.panel.visible).toBe(false);
    expect(menu.inSpace).toBe(true);
    expect(menu.pointable).toBe(false);

    menu.dispose();
  });

  it('immediately reopens the menu and clears the countdown on toggle() or select() during dismissHint', () => {
    const { engine } = makeEngine(catalog);
    inputs.sticks = 'paired'; // Quest controllers
    const menu = new SpatialMenu(engine, catalog, camera, [], inputs);
    menu.begin();
    menu.update(0.016);

    menu.hide();
    menu.update(0.1);
    expect(menu.panel.visible).toBe(true);
    expect(menu.inSpace).toBe(true);
    expect(canvasHarness.recorded.texts.some((item) => item.text.includes('Press X / Menu to reopen'))).toBe(true);

    // select() during dismissHint immediately opens the menu
    menu.select(null, false);
    menu.update(0.016);
    expect(menu.open).toBe(true);
    expect(menu.pointable).toBe(true);
    expect(menu.panel.material.opacity).toBe(1);

    // Close again and reopen via toggle()
    menu.hide();
    menu.update(0.5);
    expect(menu.inSpace).toBe(true);
    menu.toggle();
    menu.update(0.016);
    expect(menu.open).toBe(true);
    expect(menu.panel.material.opacity).toBe(1);

    menu.dispose();
  });

  it('renders a 3-column Places card grid with smooth scroll(deltaY) clamping and updated hit targets', () => {
    const { engine, mock } = makeEngine(catalog);
    const menu = new SpatialMenu(engine, catalog, camera, [], inputs);
    menu.begin();
    menu.update(0.016);

    // Open Places -> switch to Rooms (12 rooms = 4 rows of 3 cards)
    clickLabel(menu, 'Places');
    expect(menu.open).toBe(true);
    clickLabel(menu, 'Rooms');

    // Verify ZERO Previous/Next paging buttons
    const initialLabels = getActions(menu).map((a) => a.label);
    expect(initialLabels.some((l) => l?.includes('Previous') || l?.includes('Next'))).toBe(false);

    // First 3 cards are on the same Y row (3-column grid)
    const r1 = findAction(menu, 'Room 1')!;
    const r2 = findAction(menu, 'Room 2')!;
    const r3 = findAction(menu, 'Room 3')!;
    const r4 = findAction(menu, 'Room 4')!;
    expect(r1).toBeDefined();
    expect(r2).toBeDefined();
    expect(r3).toBeDefined();
    expect(r4).toBeDefined();
    expect(r1.y).toBe(r2.y);
    expect(r2.y).toBe(r3.y);
    expect(r4.y).toBeGreaterThan(r1.y);
    expect(r1.w).toBe(LAYOUT.placesGrid.cardW);
    expect(r1.h).toBe(LAYOUT.placesGrid.cardH);

    // Room 12 (row 4) is initially scrolled off-screen
    expect(findAction(menu, 'Room 12')).toBeUndefined();

    // Scroll down past the bottom -> clamps smoothly to maxScroll and exposes Room 12
    menu.scroll(2000);
    menu.update(0.016);
    const r12 = findAction(menu, 'Room 12');
    expect(r12).toBeDefined();
    expect(findAction(menu, 'Room 1')).toBeUndefined();

    // Clicking scrolled-into-view Room 12 selects room-12 and silently hides
    clickLabel(menu, 'Room 12');
    expect(mock.selectRoom).toHaveBeenCalledWith('room-12');
    expect(menu.panel.visible).toBe(false);

    // Reopen and verify negative scroll clamps cleanly at 0
    menu.toggle();
    menu.update(0.016);
    menu.scroll(-9999);
    menu.update(0.016);
    expect(findAction(menu, 'Room 1')).toBeDefined();

    menu.dispose();
  });

  it('keeps the Dock visible when switching tabs and handles sheet/gap hit testing cleanly', () => {
    const { engine } = makeEngine(catalog);
    const menu = new SpatialMenu(engine, catalog, camera, [], inputs);
    menu.begin();
    menu.update(0.016);

    // Open Places -> Dock stays visible
    clickLabel(menu, 'Places');
    expect(menu.open).toBe(true);
    expect(findAction(menu, 'Exit VR')).toBeDefined();
    expect(findAction(menu, 'Seat')).toBeDefined();

    // Switch across Seat -> Light -> Sky -> Settings with Dock always anchored
    clickLabel(menu, 'Seat');
    expect(findAction(menu, 'Window Bench')).toBeDefined();
    expect(findAction(menu, 'Back to seat')).toBeDefined();
    expect(findAction(menu, 'Exit VR')).toBeDefined();

    clickLabel(menu, 'Light');
    expect(findAction(menu, 'Auto')).toBeDefined();
    expect(findAction(menu, 'Window reading lamp')).toBeDefined();
    expect(findAction(menu, 'Exit VR')).toBeDefined();

    clickLabel(menu, 'Sky');
    expect(findAction(menu, 'Dawn')).toBeDefined();
    expect(findAction(menu, 'Exit VR')).toBeDefined();

    clickLabel(menu, 'Settings');
    expect(findAction(menu, 'Continuous')).toBeDefined();
    expect(findAction(menu, 'Exit VR')).toBeDefined();

    // Hit in the 24px gap between Sheet (bottom 588) and Dock (top 612) is inert (-2)
    const gapY = LAYOUT.sheet.y + LAYOUT.sheet.h + 12;
    const gapRay = rayAtCanvasPoint(menu, LOGICAL_W / 2, gapY);
    const hitFn = (menu as unknown as { hit: (ray: THREE.Object3D) => number }).hit.bind(menu);
    expect(hitFn(gapRay)).toBe(-2);

    // Hit outside both Sheet and Dock returns -1
    const outsideRay = rayAtCanvasPoint(menu, 10, 10);
    expect(hitFn(outsideRay)).toBe(-1);

    // Clicking the already-active Settings tab collapses back to compact dock (`bar`)
    clickLabel(menu, 'Settings');
    expect(menu.open).toBe(false);
    expect(menu.pointable).toBe(true);
    expect(findAction(menu, 'Places')).toBeDefined();

    // In `bar` mode, hits outside the dock pill return -1
    const aboveDockRay = rayAtCanvasPoint(menu, LOGICAL_W / 2, 300);
    expect(hitFn(aboveDockRay)).toBe(-1);

    menu.dispose();
  });

  it('shows Quest controller entry hint, supports scroll rail buttons, and exposes Settings Audio & VR quality', () => {
    const { engine, mock } = makeEngine(catalog);
    inputs.sticks = 'paired';
    const menu = new SpatialMenu(engine, catalog, camera, [], inputs);
    menu.begin();
    menu.update(0.016);

    // Quest first-time controller onboarding card rendered cleanly above Dock
    expect(canvasHarness.recorded.texts.some((item) => item.text.includes('Controller Controls'))).toBe(true);
    expect(canvasHarness.recorded.texts.some((item) => item.text.includes('Move forward / back / left / right'))).toBe(
      true,
    );
    expect(canvasHarness.recorded.texts.some((item) => item.text.includes('Summon / hide menu'))).toBe(true);
    expect(canvasHarness.recorded.texts.some((item) => item.text.includes('Rise (B) · Lower (A)'))).toBe(true);
    expect(findAction(menu, 'Got it')).toBeDefined();

    // Trying movement or hiding & summoning the menu does NOT acknowledge the guide
    menu.dismissLauncher();
    menu.update(0.016);
    expect(findAction(menu, 'Got it')).toBeDefined();

    menu.hide();
    menu.update(0.1);
    menu.toggle();
    menu.update(0.016);
    expect(findAction(menu, 'Got it')).toBeDefined();

    // Clicking "Got it" explicitly acknowledges the tutorial and persists so it only auto-shows once
    clickLabel(menu, 'Got it');
    expect(findAction(menu, 'Got it')).toBeUndefined();
    const secondMenu = new SpatialMenu(engine, catalog, camera, [], inputs);
    secondMenu.begin();
    secondMenu.update(0.016);
    expect(findAction(secondMenu, 'Got it')).toBeUndefined();

    // Reopening via the `?` (Help) button on the Dock bar works anytime even after ack
    clickLabel(secondMenu, 'Help');
    expect(findAction(secondMenu, 'Got it')).toBeDefined();
    expect(canvasHarness.recorded.texts.some((item) => item.text.includes('Controller Controls'))).toBe(true);
    clickLabel(secondMenu, 'Got it');
    expect(findAction(secondMenu, 'Got it')).toBeUndefined();
    secondMenu.dispose();

    // Dock symmetry: first button left margin equals last button right margin
    const placesBtn = findAction(menu, 'Places')!;
    const closeBtn = findAction(menu, 'Close')!;
    const dockBounds = (menu as unknown as { dockBounds: { x: number; w: number } }).dockBounds;
    expect(placesBtn.x - dockBounds.x).toBe(dockBounds.x + dockBounds.w - (closeBtn.x + closeBtn.w));

    // Scroll rail ▼ button advances the Places card grid for AVP gaze users
    clickLabel(menu, 'Places');
    clickLabel(menu, 'Rooms');
    expect(findAction(menu, 'Scroll down')).toBeDefined();
    expect(findAction(menu, 'Scroll up')).toBeDefined();
    clickLabel(menu, 'Scroll down');
    clickLabel(menu, 'Scroll down');
    expect(findAction(menu, 'Room 12')).toBeDefined();

    // Settings -> Audio exposes VR quality preset switching
    clickLabel(menu, 'Settings');
    clickLabel(menu, 'Audio');
    clickLabel(menu, 'Detail');
    expect(mock.setVrPreset).toHaveBeenCalledWith('detail');

    // Settings -> Controls shows Quest bindings
    clickLabel(menu, 'Controls');
    expect(canvasHarness.recorded.texts.some((item) => item.text.includes('B / A'))).toBe(true);

    menu.dispose();
  });

  it('uses compact bottom-anchored heights, flush right alignment, and non-duplicative Sky/Ride hierarchy', () => {
    const { engine } = makeEngine(catalog, true);
    const menu = new SpatialMenu(engine, catalog, camera, [], inputs);
    menu.begin();
    menu.update(0.016);

    const hitFn = (menu as unknown as { hit: (ray: THREE.Object3D) => number }).hit.bind(menu);

    // Ride opens directly as a dedicated compact sheet (no duplicated Ride tab in Sky)
    clickLabel(menu, 'Ride');
    const rideBounds = (menu as unknown as { sheetBounds: { x: number; y: number; w: number; h: number } })
      .sheetBounds;
    expect(rideBounds.y).toBeGreaterThan(LAYOUT.sheet.y);
    expect(rideBounds.y + rideBounds.h).toBe(LAYOUT.dock.y - LAYOUT.sheetGap);
    expect(findAction(menu, 'Start train') ?? findAction(menu, 'Stop train')).toBeDefined();

    // Sky has clean Sky | Weather tabs with NO duplicate Ride tab and NO duplicate Weather row on Sky tab
    clickLabel(menu, 'Sky');
    const skyBounds = (menu as unknown as { sheetBounds: { x: number; y: number; w: number; h: number } }).sheetBounds;
    expect(skyBounds.y).toBeGreaterThan(LAYOUT.sheet.y);
    expect(skyBounds.y + skyBounds.h).toBe(LAYOUT.dock.y - LAYOUT.sheetGap);
    expect(findAction(menu, 'Clear')).toBeUndefined(); // Weather lives in Weather tab, not duplicated on Sky
    expect(findAction(menu, 'Dawn')).toBeDefined();

    // Space above the compact Sky sheet is open space (-1), never blocking horizon/sky
    const aboveSheetRay = rayAtCanvasPoint(menu, LOGICAL_W / 2, skyBounds.y - 40);
    expect(hitFn(aboveSheetRay)).toBe(-1);

    // Right edge of Settings segmented controls aligns flush with header segmented tabs
    clickLabel(menu, 'Settings');
    const controlsTab = findAction(menu, 'Controls')!;
    const fastBtn = findAction(menu, 'Fast')!;
    expect(Math.abs(controlsTab.x + controlsTab.w - (fastBtn.x + fastBtn.w))).toBeLessThanOrEqual(2);

    menu.dispose();
  });

  it('enables mipmapped trilinear filtering for crisp VR text and never shows an idle head-gaze dot on AVP', () => {
    const { engine } = makeEngine(catalog);
    inputs.transient = true;
    const menu = new SpatialMenu(engine, catalog, camera, [], inputs);
    menu.begin();
    menu.update(0.016);

    const map = (menu as unknown as { map: THREE.CanvasTexture }).map;
    expect(map.generateMipmaps).toBe(true);
    expect(map.minFilter).toBe(THREE.LinearMipmapLinearFilter);

    const gazeCursor = (menu as unknown as { gazeCursor: THREE.Mesh }).gazeCursor;
    expect(gazeCursor.visible).toBe(false);

    // AVP first-time gesture guide explains menu summoning and pinch-glide movement once
    expect(canvasHarness.recorded.texts.some((item) => item.text.includes('Gesture Controls'))).toBe(true);
    expect(canvasHarness.recorded.texts.some((item) => item.text.includes('Summon menu in open space'))).toBe(
      true,
    );
    expect(canvasHarness.recorded.texts.some((item) => item.text.includes('Pinch & push / pull to move'))).toBe(true);
    expect(findAction(menu, 'Got it')).toBeDefined();

    clickLabel(menu, 'Got it');
    expect(findAction(menu, 'Got it')).toBeUndefined();
    const repeat = new SpatialMenu(engine, catalog, camera, [], inputs);
    repeat.begin();
    repeat.update(0.016);
    expect(findAction(repeat, 'Got it')).toBeUndefined();
    repeat.dispose();

    menu.dispose();
  });
});
