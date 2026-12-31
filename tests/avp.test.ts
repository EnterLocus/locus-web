import { afterEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { WebXRManager } from 'three/src/renderers/webxr/WebXRManager.js';
import { WebXRSessionManager } from '../src/xr/WebXRSessionManager';

afterEach(() => vi.unstubAllGlobals());

// Stub only the browser's session, frame and GL surface. Run the real Three
// controller mapping, event forwarding and animation frame lifecycle.
async function headset() {
  vi.stubGlobal('XRWebGLLayer', class { framebufferWidth = 2048; framebufferHeight = 1024; });
  const local = {} as XRReferenceSpace;
  let frameCallback: XRFrameRequestCallback;
  const session = Object.assign(new EventTarget(), {
    inputSources: [] as XRInputSource[],
    visibilityState: 'visible',
    updateRenderState() {},
    requestReferenceSpace: async () => local,
    requestAnimationFrame: (callback: XRFrameRequestCallback) => { frameCallback = callback; return 1; },
    cancelAnimationFrame() {},
    async end() { session.dispatchEvent(new Event('end')); },
  });
  const source = (): XRInputSource => ({
    targetRayMode: 'transient-pointer', targetRaySpace: new EventTarget(), gripSpace: new EventTarget(),
    handedness: 'none', profiles: ['generic-transient-pointer'],
  });
  const pointer = source(), other = source();
  const pose = { x: 0.15, y: 1.2, z: -0.35, tracked: true, gaze: true };
  const gaze = new THREE.Matrix4().makeTranslation(0.01, 1.6, 0);
  const frame = {
    session,
    getViewerPose: () => null,
    getPose(space: XRSpace, ref: XRReferenceSpace) {
      if (ref !== local) throw new Error('Mismatched reference space');
      if (space === pointer.targetRaySpace || space === other.targetRaySpace) {
        return pose.gaze ? { transform: { matrix: gaze.elements } } : null;
      }
      return pose.tracked ? { transform: { position: pose } } : null;
    },
  } as unknown as XRFrame;
  const surface = {
    getPixelRatio: () => 1, setPixelRatio() {},
    getSize: (v: THREE.Vector2) => v.set(1024, 768), setSize() {},
    getRenderTarget: () => null, setRenderTarget() {},
  };
  const gl = { getContextAttributes: () => ({ xrCompatible: true }) };
  const xr = new WebXRManager(surface as unknown as THREE.WebGLRenderer, gl as unknown as WebGLRenderingContext);
  const rig = new THREE.Group();
  const start = vi.fn((_ray: THREE.XRTargetRaySpace, _position: THREE.Vector3) => true);
  const point = vi.fn(), menu = vi.fn(), release = vi.fn();
  const samples: number[][] = [];
  const manager = new WebXRSessionManager({ ...surface, xr }, new THREE.PerspectiveCamera(), {
    onPoint: point, onMenu: menu, onRequestPinch: start, onReleasePinch: release,
    onGripPose: p => samples.push(p.toArray()),
  }, { xrSystem: {
    isSessionSupported: async () => true,
    requestSession: async () => session as unknown as XRSession,
  } });
  manager.setupControllers(rig);
  xr.setAnimationLoop(() => manager.pollInput(1/90, 0, rig));
  await manager.probeSupport();
  expect(await manager.enterVR()).toBe(true);
  const fire = (name: string, inputSource = pointer) => {
    const added = name === 'add' ? [inputSource] : [];
    const removed = name === 'remove' ? [inputSource] : [];
    if (added.length) session.inputSources.push(inputSource);
    if (removed.length) session.inputSources = session.inputSources.filter(s => s !== inputSource);
    const event = new Event(added.length || removed.length ? 'inputsourceschange' : name);
    session.dispatchEvent(Object.assign(event, { inputSource, frame, added, removed }));
  };
  fire('add');
  return { fire, tick: () => frameCallback(0, frame), manager, rig, start, point, menu,
    release, samples, pose, gaze, other };
}

describe('visionOS transient input', () => {
  it('commits the pinch-down target once, even if the pointer moves before select', async () => {
    const h = await headset();
    h.start.mockReturnValue(false);
    h.fire('selectstart');
    expect(h.point).not.toHaveBeenCalled();
    h.gaze.makeTranslation(.4, 1.6, 0);
    h.tick();
    h.fire('select'); h.fire('selectend'); h.fire('remove');
    expect(h.point).toHaveBeenCalledTimes(1);
    const [ray, allowGaze] = h.point.mock.calls[0];
    expect(allowGaze).toBe(false); // A saved pinch ray never falls back to head direction.
    expect(ray.position.x).toBeCloseTo(.01);
    expect(h.release).not.toHaveBeenCalled();
    h.manager.dispose();
  });

  it('tracks a single grip in input space, including movement between XR frames', async () => {
    const h = await headset();
    h.fire('selectstart');
    h.fire('add', h.other);
    h.fire('selectstart', h.other);
    h.fire('select', h.other); h.fire('selectend', h.other); h.fire('remove', h.other);
    expect(h.start).toHaveBeenCalledTimes(1);
    expect(h.manager.layout.transientGrip).toBe(true);
    expect(h.release).not.toHaveBeenCalled();
    h.rig.position.set(5, 2, -6);
    h.rig.rotation.y = .8;
    h.pose.z = -.41; h.tick();
    h.pose.z = -.43; h.fire('select'); h.fire('selectend'); h.fire('remove');
    expect(h.samples).toEqual([[.15, 1.2, -.41], [.15, 1.2, -.43]]);
    expect(h.release.mock.calls).toEqual([[true]]);
    expect(h.point).not.toHaveBeenCalled();
    h.manager.dispose();
  });

  it('keeps gaze selection without grip tracking and never selects stale targets', async () => {
    const h = await headset();
    h.pose.tracked = false; h.fire('selectstart'); h.fire('selectend');
    expect(h.point).not.toHaveBeenCalled();
    h.fire('selectstart'); h.fire('select'); h.fire('selectend');
    expect(h.manager.layout.transient).toBe(true);
    expect(h.manager.layout.transientGrip).toBe(false);
    h.pose.gaze = false; h.fire('selectstart'); h.fire('selectend');
    expect(h.menu).not.toHaveBeenCalled();
    h.fire('selectstart'); h.fire('select'); h.fire('selectend');
    expect(h.start).not.toHaveBeenCalled();
    expect(h.point).toHaveBeenCalledTimes(1);
    expect(h.menu).toHaveBeenCalledTimes(1);
    h.manager.dispose();
  });

  it('does not send a non-finite target matrix to hit testing or movement', async () => {
    const h = await headset();
    h.gaze.elements.fill(Number.NaN);
    h.fire('selectstart'); h.fire('select'); h.fire('selectend');
    expect(h.start).not.toHaveBeenCalled();
    expect(h.point).not.toHaveBeenCalled();
    expect(h.menu).toHaveBeenCalledTimes(1);
    h.manager.dispose();
  });

  it.each(['selectend','remove','visibilitychange','tracking loss','end','dispose'])(
    'cancels a held pinch exactly once on %s', async reason => {
      const h = await headset();
      h.fire('selectstart');
      if (reason === 'tracking loss') { h.pose.tracked = false; h.tick(); }
      else if (reason === 'dispose') h.manager.dispose();
      else h.fire(reason);
      h.fire('select'); h.fire('selectend');
      expect(h.release.mock.calls).toEqual([[false]]);
      expect(h.point).not.toHaveBeenCalled();
      h.manager.dispose();
    },
  );

  it('commits a visionOS pinch even if inputsourceschange removes the pointer right after select, or selectstart arrives before add', async () => {
    const h = await headset();
    h.start.mockReturnValue(false);
    // 1. select -> remove -> selectend (common visionOS Safari ordering)
    h.fire('selectstart');
    h.fire('select');
    h.fire('remove');
    h.fire('selectend');
    expect(h.point).toHaveBeenCalledTimes(1);
    expect(h.point.mock.calls[0][1]).toBe(false);

    // 2. Brand-new transient source fires selectstart BEFORE inputsourceschange(add)
    h.fire('selectstart', h.other);
    h.fire('select', h.other);
    h.fire('selectend', h.other);
    expect(h.point).toHaveBeenCalledTimes(2);
    expect(h.point.mock.calls[1][0].position.x).toBeCloseTo(.01);
    h.manager.dispose();
  });
});
