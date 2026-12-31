import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import {
  QUEST3_RENDER_PRESETS,
  WebXRSessionManager,
  type WebXRRendererLike,
  type XRSystemLike,
} from '../src/xr/WebXRSessionManager';

interface MockButton {
  pressed: boolean;
  touched?: boolean;
  value?: number;
}

interface MockInputSource {
  hand?: object;
  handedness: XRHandedness;
  targetRayMode: XRTargetRayMode;
  gamepad: {
    axes: number[];
    buttons: MockButton[];
  } | null;
}

interface MockXRSession {
  visibilityState?: XRVisibilityState;
  inputSources: MockInputSource[];
  ended: boolean;
  end: ReturnType<typeof vi.fn>;
  addEventListener: (type: string, listener: EventListenerOrEventListenerObject) => void;
  removeEventListener: (type: string, listener: EventListenerOrEventListenerObject) => void;
  dispatchEnd: () => void;
}

function createMockSession(inputSources: MockInputSource[] = []): MockXRSession {
  const listeners = new Map<string, Set<EventListenerOrEventListenerObject>>();
  const session: MockXRSession = {
    inputSources,
    ended: false,
    addEventListener(type, listener) {
      let set = listeners.get(type);
      if (!set) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(listener);
    },
    removeEventListener(type, listener) {
      listeners.get(type)?.delete(listener);
    },
    dispatchEnd() {
      const set = listeners.get('end');
      if (!set) return;
      for (const listener of [...set]) {
        if (typeof listener === 'function') {
          listener({ type: 'end' } as Event);
        } else {
          listener.handleEvent({ type: 'end' } as Event);
        }
      }
    },
    end: vi.fn(async () => {
      if (session.ended) return;
      session.ended = true;
      session.dispatchEnd();
    }),
  };
  return session;
}

function createMockRenderer(options: {
  initialPixelRatio?: number;
  initialWidth?: number;
  initialHeight?: number;
  rejectLocalFloorInSetSession?: boolean;
  setSessionError?: Error;
} = {}) {
  let pixelRatio = options.initialPixelRatio ?? 2;
  let width = options.initialWidth ?? 1280;
  let height = options.initialHeight ?? 800;
  let refSpace: XRReferenceSpaceType = 'local-floor';
  let activeSession: XRSession | null = null;
  const callOrder: string[] = [];

  const controllers = Array.from({length:5},()=>new THREE.Group() as unknown as THREE.XRTargetRaySpace);

  const setReferenceSpaceType = vi.fn((type: XRReferenceSpaceType) => {
    refSpace = type;
    callOrder.push(`setReferenceSpaceType:${type}`);
  });
  const setFramebufferScaleFactor = vi.fn((scale: number) => {
    callOrder.push(`setFramebufferScaleFactor:${scale}`);
  });
  const setFoveation = vi.fn((level: number) => {
    callOrder.push(`setFoveation:${level}`);
  });
  const setSession = vi.fn(async (session: XRSession | null) => {
    callOrder.push(`setSession:${refSpace}`);
    if (options.setSessionError) {
      throw options.setSessionError;
    }
    if (options.rejectLocalFloorInSetSession && refSpace === 'local-floor') {
      const err = new Error('local-floor reference space not supported');
      err.name = 'NotSupportedError';
      throw err;
    }
    activeSession = session;
    renderer.xr.isPresenting = session !== null;
    if (session) {
      // Simulate Three.js WebXRManager switching to XR framebuffer size & DPR = 1
      pixelRatio = 1;
      width = 3716;
      height = 1987;
      session.addEventListener('end', () => {
        activeSession = null;
        renderer.xr.isPresenting = false;
      });
    }
  });
  const getSession = vi.fn(() => activeSession);
  const getController = vi.fn((index: number) => controllers[index]);

  const setPixelRatio = vi.fn((value: number) => {
    pixelRatio = value;
  });
  const setSize = vi.fn((w: number, h: number) => {
    width = w;
    height = h;
  });

  const renderer: WebXRRendererLike = {
    xr: {
      enabled: false,
      isPresenting: false,
      setReferenceSpaceType,
      setFramebufferScaleFactor,
      setFoveation,
      setSession,
      getSession,
      getController,
    },
    getPixelRatio: () => pixelRatio,
    setPixelRatio,
    getSize: (target: THREE.Vector2) => target.set(width, height),
    setSize,
  };

  return {
    renderer,
    controllers,
    callOrder,
    spies: {
      setReferenceSpaceType,
      setFramebufferScaleFactor,
      setFoveation,
      setSession,
      setPixelRatio,
      setSize,
    },
  };
}

function makeButton(pressed: boolean): MockButton {
  return { pressed, touched: pressed, value: pressed ? 1 : 0 };
}

function makeSixButtons(overrides: Partial<Record<0 | 1 | 4 | 5, boolean>> = {}): MockButton[] {
  return [
    makeButton(Boolean(overrides[0])),
    makeButton(Boolean(overrides[1])),
    makeButton(false),
    makeButton(false),
    makeButton(Boolean(overrides[4])),
    makeButton(Boolean(overrides[5])),
  ];
}

describe('WebXRSessionManager', () => {
  it('is structurally assignable from THREE.WebGLRenderer', () => {
    const typeCheck = (_r: THREE.WebGLRenderer): WebXRRendererLike => _r;
    expect(typeof typeCheck).toBe('function');
  });

  describe('capability detection (probeSupport)', () => {
    it('reports true when navigator.xr supports immersive-vr', async () => {
      const { renderer } = createMockRenderer();
      const camera = new THREE.PerspectiveCamera(62, 16 / 9, 0.06, 2000);
      const onSupportChange = vi.fn();
      const xr: XRSystemLike = {
        isSessionSupported: vi.fn(async (mode) => mode === 'immersive-vr'),
        requestSession: vi.fn(),
      };

      const mgr = new WebXRSessionManager(renderer, camera, { onSupportChange }, { xrSystem: xr });
      const supported = await mgr.probeSupport();

      expect(supported).toBe(true);
      expect(mgr.isSupported()).toBe(true);
      expect(onSupportChange).toHaveBeenCalledWith(true, false);
    });

    it('reports false when immersive-vr is unsupported or xrSystem is absent', async () => {
      const { renderer } = createMockRenderer();
      const camera = new THREE.PerspectiveCamera(62, 16 / 9, 0.06, 2000);
      const onSupportChange = vi.fn();

      const mgrUnsupported = new WebXRSessionManager(
        renderer,
        camera,
        { onSupportChange },
        {
          xrSystem: {
            isSessionSupported: vi.fn(async () => false),
            requestSession: vi.fn(),
          },
        },
      );
      expect(await mgrUnsupported.probeSupport()).toBe(false);
      expect(mgrUnsupported.isSupported()).toBe(false);

      const mgrMissing = new WebXRSessionManager(renderer, camera, { onSupportChange }, { xrSystem: null });
      expect(await mgrMissing.probeSupport()).toBe(false);
      expect(mgrMissing.isSupported()).toBe(false);
    });

    it('handles throwing navigator.xr.isSessionSupported gracefully without unhandled rejection', async () => {
      const { renderer } = createMockRenderer();
      const camera = new THREE.PerspectiveCamera(62, 16 / 9, 0.06, 2000);
      const onSupportChange = vi.fn();
      const xr: XRSystemLike = {
        isSessionSupported: vi.fn(async () => {
          throw new Error('Permissions Policy blocked xr');
        }),
        requestSession: vi.fn(),
      };

      const mgr = new WebXRSessionManager(renderer, camera, { onSupportChange }, { xrSystem: xr });
      expect(await mgr.probeSupport()).toBe(false);
      expect(mgr.isSupported()).toBe(false);
      expect(onSupportChange).toHaveBeenCalledWith(false, false);
    });
  });

  describe('session lifecycle, Quest 3 FFR/scale tuning & sessionend recovery', () => {
    it('applies Quest 3 Balanced scale (0.90) before setSession, sets FFR (0.80), and recovers camera/DPR/state on sessionend', async () => {
      const { renderer, controllers, callOrder, spies } = createMockRenderer({
        initialPixelRatio: 2,
        initialWidth: 1440,
        initialHeight: 900,
      });
      const camera = new THREE.PerspectiveCamera(62, 1440 / 900, 0.06, 2000);
      const xrRig = new THREE.Group();
      const mockSession = createMockSession();

      const onSupportChange = vi.fn();
      const onSessionStart = vi.fn();
      const onSessionEnd = vi.fn();
      const onPoseSync = vi.fn();

      const xr: XRSystemLike = {
        isSessionSupported: vi.fn(async () => true),
        requestSession: vi.fn(async () => mockSession as unknown as XRSession),
      };

      const mgr = new WebXRSessionManager(
        renderer,
        camera,
        {
          onSupportChange,
          onSessionStart,
          onSessionEnd,
          getDesktopPixelRatio: () => 2,
          getViewportSize: () => ({ width: 1440, height: 900 }),
        },
        { xrSystem: xr },
      );

      mgr.setupControllers(xrRig);
      await mgr.probeSupport();
      const entered = await mgr.enterVR(onPoseSync);

      expect(entered).toBe(true);
      expect(mgr.isActive()).toBe(true);
      expect(mgr.getSession()).toBe(mockSession);
      expect(mgr.getReferenceSpaceType()).toBe('local-floor');

      // Quest 3 Balanced preset must configure framebufferScaleFactor BEFORE setSession
      expect(spies.setFramebufferScaleFactor).toHaveBeenCalledWith(QUEST3_RENDER_PRESETS.balanced.framebufferScaleFactor);
      expect(spies.setFoveation).toHaveBeenCalledWith(QUEST3_RENDER_PRESETS.balanced.foveation);
      const scaleIdx = callOrder.indexOf('setFramebufferScaleFactor:0.9');
      const setSessionIdx = callOrder.indexOf('setSession:local-floor');
      expect(scaleIdx).toBeGreaterThanOrEqual(0);
      expect(setSessionIdx).toBeGreaterThan(scaleIdx);

      expect(onSessionStart).toHaveBeenCalledTimes(1);
      expect(onPoseSync).toHaveBeenCalledWith({
        active: true,
        referenceSpaceType: 'local-floor',
        snapYawOffset: 0,
      });
      expect(onSupportChange).toHaveBeenLastCalledWith(true, true);

      // Simulate controller connected & Three.js WebXRManager mutating desktop camera FOV/aspect during presentation
      controllers[0].dispatchEvent({ type: 'connected', data: {} as XRInputSource });
      const ray0 = controllers[0].children[0];
      expect(ray0.visible).toBe(false); // No panel, just a view

      camera.fov = 96;
      camera.aspect = 1.0;
      camera.zoom = 1.25;
      camera.updateProjectionMatrix();

      // Exit VR -> triggers sessionend recovery
      await mgr.exitVR();
      expect(mockSession.end).toHaveBeenCalledTimes(1);
      expect(mgr.isActive()).toBe(false);
      expect(mgr.getSession()).toBeNull();
      expect(mgr.getSnapYawOffset()).toBe(0);
      expect(ray0.visible).toBe(false);

      // Guaranteed desktop camera & renderer restoration
      expect(camera.fov).toBeCloseTo(62, 5);
      expect(camera.aspect).toBeCloseTo(1440 / 900, 5);
      expect(camera.zoom).toBe(1);
      expect(spies.setPixelRatio).toHaveBeenLastCalledWith(2);
      expect(spies.setSize).toHaveBeenLastCalledWith(1440, 900, false);

      expect(onPoseSync).toHaveBeenLastCalledWith({
        active: false,
        referenceSpaceType: 'local-floor',
        snapYawOffset: 0,
      });
      expect(onSessionEnd).toHaveBeenCalledTimes(1);
      expect(onSupportChange).toHaveBeenLastCalledWith(true, false);

      // Redundant end event must be idempotent
      mockSession.dispatchEnd();
      expect(onSessionEnd).toHaveBeenCalledTimes(1);
    });

    it('keeps the desktop projection on missing headset, accepts a later connection from a fresh click', async () => {
      const {renderer,spies} = createMockRenderer();
      const camera = new THREE.PerspectiveCamera(31,1.7,.06,3600);
      camera.zoom = 1.5;
      const onError=vi.fn();
      const mock=createMockSession();
      const requestSession=vi.fn()
        .mockRejectedValueOnce(new DOMException('unavailable','NotSupportedError'))
        .mockResolvedValueOnce(mock as unknown as XRSession);
      const xr={isSessionSupported:vi.fn(async()=>false),requestSession};
      const mgr=new WebXRSessionManager(renderer,camera,{onError},{xrSystem:xr});
      expect(await mgr.enterVR(undefined,true)).toBe(false);
      expect(requestSession).toHaveBeenCalledTimes(1);
      expect(xr.isSessionSupported).not.toHaveBeenCalled();
      expect(onError).toHaveBeenCalledWith(expect.stringContaining('OpenXR'));
      expect(spies.setSize).not.toHaveBeenCalled();
      expect([camera.fov,camera.zoom,camera.aspect]).toEqual([31,1.5,1.7]);
      const retry=mgr.enterVR(undefined,true);
      expect(requestSession).toHaveBeenCalledTimes(2);
      expect(await retry).toBe(true);
      expect(mgr.isSupported()).toBe(true);
      expect(mgr.isActive()).toBe(true);
      await mgr.exitVR();
    });

    it('allows an explicit session after a negative probe and ignores stale detection',async()=>{
      const {renderer}=createMockRenderer();
      const camera=new THREE.PerspectiveCamera();
      let done!:(value:boolean)=>void;
      const probe=vi.fn().mockResolvedValueOnce(false)
        .mockImplementationOnce(()=>new Promise<boolean>(resolve=>{done=resolve;}));
      const xr={isSessionSupported:probe,requestSession:vi.fn().mockResolvedValue(createMockSession())};
      const mgr=new WebXRSessionManager(renderer,camera,{}, {xrSystem:xr});
      expect(await mgr.probeSupport()).toBe(false);
      const check=mgr.probeSupport();
      expect(await mgr.enterVR()).toBe(true);
      done(false);
      expect(await check).toBe(true);
      expect(mgr.isSupported()).toBe(true);
      await mgr.exitVR();
    });

    it('falls back gracefully when local-floor requiredFeatures or reference space is rejected', async () => {
      const { renderer, spies } = createMockRenderer({ rejectLocalFloorInSetSession: true });
      const camera = new THREE.PerspectiveCamera(62, 16 / 9, 0.06, 2000);
      const mockSession = createMockSession();
      const onPoseSync = vi.fn();

      const requestSession = vi.fn(async (_mode: XRSessionMode, init?: XRSessionInit) => {
        if (init?.requiredFeatures?.includes('local-floor')) {
          const err = new Error('required feature local-floor unsupported');
          err.name = 'NotSupportedError';
          throw err;
        }
        return mockSession as unknown as XRSession;
      });

      const mgr = new WebXRSessionManager(
        renderer,
        camera,
        {},
        {
          preset: 'smooth',
          xrSystem: {
            isSessionSupported: async () => true,
            requestSession,
          },
        },
      );

      await mgr.probeSupport();
      const entered = await mgr.enterVR(onPoseSync);

      expect(entered).toBe(true);
      expect(requestSession).toHaveBeenCalledTimes(2);
      expect(mgr.getReferenceSpaceType()).toBe('local');
      expect(spies.setFramebufferScaleFactor).toHaveBeenCalledWith(0.78);
      expect(spies.setFoveation).toHaveBeenCalledWith(1.0);
      expect(onPoseSync).toHaveBeenCalledWith({
        active: true,
        referenceSpaceType: 'local',
        snapYawOffset: 0,
      });
    });

    it('recovers cleanly without getting stuck active when setSession throws a fatal error', async () => {
      const { renderer, spies } = createMockRenderer({
        initialPixelRatio: 1.5,
        setSessionError: new Error('WebGL makeXRCompatible failed'),
      });
      const camera = new THREE.PerspectiveCamera(62, 16 / 9, 0.06, 2000);
      const mockSession = createMockSession();
      const onError = vi.fn();
      const onSupportChange = vi.fn();

      const mgr = new WebXRSessionManager(
        renderer,
        camera,
        { onError, onSupportChange },
        {
          xrSystem: {
            isSessionSupported: async () => true,
            requestSession: async () => mockSession as unknown as XRSession,
          },
        },
      );

      await mgr.probeSupport();
      const entered = await mgr.enterVR();

      expect(entered).toBe(false);
      expect(mgr.isActive()).toBe(false);
      expect(mgr.getSession()).toBeNull();
      expect(mockSession.end).toHaveBeenCalledTimes(1);
      expect(spies.setPixelRatio).toHaveBeenLastCalledWith(1.5);
      expect(onError).toHaveBeenCalledWith('WebGL makeXRCompatible failed');
      expect(onSupportChange).toHaveBeenLastCalledWith(true, false);
    });
  });

  describe('spatial input: deadzone, 22.5° snap-turn, cooldowns, rising edges & hand-tracking fallback', () => {
    async function enterActiveSession(initialSources: MockInputSource[] = []) {
      const { renderer, controllers } = createMockRenderer();
      const camera = new THREE.PerspectiveCamera(62, 16 / 9, 0.06, 2000);
      const xrRig = new THREE.Group();
      const mockSession = createMockSession(initialSources);

      const onPoint = vi.fn();
      const onMenu = vi.fn();
      const onBack = vi.fn();
      const onSnapTurn = vi.fn();

      const mgr = new WebXRSessionManager(
        renderer,
        camera,
        { onPoint, onMenu, onBack, onSnapTurn },
        {
          xrSystem: {
            isSessionSupported: async () => true,
            requestSession: async () => mockSession as unknown as XRSession,
          },
        },
      );

      mgr.setupControllers(xrRig);
      await mgr.probeSupport();
      await mgr.enterVR();

      return { mgr, xrRig, mockSession, controllers, onPoint, onMenu, onBack, onSnapTurn };
    }

    it('filters thumbstick deadzone & sub-threshold drift, applies exact 22.5° snap-turn, and enforces cooldown gating', async () => {
      const rightSource: MockInputSource = {
        handedness: 'right',
        targetRayMode: 'tracked-pointer',
        gamepad: { axes: [0, 0, 0.18, 0], buttons: makeSixButtons() },
      };
      const { mgr, xrRig, onSnapTurn } = await enterActiveSession([rightSource]);
      const seatYaw = Math.PI;

      // Inside deadzone (0.18) -> ignored
      mgr.pollInput(0.016, seatYaw, xrRig);
      expect(mgr.getSnapYawOffset()).toBe(0);
      expect(onSnapTurn).not.toHaveBeenCalled();

      // Above deadzone (0.25) but below activation threshold (0.65) -> ignored
      rightSource.gamepad!.axes[2] = 0.52;
      mgr.pollInput(0.016, seatYaw, xrRig);
      expect(mgr.getSnapYawOffset()).toBe(0);

      // Push right past threshold (+0.85) -> clockwise -22.5° (-PI/8) snap turn
      rightSource.gamepad!.axes[2] = 0.85;
      mgr.pollInput(0.016, seatYaw, xrRig);
      expect(mgr.getSnapYawOffset()).toBeCloseTo(-Math.PI / 8, 6);
      expect(xrRig.rotation.y).toBeCloseTo(seatYaw - Math.PI / 8, 6);
      expect(onSnapTurn).toHaveBeenCalledTimes(1);

      // Next frames within 0.5s cooldown -> blocked
      mgr.pollInput(0.1, seatYaw, xrRig);
      mgr.pollInput(0.15, seatYaw, xrRig);
      expect(mgr.getSnapYawOffset()).toBeCloseTo(-Math.PI / 8, 6);
      expect(onSnapTurn).toHaveBeenCalledTimes(1);

      // At 0.5s the next step becomes available.
      mgr.pollInput(0.25, seatYaw, xrRig);
      expect(mgr.getSnapYawOffset()).toBeCloseTo(-Math.PI / 4, 6);
      expect(xrRig.rotation.y).toBeCloseTo(seatYaw - Math.PI / 4, 6);
      expect(onSnapTurn).toHaveBeenCalledTimes(2);

      // Push left (-0.90) after cooldown -> counter-clockwise +22.5° back to -22.5°
      rightSource.gamepad!.axes[2] = -0.9;
      mgr.pollInput(0.51, seatYaw, xrRig);
      expect(mgr.getSnapYawOffset()).toBeCloseTo(-Math.PI / 8, 6);
      expect(onSnapTurn).toHaveBeenCalledTimes(3);

      // Negative / NaN delta is sanitized safely without corrupting cooldowns
      mgr.pollInput(-1, seatYaw, xrRig);
      mgr.pollInput(Number.NaN, seatYaw, xrRig);
      expect(mgr.getSnapYawOffset()).toBeCloseTo(-Math.PI / 8, 6);

      // 10 more left turns reach 202.5°, wrapping to -157.5°.
      for (let i = 0; i < 10; i++) {
        mgr.pollInput(0.51, seatYaw, xrRig);
      }
      expect(mgr.getSnapYawOffset()).toBeGreaterThanOrEqual(-Math.PI);
      expect(mgr.getSnapYawOffset()).toBeLessThanOrEqual(Math.PI);
      expect(mgr.getSnapYawOffset()).toBeCloseTo((-7 * Math.PI) / 8, 5);

      // Reset snap yaw (e.g., on seat change)
      mgr.resetSnapYaw();
      expect(mgr.getSnapYawOffset()).toBe(0);
    });

    it('moves with the left stick without changing seats, including two-axis controllers', async () => {
      const left: MockInputSource = {
        handedness: 'left', targetRayMode: 'tracked-pointer',
        gamepad: { axes: [-0.8, 0], buttons: makeSixButtons() },
      };
      const { mgr, xrRig, onPoint } = await enterActiveSession([left]);
      mgr.pollInput(.016, 0, xrRig);
      expect(mgr.movement.x).toBeLessThan(-.6);
      left.gamepad!.axes = [0, 0, 1, -1];
      mgr.pollInput(.5, 0, xrRig);
      expect(mgr.movement.y).toBeCloseTo(Math.SQRT1_2);
      expect(mgr.movement.length()).toBeCloseTo(1);
      left.gamepad!.axes = [.01, .1];
      mgr.pollInput(.5, 0, xrRig);
      expect(mgr.movement.length()).toBe(0);
      expect(onPoint).not.toHaveBeenCalled();
    });

    it('routes trigger to selection, A to menu, B to back, leaves grip alone and ignores held buttons', async () => {
      const source: MockInputSource = {handedness:'right',targetRayMode:'tracked-pointer',
        gamepad:{axes:[0,0,0,0],buttons:makeSixButtons()}};
      const {mgr,xrRig,onPoint,onMenu,onBack}=await enterActiveSession([source]);
      const press=(buttons:Record<number,boolean>)=>{
        source.gamepad!.buttons=makeSixButtons(buttons);
        mgr.pollInput(.016,0,xrRig);
        mgr.pollInput(.016,0,xrRig);
      };
      press({1:true});
      expect(onPoint).not.toHaveBeenCalled();
      expect(onMenu).not.toHaveBeenCalled();
      expect(onBack).not.toHaveBeenCalled();
      press({0:true});
      expect(onPoint).toHaveBeenCalledOnce();
      press({5:true});
      expect(onBack).toHaveBeenCalledOnce();
      press({4:true,0:true});
      expect(onMenu).toHaveBeenCalledOnce();
      expect(onPoint).toHaveBeenCalledOnce();
      press({});
      press({0:true});
      expect(onPoint).toHaveBeenCalledTimes(2);
    });

    it('preserves a single stick beside a tracked hand, transient pointing, gaze and an axis-free remote', async () => {
      const hand:MockInputSource={hand:{},handedness:'left',targetRayMode:'tracked-pointer',
        gamepad:{axes:[0,0,-1,-1],buttons:makeSixButtons({0:true,1:true,5:true})}};
      const right:MockInputSource={handedness:'right',targetRayMode:'tracked-pointer',
        gamepad:{axes:[0,0,0,-.85],buttons:makeSixButtons()}};
      const transient:MockInputSource={...right,targetRayMode:'transient-pointer'};
      const remote:MockInputSource={handedness:'left',targetRayMode:'tracked-pointer',gamepad:{buttons:makeSixButtons(),axes:[]}};
      const gaze:MockInputSource={...right,targetRayMode:'gaze'};
      const {mgr,xrRig,controllers,onPoint,onMenu,onBack,onSnapTurn}=await enterActiveSession(
        [hand,transient,gaze,remote,right]);
      mgr.pollInput(.017,0,xrRig);
      expect(mgr.layout.sticks).toBe('single');
      expect(mgr.movement.y).toBeCloseTo(.8);
      expect(mgr.movement.x).toBe(0);
      expect(mgr.lift).toBe(0);
      expect(onPoint).not.toHaveBeenCalled();
      expect(onMenu).not.toHaveBeenCalled();
      expect(onBack).not.toHaveBeenCalled();
      controllers[4].dispatchEvent({type:'connected',data:right as unknown as XRInputSource});
      expect(mgr.pointers[4].userData.inputSource).toBe(right);
      right.gamepad!.axes=[.86,0];
      mgr.pollInput(.02,0,xrRig);
      expect(onSnapTurn).toHaveBeenCalledOnce();
      controllers[0].dispatchEvent({type:'selectstart',data:hand as unknown as XRInputSource});
      expect(onPoint).toHaveBeenCalledOnce();
      mgr.dispose();
      expect(xrRig.children.length).toBe(0);
    });

    it('flies along a deliberate pitch on a lone device, keeping slight head movement level', async () => {
      const src:MockInputSource={handedness:'none',targetRayMode:'tracked-pointer',
        gamepad:{axes:[0,-1],buttons:[]}};
      const {mgr,xrRig}=await enterActiveSession([src]);
      mgr.pollInput(.016,0,xrRig,.13);
      expect(mgr.lift).toBe(0);
      expect(mgr.movement.y).toBe(1);
      const release = () => {
        src.gamepad!.axes=[0,0];
        mgr.pollInput(.016,0,xrRig,0);
        src.gamepad!.axes=[0,-1];
      };
      mgr.pollInput(.016,0,xrRig,Math.PI/5);
      expect(mgr.lift).toBe(0);
      release();
      mgr.pollInput(.016,0,xrRig,Math.PI/5);
      expect(mgr.lift).toBeCloseTo(.5);
      expect(Math.hypot(mgr.movement.y,mgr.lift)).toBeCloseTo(1);
      mgr.pollInput(.016,0,xrRig,-Math.PI/2);
      expect(mgr.lift).toBeCloseTo(.5);
      release();
      mgr.pollInput(.016,0,xrRig,-Math.PI/2);
      expect(mgr.lift).toBeCloseTo(-1);
      expect(mgr.movement.y).toBeCloseTo(0);
      src.gamepad!.axes=[0,.04];
      mgr.pollInput(.016,0,xrRig,1.2);
      expect(mgr.lift).toBe(0);
      mgr.pollInput(.016,0,xrRig);
      expect(mgr.movement.y).toBe(0);
      expect(mgr.layout.menu).toBe('select');
    });

    it('requires neutral if a hot swap changes a held command from lift to walk or back', async () => {
      const left:MockInputSource={handedness:'left',targetRayMode:'tracked-pointer',
        gamepad:{axes:[0,0],buttons:makeSixButtons()}};
      const right:MockInputSource={handedness:'right',targetRayMode:'tracked-pointer',
        gamepad:{axes:[0,-1],buttons:makeSixButtons()}};
      const {mgr,xrRig,mockSession}=await enterActiveSession([left,right]);
      mgr.pollInput(.017,0,xrRig);
      expect(mgr.lift).toBe(1);
      expect(mgr.layout.opener).toBe('A / X');
      expect(mgr.layout.backLabel).toBe('B / Y');
      mockSession.inputSources=[right];
      mgr.pollInput(.017,0,xrRig);
      expect(mgr.movement.y).toBe(0);
      expect(mgr.lift).toBe(0);
      expect(mgr.layout.opener).toBe('A');
      expect(mgr.layout.backLabel).toBe('B');
      right.gamepad!.axes=[0,0];
      mgr.pollInput(.017,0,xrRig);
      right.gamepad!.axes=[0,-1];
      mgr.pollInput(.017,0,xrRig);
      expect(mgr.movement.y).toBe(1);
      mockSession.inputSources=[right,left];
      mgr.pollInput(.017,0,xrRig);
      expect(mgr.movement.y).toBe(0);
      expect(mgr.lift).toBe(0);
      mockSession.inputSources=[left];
      mgr.pollInput(.017,0,xrRig);
      expect(mgr.layout.opener).toBe('X');
      expect(mgr.layout.backLabel).toBe('Y');
    });

    it('does not turn a held unlabelled strafe into a snap when one of two pads leaves', async () => {
      const anonymous:MockInputSource={handedness:'none',targetRayMode:'tracked-pointer',
        gamepad:{axes:[.92,0],buttons:makeSixButtons()}};
      const right:MockInputSource={...anonymous, handedness:'right', gamepad:{axes:[0,0],buttons:makeSixButtons()}};
      const {mgr,xrRig,mockSession,onSnapTurn}=await enterActiveSession([anonymous,right]);
      mgr.pollInput(.017,0,xrRig);
      expect(mgr.movement.x).toBeGreaterThan(.8);
      mockSession.inputSources=[anonymous];
      mgr.pollInput(.017,0,xrRig);
      expect(onSnapTurn).not.toHaveBeenCalled();
      expect(mgr.movement.x).toBe(0);
      anonymous.gamepad!.axes=[0,0];
      mgr.pollInput(.017,0,xrRig);
      anonymous.gamepad!.axes=[1,0];
      mgr.pollInput(.017,0,xrRig);
      expect(onSnapTurn).toHaveBeenCalledOnce();
    });

    it('drops hidden button edges and requires neutral after a system overlay', async () => {
      const src:MockInputSource={handedness:'right',targetRayMode:'tracked-pointer',
        gamepad:{axes:[0,-1],buttons:makeSixButtons()}};
      const {mgr,xrRig,mockSession,onPoint,controllers}=await enterActiveSession([src]);
      mgr.pollInput(.016,0,xrRig);
      expect(mgr.movement.y).toBe(1);
      mockSession.visibilityState='visible-blurred';
      src.gamepad!.buttons[0].pressed=true;
      controllers[0].dispatchEvent({type:'selectstart', data:{hand:{}} as XRInputSource});
      mgr.pollInput(.016,0,xrRig);
      expect(mgr.movement.y).toBe(0);
      mockSession.visibilityState='visible';
      mgr.pollInput(.016,0,xrRig);
      mgr.pollInput(.016,0,xrRig);
      expect(mgr.movement.y).toBe(0);
      expect(onPoint).not.toHaveBeenCalled();
      src.gamepad!.axes=[0,0];
      src.gamepad!.buttons[0].pressed=false;
      mgr.pollInput(.016,0,xrRig);
      src.gamepad!.axes=[0,-1];
      src.gamepad!.buttons[0].pressed=true;
      mgr.pollInput(.016,0,xrRig);
      expect(onPoint).toHaveBeenCalledOnce();
      expect(mgr.movement.y).toBe(1);
    });

    it('baselines late pads separately when hands resume first or an identity changes', async () => {
      const right:MockInputSource={handedness:'right',targetRayMode:'tracked-pointer',
        gamepad:{axes:[0,0],buttons:makeSixButtons()}};
      const hand:MockInputSource={hand:{},handedness:'left',targetRayMode:'tracked-pointer',gamepad:null};
      const {mgr,mockSession,xrRig,controllers,onSnapTurn,onPoint}=await enterActiveSession([right]);
      const sample=()=>mgr.pollInput(.016,0,xrRig);
      sample();
      mockSession.visibilityState='hidden';
      sample();
      mockSession.inputSources=[];
      mockSession.visibilityState='visible';
      sample();
      mockSession.inputSources=[hand];
      sample();
      controllers[0].dispatchEvent({ type:'selectstart', data:hand as unknown as XRInputSource });
      expect(onPoint).toHaveBeenCalledOnce();
      right.gamepad!.axes=[.72,-.68];
      right.gamepad!.buttons[0].pressed=true;
      mockSession.inputSources=[hand,{...right}];
      sample();
      sample();
      expect(mgr.movement.length()).toBe(0);
      expect(onPoint).toHaveBeenCalledOnce();
      expect(onSnapTurn).not.toHaveBeenCalled();
      right.gamepad!.axes=[0,0];
      right.gamepad!.buttons[0].pressed=false;
      sample();
      right.gamepad!.axes=[1,0];
      right.gamepad!.buttons[0].pressed=true;
      sample();
      expect(onSnapTurn).toHaveBeenCalledOnce();
      expect(onPoint).toHaveBeenCalledTimes(2);
    });

    it('keeps action edges with their own source across reordering, replacement and missing handedness', async () => {
      const a:MockInputSource={handedness:'none',targetRayMode:'tracked-pointer',
        gamepad:{axes:[0,-1],buttons:makeSixButtons({0:true})}};
      const b:MockInputSource={handedness:'none',targetRayMode:'tracked-pointer',
        gamepad:{axes:[0,0],buttons:makeSixButtons()}};
      const {mgr,xrRig,mockSession,onPoint}=await enterActiveSession([a,b]);
      const sample=()=>mgr.pollInput(.016,0,xrRig);
      sample();
      expect(onPoint).not.toHaveBeenCalled();
      a.gamepad!.buttons[0].pressed=false;
      sample();
      a.gamepad!.buttons[0].pressed=true;
      sample();
      mockSession.inputSources=[b,a];
      mgr.pollInput(.016,0,xrRig);
      expect(mgr.movement.y).toBe(1);
      expect(onPoint).toHaveBeenCalledOnce();
      mockSession.inputSources=[{...a},b];
      sample();
      expect(onPoint).toHaveBeenCalledOnce();
      expect(mgr.movement.length()).toBe(0);
      a.gamepad!.axes=[0,0];
      a.gamepad!.buttons[0].pressed=false;
      sample();
      a.gamepad!.axes=[0,-1];
      a.gamepad!.buttons[0].pressed=true;
      sample();
      expect(onPoint).toHaveBeenCalledTimes(2);
      expect(mgr.movement.y).toBe(1);
    });

    it('accepts pinch and simple select, ignores squeeze and does not double-trigger gamepads', async () => {
      const { mgr, controllers, onPoint, onMenu } = await enterActiveSession();

      // Hand-tracking pinch source: gamepad is null
      const handSource = {
        handedness: 'right',
        targetRayMode: 'tracked-pointer',
        gamepad: null,
      } as unknown as XRInputSource;

      controllers[0].dispatchEvent({ type: 'selectstart', data: handSource });
      expect(onPoint).toHaveBeenCalledTimes(1);
      expect(onPoint).toHaveBeenLastCalledWith(controllers[0],false);

      controllers[0].dispatchEvent({ type: 'squeezestart', data: handSource });
      expect(onMenu).not.toHaveBeenCalled();

      // Minimal controller with gamepad but zero buttons (no axes/buttons)
      const minimalSource = {
        handedness: 'none',
        targetRayMode: 'gaze',
        gamepad: { axes: [], buttons: [] },
      } as unknown as XRInputSource;

      controllers[1].dispatchEvent({ type: 'selectstart', data: minimalSource });
      expect(onPoint).toHaveBeenCalledTimes(2);
      expect(onPoint).toHaveBeenLastCalledWith(controllers[1],true);

      // Full Touch Plus controller WITH gamepad buttons -> selectstart/squeezestart ignored so pollInput does not double-fire
      const touchController = {
        handedness: 'right',
        targetRayMode: 'tracked-pointer',
        gamepad: { axes: [0, 0, 0, 0], buttons: makeSixButtons({ 0: true }) },
      } as unknown as XRInputSource;

      controllers[0].dispatchEvent({ type: 'selectstart', data: touchController });
      controllers[0].dispatchEvent({ type: 'squeezestart', data: touchController });
      expect(onPoint).toHaveBeenCalledTimes(2);
      expect(onMenu).not.toHaveBeenCalled();

      // Disposing unbinds listeners & detaches controllers
      mgr.dispose();
      controllers[0].dispatchEvent({ type: 'selectstart', data: handSource });
      expect(onPoint).toHaveBeenCalledTimes(2);
    });
  });
});
