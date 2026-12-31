import { afterEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { WebXRManager } from 'three/src/renderers/webxr/WebXRManager.js';
import { InputLayout, isVisionOSBrowser } from '../src/xr/InputLayout';
import { PinchGlide } from '../src/xr/PinchGlide';
import {
  DEFAULT_WEBXR_INPUT_CONFIG,
  WebXRSessionManager,
  type WebXRRendererLike,
} from '../src/xr/WebXRSessionManager';

afterEach(() => vi.unstubAllGlobals());

interface MockButton {
  pressed: boolean;
  touched?: boolean;
  value?: number;
}

interface MockInputSource {
  hand?: object;
  handedness: XRHandedness;
  targetRayMode: XRTargetRayMode;
  profiles?: string[];
  gamepad: {
    axes: number[];
    buttons: MockButton[];
    connected?: boolean;
    mapping?: GamepadMappingType;
  } | null;
}

function makeButton(pressed: boolean): MockButton {
  return { pressed, touched: pressed, value: pressed ? 1 : 0 };
}

function makeButtons(count: number, pressedIndices: Partial<Record<number, boolean>> = {}): MockButton[] {
  return Array.from({ length: count }, (_, idx) => makeButton(Boolean(pressedIndices[idx])));
}

function createMockSession(inputSources: MockInputSource[] = []) {
  const listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
  const session = {
    visibilityState: 'visible' as XRVisibilityState,
    inputSources,
    ended: false,
    addEventListener(type: string, listener: EventListenerOrEventListenerObject) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener(type: string, listener: EventListenerOrEventListenerObject) {
      listeners.get(type)?.delete(listener);
    },
    end: vi.fn(async () => {
      if (session.ended) return;
      session.ended = true;
      for (const listener of [...(listeners.get('end') ?? [])]) {
        if (typeof listener === 'function') listener({ type: 'end' } as Event);
        else listener.handleEvent({ type: 'end' } as Event);
      }
    }),
  };
  return session;
}

function createMockRenderer() {
  let activeSession: XRSession | null = null;
  const controllers = Array.from(
    { length: 5 },
    () => new THREE.Group() as unknown as THREE.XRTargetRaySpace,
  );
  const renderer: WebXRRendererLike = {
    xr: {
      enabled: false,
      isPresenting: false,
      setReferenceSpaceType: vi.fn(),
      setFramebufferScaleFactor: vi.fn(),
      setFoveation: vi.fn(),
      setSession: vi.fn(async (session: XRSession | null) => {
        activeSession = session;
        renderer.xr.isPresenting = session !== null;
      }),
      getSession: vi.fn(() => activeSession),
      getController: vi.fn((index: number) => controllers[index]),
    },
    getPixelRatio: () => 2,
    setPixelRatio: vi.fn(),
    getSize: (target: THREE.Vector2) => target.set(1280, 800),
    setSize: vi.fn(),
  };
  return { renderer, controllers };
}

describe('Apple Vision Pro detection & native transient-pointer behavior', () => {
  const AVP_SAFARI_UA =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';
  const EXPLICIT_VISIONOS_UA =
    'Mozilla/5.0 (VisionOS; CPU VisionOS 2_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15';
  const QUEST3_UA =
    'Mozilla/5.0 (X11; Linux x86_64; Quest 3) AppleWebKit/537.36 (KHTML, like Gecko) OculusBrowser/35.0.0.0 Chrome/128.0.0.0 VR Safari/537.36';
  const DESKTOP_CHROME_MAC_UA =
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
  const STEAMVR_WIN_UA =
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

  it('detects Apple Vision Pro Safari (including maxTouchPoints=0) without misclassifying Quest, Desktop, SteamVR, macOS or iPadOS', () => {
    expect(isVisionOSBrowser(EXPLICIT_VISIONOS_UA, 'MacIntel', 5, true)).toBe(true);
    expect(isVisionOSBrowser(AVP_SAFARI_UA, 'MacIntel', 5, true)).toBe(true);
    // Real visionOS Safari reports maxTouchPoints === 0 while exposing navigator.xr
    expect(isVisionOSBrowser(AVP_SAFARI_UA, 'MacIntel', 0, true)).toBe(true);

    // Desktop macOS Safari and iPadOS Safari share the Mac Safari UA, but lack navigator.xr
    expect(isVisionOSBrowser(AVP_SAFARI_UA, 'MacIntel', 0, false)).toBe(false);
    expect(isVisionOSBrowser(AVP_SAFARI_UA, 'MacIntel', 5, false)).toBe(false);
    // Quest, Desktop Chrome, SteamVR Windows must never be classified as AVP
    expect(isVisionOSBrowser(QUEST3_UA, 'Linux x86_64', 5, true)).toBe(false);
    expect(isVisionOSBrowser(DESKTOP_CHROME_MAC_UA, 'MacIntel', 5, true)).toBe(false);
    expect(isVisionOSBrowser(STEAMVR_WIN_UA, 'Win32', 5, true)).toBe(false);

    // Reads navigator globals when arguments are omitted (including real AVP maxTouchPoints=0)
    vi.stubGlobal('navigator', {
      userAgent: AVP_SAFARI_UA,
      platform: 'MacIntel',
      maxTouchPoints: 0,
      xr: {},
    });
    expect(isVisionOSBrowser()).toBe(true);
  });

  it('requests hand-tracking in optionalFeatures on both AVP and Quest so dual hand rays work natively', async () => {
    // 1. AVP browser: request 'hand-tracking' in both required+optional and fallback paths
    vi.stubGlobal('navigator', {
      userAgent: AVP_SAFARI_UA,
      platform: 'MacIntel',
      maxTouchPoints: 5,
      xr: {},
    });

    const avpSession = createMockSession();
    const avpRequestSession = vi.fn(async (_mode: XRSessionMode, init?: XRSessionInit) => {
      if (init?.requiredFeatures?.includes('local-floor')) {
        const err = new Error('required feature local-floor unsupported');
        err.name = 'NotSupportedError';
        throw err;
      }
      return avpSession as unknown as XRSession;
    });
    const { renderer: avpRenderer } = createMockRenderer();
    const avpMgr = new WebXRSessionManager(
      avpRenderer,
      new THREE.PerspectiveCamera(),
      {},
      {
        xrSystem: {
          isSessionSupported: async () => true,
          requestSession: avpRequestSession,
        },
      },
    );
    await avpMgr.probeSupport();
    expect(await avpMgr.enterVR()).toBe(true);
    expect(avpRequestSession).toHaveBeenCalledTimes(2);
    for (const [, init] of avpRequestSession.mock.calls) {
      expect(init?.optionalFeatures ?? []).toContain('hand-tracking');
    }
    await avpMgr.exitVR();

    // Direct enterVR without prior probeSupport (or desktopXR) on AVP also requests hand-tracking
    const avpDirectReq = vi.fn(async (_mode: XRSessionMode, _init?: XRSessionInit) => createMockSession() as unknown as XRSession);
    const avpDirectMgr = new WebXRSessionManager(
      createMockRenderer().renderer,
      new THREE.PerspectiveCamera(),
      {},
      { xrSystem: { isSessionSupported: async () => false, requestSession: avpDirectReq } },
    );
    expect(await avpDirectMgr.enterVR()).toBe(true);
    expect(avpDirectReq.mock.calls[0][1]?.optionalFeatures).toContain('hand-tracking');
    await avpDirectMgr.exitVR();

    // 2. Quest browser: keep 'hand-tracking'
    vi.stubGlobal('navigator', {
      userAgent: QUEST3_UA,
      platform: 'Linux x86_64',
      maxTouchPoints: 0,
      xr: {},
    });
    const questRequestSession = vi.fn(async (_mode: XRSessionMode, _init?: XRSessionInit) => createMockSession() as unknown as XRSession);
    const questMgr = new WebXRSessionManager(
      createMockRenderer().renderer,
      new THREE.PerspectiveCamera(),
      {},
      { xrSystem: { isSessionSupported: async () => true, requestSession: questRequestSession } },
    );
    await questMgr.probeSupport();
    expect(await questMgr.enterVR()).toBe(true);
    expect(questRequestSession.mock.calls[0][1]?.optionalFeatures).toContain('hand-tracking');
    await questMgr.exitVR();
  });

  it('shows dual hand rays on AVP while hiding transient-pointer beams and keeping gazePinch for open-space glide', () => {
    const layout = new InputLayout();
    const transientSrc = {
      handedness: 'none',
      targetRayMode: 'transient-pointer',
      gamepad: null,
    } as unknown as XRInputSource;
    const handSrc = {
      hand: {},
      handedness: 'right',
      targetRayMode: 'tracked-pointer',
      gamepad: null,
    } as unknown as XRInputSource;

    layout.read([transientSrc, handSrc] as unknown as XRInputSourceArray, 0.25);

    expect(layout.isAVP).toBe(true);
    expect(layout.isQuestController).toBe(false);
    expect(layout.hasTrackedHand).toBe(true);
    expect(layout.gazePinch).toBe(true);
    expect(layout.menuButtonLabel).toBe('Pinch');
    expect(layout.showPointer(handSrc)).toBe(true);
    expect(layout.showPointer(transientSrc)).toBe(false);
  });

  it('applies stronger -25° downward pitch to AVP bare-hand rays and clicks via pitched hand ray on pinch', async () => {
    vi.stubGlobal('navigator', {
      userAgent: AVP_SAFARI_UA,
      platform: 'MacIntel',
      maxTouchPoints: 5,
      xr: {},
    });
    const thumbSpace = {} as XRJointSpace;
    const indexSpace = {} as XRJointSpace;
    let tipDist = 0.06;
    const handMap = new Map<string, XRJointSpace>([
      ['thumb-tip', thumbSpace],
      ['index-finger-tip', indexSpace],
    ]);
    const handSource = {
      hand: handMap,
      handedness: 'right',
      targetRayMode: 'tracked-pointer',
      gamepad: null,
    } as unknown as MockInputSource;
    const { renderer, controllers } = createMockRenderer();
    const refSpace = {} as XRReferenceSpace;
    const mockFrame = {
      getJointPose: (joint: XRJointSpace) =>
        joint === thumbSpace
          ? { transform: { position: { x: 0, y: 0, z: 0 } } }
          : { transform: { position: { x: tipDist, y: 0, z: 0 } } },
    } as unknown as XRFrame;
    (renderer.xr as unknown as { getFrame: () => XRFrame; getReferenceSpace: () => XRReferenceSpace }).getFrame = () => mockFrame;
    (renderer.xr as unknown as { getFrame: () => XRFrame; getReferenceSpace: () => XRReferenceSpace }).getReferenceSpace = () => refSpace;

    const xrRig = new THREE.Group();
    const session = createMockSession([handSource]);
    const onPoint = vi.fn(() => true);

    const mgr = new WebXRSessionManager(
      renderer,
      new THREE.PerspectiveCamera(),
      {
        onPoint,
        isPanelVisible: () => true,
        isPointerOnPanel: () => true,
      },
      {
        xrSystem: {
          isSessionSupported: async () => true,
          requestSession: async () => session as unknown as XRSession,
        },
      },
    );
    mgr.setupControllers(xrRig);
    await mgr.probeSupport();
    await mgr.enterVR();

    controllers[0].visible = true;
    controllers[0].dispatchEvent({ type: 'connected', data: handSource as unknown as XRInputSource });
    mgr.pollInput(0.016, 0, xrRig);

    const rayLine = controllers[0].children[0];
    const aimNode = mgr.pointers[0];

    expect(mgr.layout.isAVP).toBe(true);
    expect(rayLine.visible).toBe(true);
    expect(rayLine.rotation.x).toBeCloseTo(DEFAULT_WEBXR_INPUT_CONFIG.avpHandRayPitchOffsetRad, 5);
    expect(aimNode.rotation.x).toBeCloseTo(DEFAULT_WEBXR_INPUT_CONFIG.avpHandRayPitchOffsetRad, 5);

    // Thumb + index tip pinch (< 1.7 cm) triggers onPoint with the pitched aimNode once (hysteresis prevents repeats)
    tipDist = 0.012;
    mgr.pollInput(0.016, 0, xrRig);
    mgr.pollInput(0.016, 0, xrRig);
    expect(onPoint).toHaveBeenCalledTimes(1);
    expect(onPoint).toHaveBeenCalledWith(aimNode, false);

    // Opening fingers (> 3.2 cm) rearms hysteresis
    tipDist = 0.05;
    mgr.pollInput(0.016, 0, xrRig);
    expect(onPoint).toHaveBeenCalledTimes(1);

    await mgr.exitVR();
  });

  it('lowers Quest fixed foveation while the VR menu is visible and restores it when closed', async () => {
    vi.stubGlobal('navigator', {
      userAgent: QUEST3_UA,
      platform: 'Linux x86_64',
      maxTouchPoints: 0,
      xr: {},
    });
    let panelVisible = false;
    const setFoveation = vi.fn();
    const { renderer } = createMockRenderer();
    renderer.xr.setFoveation = setFoveation;
    const xrRig = new THREE.Group();
    const session = createMockSession([]);

    const mgr = new WebXRSessionManager(
      renderer,
      new THREE.PerspectiveCamera(),
      { isPanelVisible: () => panelVisible },
      {
        xrSystem: {
          isSessionSupported: async () => true,
          requestSession: async () => session as unknown as XRSession,
        },
      },
    );
    await mgr.probeSupport();
    await mgr.enterVR();
    expect(setFoveation).toHaveBeenLastCalledWith(0.8);

    panelVisible = true;
    mgr.pollInput(0.016, 0, xrRig);
    expect(setFoveation).toHaveBeenLastCalledWith(0);

    panelVisible = false;
    mgr.pollInput(0.016, 0, xrRig);
    expect(setFoveation).toHaveBeenLastCalledWith(0.8);

    await mgr.exitVR();
  });

  it('supports seamless AVP transient-pointer PinchGlide for travel, rise, turn and short-tap menu reopen', async () => {
    vi.stubGlobal('XRWebGLLayer', class {
      framebufferWidth = 2048;
      framebufferHeight = 1024;
    });
    const local = {} as XRReferenceSpace;
    let frameCallback: XRFrameRequestCallback = () => {};
    const session = Object.assign(new EventTarget(), {
      inputSources: [] as XRInputSource[],
      visibilityState: 'visible',
      updateRenderState() {},
      requestReferenceSpace: async () => local,
      requestAnimationFrame: (cb: XRFrameRequestCallback) => {
        frameCallback = cb;
        return 1;
      },
      cancelAnimationFrame() {},
      async end() {
        session.dispatchEvent(new Event('end'));
      },
    });
    const pointer: XRInputSource = {
      targetRayMode: 'transient-pointer',
      targetRaySpace: new EventTarget(),
      gripSpace: new EventTarget(),
      handedness: 'none',
      profiles: ['generic-transient-pointer'],
    } as unknown as XRInputSource;

    const gripPos = { x: 0.1, y: 1.2, z: -0.3 };
    const gazeMatrix = new THREE.Matrix4().makeTranslation(0, 1.6, 0);
    const frame = {
      session,
      getViewerPose: () => null,
      getPose(space: XRSpace) {
        if (space === pointer.targetRaySpace) return { transform: { matrix: gazeMatrix.elements } };
        return { transform: { position: gripPos } };
      },
    } as unknown as XRFrame;

    const surface = {
      getPixelRatio: () => 1,
      setPixelRatio() {},
      getSize: (v: THREE.Vector2) => v.set(1024, 768),
      setSize() {},
      getRenderTarget: () => null,
      setRenderTarget() {},
    };
    const xr = new WebXRManager(
      surface as unknown as THREE.WebGLRenderer,
      { getContextAttributes: () => ({ xrCompatible: true }) } as unknown as WebGLRenderingContext,
    );

    const rig = new THREE.Group();
    const pinch = new PinchGlide();
    const onMenu = vi.fn();
    const manager = new WebXRSessionManager(
      { ...surface, xr },
      new THREE.PerspectiveCamera(),
      {
        onMenu,
        onRequestPinch: (_ray, grip) => pinch.begin(grip, 0, rig.rotation.y, true),
        onGripPose: (grip) => pinch.pose(grip),
        onReleasePinch: (commit) => {
          if (pinch.release(commit)) onMenu();
        },
      },
      {
        xrSystem: {
          isSessionSupported: async () => true,
          requestSession: async () => session as unknown as XRSession,
        },
      },
    );
    manager.setupControllers(rig);
    xr.setAnimationLoop(() => manager.pollInput(1 / 90, 0, rig));
    await manager.probeSupport();
    await manager.enterVR();

    const fire = (type: string) => {
      if (type === 'add') session.inputSources.push(pointer);
      const evt = new Event(type === 'add' ? 'inputsourceschange' : type);
      session.dispatchEvent(
        Object.assign(evt, {
          inputSource: pointer,
          frame,
          added: type === 'add' ? [pointer] : [],
          removed: [],
        }),
      );
    };
    fire('add');

    // 1. Short tap in open space reopens menu
    fire('selectstart');
    frameCallback(0, frame);
    fire('select');
    fire('selectend');
    expect(onMenu).toHaveBeenCalledTimes(1);

    // 2. Pinch + drag forward glides and does NOT reopen menu
    gripPos.x = 0.1;
    gripPos.y = 1.2;
    gripPos.z = -0.3;
    fire('selectstart');
    gripPos.z = -0.42; // 12 cm forward
    frameCallback(16, frame);
    expect(pinch.forward).toBeGreaterThan(0.7);
    expect(pinch.lift).toBe(0);
    fire('select');
    fire('selectend');
    expect(onMenu).toHaveBeenCalledTimes(1);

    // 3. Pinch + drag upward rises and does NOT reopen menu
    gripPos.x = 0.1;
    gripPos.y = 1.2;
    gripPos.z = -0.3;
    fire('selectstart');
    gripPos.y = 1.33; // 13 cm up
    frameCallback(32, frame);
    expect(pinch.lift).toBeCloseTo(1, 3);
    expect(pinch.forward).toBe(0);
    fire('select');
    fire('selectend');
    expect(onMenu).toHaveBeenCalledTimes(1);

    // 4. Pinch + flick sideways triggers snap turn and does NOT reopen menu
    gripPos.x = 0.1;
    gripPos.y = 1.2;
    gripPos.z = -0.3;
    fire('selectstart');
    gripPos.x = 0.2; // 10 cm right
    frameCallback(48, frame);
    expect(pinch.takeTurn()).toBe(1);
    fire('select');
    fire('selectend');
    expect(onMenu).toHaveBeenCalledTimes(1);

    manager.dispose();
  });
});

describe('Quest bare hands ergonomic ray pitch compensation', () => {
  it('applies -12° downward pitch offset to Quest bare-hand ray visual and hit-test aimNode, resetting for physical controllers', async () => {
    const handSource: MockInputSource = {
      hand: {},
      handedness: 'right',
      targetRayMode: 'tracked-pointer',
      gamepad: null,
    };
    const controllerSource: MockInputSource = {
      handedness: 'right',
      targetRayMode: 'tracked-pointer',
      gamepad: { axes: [0, 0, 0, 0], buttons: makeButtons(6) },
    };

    const { renderer, controllers } = createMockRenderer();
    const xrRig = new THREE.Group();
    const session = createMockSession([handSource]);
    const onPoint = vi.fn();

    const mgr = new WebXRSessionManager(
      renderer,
      new THREE.PerspectiveCamera(),
      {
        onPoint,
        isPanelVisible: () => true,
      },
      {
        xrSystem: {
          isSessionSupported: async () => true,
          requestSession: async () => session as unknown as XRSession,
        },
      },
    );
    mgr.setupControllers(xrRig);
    await mgr.probeSupport();
    await mgr.enterVR();

    controllers[0].dispatchEvent({ type: 'connected', data: handSource as unknown as XRInputSource });
    mgr.pollInput(0.016, 0, xrRig);

    const rayLine = controllers[0].children[0];
    const aimNode = mgr.pointers[0];

    expect(mgr.layout.isAVP).toBe(false);
    expect(mgr.layout.showPointer(handSource as unknown as XRInputSource)).toBe(true);
    expect(rayLine.visible).toBe(true);
    expect(rayLine.rotation.x).toBeCloseTo(DEFAULT_WEBXR_INPUT_CONFIG.handRayPitchOffsetRad, 5);
    expect(aimNode.rotation.x).toBeCloseTo(DEFAULT_WEBXR_INPUT_CONFIG.handRayPitchOffsetRad, 5);

    // Verify aimNode forward vector actually pitches downward (-Y)
    xrRig.updateMatrixWorld(true);
    const forward = new THREE.Vector3(0, 0, -1).transformDirection(aimNode.matrixWorld);
    expect(forward.y).toBeCloseTo(Math.sin(DEFAULT_WEBXR_INPUT_CONFIG.handRayPitchOffsetRad), 5);
    expect(forward.y).toBeLessThan(-0.18);

    // Hand pinch selectstart passes the pitched aimNode so hit-testing matches the visual ray
    controllers[0].dispatchEvent({ type: 'selectstart', data: handSource as unknown as XRInputSource });
    expect(onPoint).toHaveBeenCalledTimes(1);
    expect(onPoint).toHaveBeenCalledWith(aimNode, false);

    // Switching to a physical controller resets pitch offset back to 0
    session.inputSources = [controllerSource];
    controllers[0].dispatchEvent({ type: 'connected', data: controllerSource as unknown as XRInputSource });
    mgr.pollInput(0.016, 0, xrRig);
    expect(rayLine.rotation.x).toBe(0);
    expect(aimNode.rotation.x).toBe(0);

    await mgr.exitVR();
  });
});

describe('Quest Touch Plus controller bindings (ComfortTravelInput parity & menu scroll)', () => {
  async function startPairedQuest(initialMenuOpen = false) {
    const left: MockInputSource = {
      handedness: 'left',
      targetRayMode: 'tracked-pointer',
      profiles: ['oculus-touch-v3'],
      gamepad: { axes: [0, 0, 0, 0], buttons: makeButtons(7) },
    };
    const right: MockInputSource = {
      handedness: 'right',
      targetRayMode: 'tracked-pointer',
      profiles: ['oculus-touch-v3'],
      gamepad: { axes: [0, 0, 0, 0], buttons: makeButtons(6) },
    };

    const { renderer, controllers } = createMockRenderer();
    const xrRig = new THREE.Group();
    const session = createMockSession([left, right]);

    let menuOpen = initialMenuOpen;
    const onMenu = vi.fn(() => {
      menuOpen = !menuOpen;
    });
    const onBack = vi.fn(() => {
      if (menuOpen) menuOpen = false;
    });
    const onScroll = vi.fn();
    const onSnapTurn = vi.fn();
    const onPoint = vi.fn();

    const mgr = new WebXRSessionManager(
      renderer,
      new THREE.PerspectiveCamera(),
      {
        onMenu,
        onBack,
        onScroll,
        onSnapTurn,
        onPoint,
        isMenuOpen: () => menuOpen,
      },
      {
        xrSystem: {
          isSessionSupported: async () => true,
          requestSession: async () => session as unknown as XRSession,
        },
      },
    );
    mgr.setupControllers(xrRig);
    await mgr.probeSupport();
    await mgr.enterVR();

    // Baseline first frame (neutral)
    mgr.pollInput(0.016, 0, xrRig);

    return {
      mgr,
      xrRig,
      session,
      controllers,
      left,
      right,
      onMenu,
      onBack,
      onScroll,
      onSnapTurn,
      onPoint,
      getMenuOpen: () => menuOpen,
      setMenuOpen: (open: boolean) => {
        menuOpen = open;
      },
    };
  }

  it('exposes accurate InputLayout getters for paired Quest controllers, left-only, right-only and AVP', async () => {
    const ctx = await startPairedQuest();
    expect(ctx.mgr.layout.isAVP).toBe(false);
    expect(ctx.mgr.layout.isQuestController).toBe(true);
    expect(ctx.mgr.layout.menuButtonLabel).toBe('X / Menu');

    // Right controller only -> falls back to 'A'
    ctx.session.inputSources = [ctx.right];
    ctx.mgr.pollInput(0.016, 0, ctx.xrRig);
    expect(ctx.mgr.layout.isQuestController).toBe(true);
    expect(ctx.mgr.layout.menuButtonLabel).toBe('A');

    // Left controller only -> still 'X / Menu'
    ctx.session.inputSources = [ctx.left];
    ctx.mgr.pollInput(0.016, 0, ctx.xrRig);
    expect(ctx.mgr.layout.isQuestController).toBe(true);
    expect(ctx.mgr.layout.menuButtonLabel).toBe('X / Menu');

    await ctx.mgr.exitVR();
  });

  it('maps Left stick to walk+strafe, Right stick X to snap turn, and Right B/A to Rise/Lower in space', async () => {
    const { mgr, xrRig, left, right, onMenu, onBack, onSnapTurn } = await startPairedQuest(false);

    // Left thumbstick diagonal -> forward + strafe right
    left.gamepad!.axes = [0, 0, 0.8, -0.8];
    mgr.pollInput(0.016, 0, xrRig);
    expect(mgr.movement.x).toBeGreaterThan(0.5);
    expect(mgr.movement.y).toBeGreaterThan(0.5);
    left.gamepad!.axes = [0, 0, 0, 0];

    // Right thumbstick X -> snap turn
    right.gamepad!.axes = [0, 0, 0.9, 0];
    mgr.pollInput(0.016, 0, xrRig);
    expect(onSnapTurn).toHaveBeenCalledTimes(1);
    right.gamepad!.axes = [0, 0, 0, 0];

    // Right B (buttons[5]) in space -> Rise (+1), does NOT fire onBack
    right.gamepad!.buttons = makeButtons(6, { 5: true });
    mgr.pollInput(0.016, 0, xrRig);
    expect(mgr.lift).toBe(1);
    expect(onBack).not.toHaveBeenCalled();

    // Right A (buttons[4]) in space -> Lower (-1), does NOT fire onMenu
    right.gamepad!.buttons = makeButtons(6, { 4: true });
    mgr.pollInput(0.016, 0, xrRig);
    expect(mgr.lift).toBe(-1);
    expect(onMenu).not.toHaveBeenCalled();

    // Both Right A and B pressed simultaneously -> neutral (lift = 0)
    right.gamepad!.buttons = makeButtons(6, { 4: true, 5: true });
    mgr.pollInput(0.016, 0, xrRig);
    expect(mgr.lift).toBe(0);
    expect(onMenu).not.toHaveBeenCalled();
    expect(onBack).not.toHaveBeenCalled();

    // Released -> lift returns to 0
    right.gamepad!.buttons = makeButtons(6);
    mgr.pollInput(0.016, 0, xrRig);
    expect(mgr.lift).toBe(0);

    await mgr.exitVR();
  });

  it('maps Left X and buttons[6] to onMenu, Left Y to onBack, and Right B to onBack only while menu is open', async () => {
    const { mgr, xrRig, left, right, onMenu, onBack, getMenuOpen } = await startPairedQuest(false);

    // Left X (buttons[4]) opens menu
    left.gamepad!.buttons = makeButtons(7, { 4: true });
    mgr.pollInput(0.016, 0, xrRig);
    expect(onMenu).toHaveBeenCalledTimes(1);
    expect(getMenuOpen()).toBe(true);
    left.gamepad!.buttons = makeButtons(7);
    mgr.pollInput(0.016, 0, xrRig);

    // Right B (buttons[5]) while menu is open triggers onBack (closes menu)
    right.gamepad!.buttons = makeButtons(6, { 5: true });
    mgr.pollInput(0.016, 0, xrRig);
    expect(onBack).toHaveBeenCalledTimes(1);
    expect(getMenuOpen()).toBe(false);
    expect(mgr.lift).toBe(0);

    // Holding Right B on the very next frame after closing menu MUST NOT accidentally rise
    mgr.pollInput(0.016, 0, xrRig);
    expect(mgr.lift).toBe(0);

    // Releasing and re-pressing Right B in space rises cleanly
    right.gamepad!.buttons = makeButtons(6);
    mgr.pollInput(0.016, 0, xrRig);
    right.gamepad!.buttons = makeButtons(6, { 5: true });
    mgr.pollInput(0.016, 0, xrRig);
    expect(mgr.lift).toBe(1);
    expect(onBack).toHaveBeenCalledTimes(1);
    right.gamepad!.buttons = makeButtons(6);
    mgr.pollInput(0.016, 0, xrRig);

    // Exposed buttons[6] (Quest Menu button) toggles menu
    left.gamepad!.buttons = makeButtons(7, { 6: true });
    mgr.pollInput(0.016, 0, xrRig);
    expect(onMenu).toHaveBeenCalledTimes(2);
    expect(getMenuOpen()).toBe(true);
    left.gamepad!.buttons = makeButtons(7);
    mgr.pollInput(0.016, 0, xrRig);

    // Left Y (buttons[5]) triggers onBack
    left.gamepad!.buttons = makeButtons(7, { 5: true });
    mgr.pollInput(0.016, 0, xrRig);
    expect(onBack).toHaveBeenCalledTimes(2);
    expect(getMenuOpen()).toBe(false);

    await mgr.exitVR();
  });

  it('scrolls the open menu via either thumbstick Y without moving or turning the rig', async () => {
    const { mgr, xrRig, left, right, onScroll, onSnapTurn, setMenuOpen } = await startPairedQuest(true);

    // Inside deadzone -> no scroll
    left.gamepad!.axes = [0, 0, 0, 0.2];
    mgr.pollInput(0.05, 0, xrRig);
    expect(onScroll).not.toHaveBeenCalled();

    // Left stick pulled down (+0.8) -> positive deltaY (scroll down), zero rig motion
    left.gamepad!.axes = [0, 0, 0.9, 0.8];
    mgr.pollInput(0.05, 0, xrRig);
    expect(onScroll).toHaveBeenCalledTimes(1);
    expect(onScroll.mock.calls[0][0]).toBeCloseTo(0.8 * 0.05 * 620, 5);
    expect(mgr.movement.length()).toBe(0);
    expect(mgr.lift).toBe(0);
    expect(onSnapTurn).not.toHaveBeenCalled();

    // Right stick pushed up (-0.7) -> negative deltaY (scroll up), zero rig motion or turn
    left.gamepad!.axes = [0, 0, 0, 0];
    right.gamepad!.axes = [0, 0, 0.95, -0.7];
    mgr.pollInput(0.05, 0, xrRig);
    expect(onScroll).toHaveBeenCalledTimes(2);
    expect(onScroll.mock.calls[1][0]).toBeCloseTo(-0.7 * 0.05 * 620, 5);
    expect(mgr.movement.length()).toBe(0);
    expect(mgr.lift).toBe(0);
    expect(onSnapTurn).not.toHaveBeenCalled();

    // Closing menu while stick is still held keeps rig stationary until stick returns to neutral
    setMenuOpen(false);
    mgr.pollInput(0.05, 0, xrRig);
    expect(onScroll).toHaveBeenCalledTimes(2);
    expect(mgr.movement.length()).toBe(0);
    expect(mgr.lift).toBe(0);
    expect(onSnapTurn).not.toHaveBeenCalled();

    await mgr.exitVR();
  });

  it('preserves single right-controller fallback so A toggles menu and B goes back when left controller is absent', async () => {
    const right: MockInputSource = {
      handedness: 'right',
      targetRayMode: 'tracked-pointer',
      gamepad: { axes: [0, 0, 0, 0], buttons: makeButtons(6) },
    };
    const { renderer } = createMockRenderer();
    const xrRig = new THREE.Group();
    const session = createMockSession([right]);
    const onMenu = vi.fn();
    const onBack = vi.fn();

    const mgr = new WebXRSessionManager(
      renderer,
      new THREE.PerspectiveCamera(),
      { onMenu, onBack },
      {
        xrSystem: {
          isSessionSupported: async () => true,
          requestSession: async () => session as unknown as XRSession,
        },
      },
    );
    mgr.setupControllers(xrRig);
    await mgr.probeSupport();
    await mgr.enterVR();

    mgr.pollInput(0.016, 0, xrRig);
    right.gamepad!.buttons = makeButtons(6, { 4: true });
    mgr.pollInput(0.016, 0, xrRig);
    expect(onMenu).toHaveBeenCalledTimes(1);

    right.gamepad!.buttons = makeButtons(6, { 5: true });
    mgr.pollInput(0.016, 0, xrRig);
    expect(onBack).toHaveBeenCalledTimes(1);

    await mgr.exitVR();
  });
});
