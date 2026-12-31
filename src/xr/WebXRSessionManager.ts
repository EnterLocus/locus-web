import * as THREE from 'three';
import { InputLayout, buttons, controllerPad, isVisionOSBrowser, rayCount } from './InputLayout';
import { snapAngle, turnInterval } from '../core/Glide';
import { stick } from '../core/navigation';

export { isVisionOSBrowser } from './InputLayout';

/**
 * Quest 3 WebXR rendering presets aligned with `quest-vulkan-cost.md`:
 * - `smooth`: 0.78 scale + max FFR (1.00) for thermal headroom / heavy Rooms
 * - `balanced` (default): 0.90 scale + 0.80 FFR (compensating for WebGL2 4x MSAA projection layer)
 * - `detail`: 1.00 scale + 0.00 FFR for static inspection
 */
export type Quest3RenderPresetName = 'smooth' | 'balanced' | 'detail';

export interface WebXRRenderTuning {
  framebufferScaleFactor: number;
  foveation: number;
}

export const QUEST3_RENDER_PRESETS: Record<Quest3RenderPresetName, Readonly<WebXRRenderTuning>> = {
  smooth: { framebufferScaleFactor: 0.78, foveation: 1.0 },
  balanced: { framebufferScaleFactor: 0.9, foveation: 0.8 },
  detail: { framebufferScaleFactor: 1.0, foveation: 0.0 },
};

export interface WebXRInputConfig {
  /** Stick magnitude below this threshold is ignored (filters thumbstick drift). Default: 0.25 */
  stickDeadzone: number;
  /** Stick magnitude at or above this threshold triggers a snap turn. Default: 0.65 */
  stickActivationThreshold: number;
  /** Right thumbstick comfort snap-turn step in radians. Default: Math.PI / 8 (22.5 deg) */
  snapTurnRadians: number;
  /** Cooldown between right thumbstick snap turns in seconds. Default: 0.5 */
  snapTurnCooldownSec: number;
  /** Length of subtle spatial controller pointer ray in meters. Default: 2.5 */
  controllerRayLengthMeters: number;
  /** Ergonomic downward pitch compensation (rad) for Quest bare-hand tracked-pointer rays. Default: -0.21 (~-12°) */
  handRayPitchOffsetRad: number;
  /** Ergonomic downward pitch compensation (rad) for Apple Vision Pro hand-tracking rays. Default: -0.44 (~-25°) */
  avpHandRayPitchOffsetRad: number;
}

export const DEFAULT_WEBXR_INPUT_CONFIG: Readonly<WebXRInputConfig> = {
  stickDeadzone: 0.25,
  stickActivationThreshold: 0.65,
  snapTurnRadians: snapAngle,
  snapTurnCooldownSec: turnInterval,
  controllerRayLengthMeters: 2.5,
  handRayPitchOffsetRad: -0.21,
  avpHandRayPitchOffsetRad: -0.44,
};

export interface XRPoseSyncContext {
  active: boolean;
  referenceSpaceType: XRReferenceSpaceType;
  snapYawOffset: number;
}

export type XRPoseSyncCallback = (context: XRPoseSyncContext) => void;

export interface WebXRSessionCallbacks {
  onSupportChange?: (supported: boolean, active: boolean) => void;
  onSessionStart?: () => void;
  onSessionEnd?: () => void;
  onReferenceReset?: () => void;
  onError?: (message: string) => void;
  onBack?: () => void;
  onMenu?: () => void;
  onScroll?: (deltaY: number) => void;
  isMenuOpen?: () => boolean;
  /** The landing arc handles its own aiming. Draw straight rays only while pointing at the panel. */
  isPanelVisible?: () => boolean;
  /** True when the VR UI is backed by a native WebXR XRQuadLayer (already full-res, no foveation drop needed). */
  isPanelUsingQuadLayer?: () => boolean;
  /** True when `ray` currently points inside the visible menu surface (prefers that hand over resting hand). */
  isPointerOnPanel?: (ray: THREE.Object3D) => boolean;
  onPoint?: (ray: THREE.Object3D | null, allowGaze: boolean) => boolean;
  /** Live transient-pointer world ray during an AVP pinch-down (cleared on release/cancel). */
  onTransientRay?: (ray: THREE.Object3D | null) => void;
  /** Claim an open-space pinch. Returning false selects at the initial gaze ray. */
  onRequestPinch?: (ray: THREE.XRTargetRaySpace, grip: THREE.Vector3) => boolean;
  /** Grip is a reused position in XR reference space, independent of rig movement. */
  onGripPose?: (grip: THREE.Vector3) => void;
  onReleasePinch?: (commit: boolean) => void;
  onReset?: () => void;
  onSnapTurn?: (snapYawOffsetRad: number, totalRigYawRad: number) => void;
  /** Optional provider for the desktop/mobile DPR to restore on session end. */
  getDesktopPixelRatio?: () => number;
  /** Optional provider for viewport width/height to restore camera aspect & canvas size on session end. */
  getViewportSize?: () => { width: number; height: number };
}

/**
 * Minimal structural subset of `THREE.WebGLRenderer` needed by `WebXRSessionManager`.
 * `THREE.WebGLRenderer` satisfies this interface directly with no casts.
 */
export interface WebXRRendererLike {
  xr: {
    enabled: boolean;
    isPresenting?: boolean;
    setReferenceSpaceType: (type: XRReferenceSpaceType) => void;
    setFramebufferScaleFactor?: (value: number) => void;
    setFoveation?: (value: number) => void;
    setSession: (session: XRSession | null) => Promise<void>;
    getSession: () => XRSession | null;
    getReferenceSpace?: () => XRReferenceSpace | null;
    getFrame?: () => XRFrame | null;
    getController: (index: number) => THREE.XRTargetRaySpace;
  };
  getPixelRatio: () => number;
  setPixelRatio: (value: number) => void;
  getSize: (target: THREE.Vector2) => THREE.Vector2;
  setSize: (width: number, height: number, updateStyle?: boolean) => void;
}

export interface XRSystemLike {
  isSessionSupported: (mode: XRSessionMode) => Promise<boolean>;
  requestSession: (mode: XRSessionMode, options?: XRSessionInit) => Promise<XRSession>;
}

export interface WebXRSessionManagerOptions {
  preset?: Quest3RenderPresetName | WebXRRenderTuning;
  inputConfig?: Partial<WebXRInputConfig>;
  /** Optional injected XRSystem for deterministic testing; defaults to `navigator.xr`. */
  xrSystem?: XRSystemLike | null;
}

interface BoundControllerEntry {
  controller: THREE.XRTargetRaySpace;
  rayLine: THREE.Line;
  aimNode: THREE.Object3D;
  onConnected: (event: { data?: XRInputSource }) => void;
  onDisconnected: () => void;
  onSelectStart: (event: { data?: XRInputSource }) => void;
}

function isFeatureOrRefSpaceRejection(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const name = 'name' in err ? String((err as { name?: unknown }).name ?? '') : '';
  const msg = 'message' in err ? String((err as { message?: unknown }).message ?? '').toLowerCase() : '';
  if (name === 'NotSupportedError' || name === 'TypeError') return true;
  return (
    msg.includes('local-floor') ||
    msg.includes('reference space') ||
    msg.includes('feature') ||
    msg.includes('unsupported')
  );
}

function normalizeRadians(angle: number): number {
  let a = angle;
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

/**
 * Modular WebXR session lifecycle, Quest 3 rendering tier tuning, and zero-allocation
 * spatial input controller designed to drop cleanly into `LocusEngine`.
 */
export class WebXRSessionManager {
  private readonly renderer: WebXRRendererLike;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly callbacks: WebXRSessionCallbacks;
  private readonly injectedXR: XRSystemLike | null | undefined;
  private readonly inputConfig: WebXRInputConfig;
  private renderTuning: WebXRRenderTuning;

  private supported = false;
  private active = false;
  private suppressed = false;
  // A native overlay can suspend animation frames entirely. Ignore the
  // controls used to dismiss it, including a button still down on return.
  private readonly suspendInput = () => {
    this.releasePinch(false);
    this.layout.suspend();
    this.flightAim = undefined;
    this.suppressed = true;
    this.movement.set(0, 0);
    this.lift = 0;
  };

  private reference: XRReferenceSpace | null = null;
  private readonly resetReference = () => {
    this.suspendInput();
    this.callbacks.onReferenceReset?.();
  };

  private get acceptsEvents(): boolean {
    const state = this.session?.visibilityState;
    return this.active && !this.suppressed && (!state || state === 'visible');
  }
  private entering = false;
  private session: XRSession | null = null;
  private referenceSpaceType: XRReferenceSpaceType = 'local-floor';
  private activePoseSync: XRPoseSyncCallback | null = null;
  private activeEndHandler: (() => void) | null = null;

  // Snapshot of desktop camera & renderer state restored unconditionally on sessionend
  private savedPixelRatio = 1;
  private savedFov = 62;
  private savedAspect = 16 / 9;
  private savedZoom = 1;
  private readonly savedSize = new THREE.Vector2();

  // Controller ray visuals + bound listeners for leak-free disposal
  private attachedRig: THREE.Group | null = null;
  private rayGeometry: THREE.BufferGeometry | null = null;
  private rayMaterial: THREE.LineBasicMaterial | null = null;
  private readonly boundControllers: BoundControllerEntry[] = [];

  // A transient pointer's ray only represents the initial gaze at pinch-down.
  // Three updates that ray on the session event but omits the XRFrame when
  // forwarding the event. Read the separate grip pose on the same native event.
  private pinchSource: XRInputSource | null = null;
  private readonly pinchGrip = new THREE.Vector3();
  private pinchSelected = false;
  private pinchUse: 'move' | 'point' | 'menu' = 'move';
  private readonly pinchRay = new THREE.Object3D();
  private readonly tmpRayMat = new THREE.Matrix4();
  private readonly handPinched: boolean[] = Array.from({ length: rayCount }, () => false);
  private lastHandSelectAt = -Infinity;
  private activeFoveation = -1;
  private isAVPSession = false;

  private nowMs(): number {
    return typeof performance !== 'undefined' && typeof performance.now === 'function'
      ? performance.now()
      : Date.now();
  }

  /**
   * Finds the best visible tracked bare-hand `aimNode` currently pointing at the
   * visible VR menu (preferring matching handedness, then any hand on the panel).
   * Used on Apple Vision Pro where hand-tracking supplies the two aiming rays
   * while `transient-pointer` delivers the pinch event.
   */
  private resolveHandAimRay(handedness?: XRHandedness): THREE.Object3D | null {
    if (!this.callbacks.isPanelVisible?.()) return null;
    const isOnPanel = this.callbacks.isPointerOnPanel;
    let fallback: THREE.Object3D | null = null;
    for (let i = 0; i < this.boundControllers.length; i++) {
      const entry = this.boundControllers[i];
      const src = entry.controller.userData.inputSource as XRInputSource | undefined;
      if (!src || !this.isBareHandRay(src) || !this.layout.showPointer(src) || !entry.controller.visible) continue;
      const pitch = this.handRayPitchFor(src);
      entry.aimNode.rotation.x = pitch;
      entry.aimNode.visible = true;
      entry.aimNode.userData.inputSource = src;
      entry.aimNode.updateWorldMatrix(true, false);
      const onPanel = isOnPanel ? isOnPanel(entry.aimNode) : true;
      if (onPanel && handedness && handedness !== 'none' && src.handedness === handedness) {
        return entry.aimNode;
      }
      if (onPanel && !fallback) {
        fallback = entry.aimNode;
      }
    }
    return fallback;
  }

  private snapshotRay(ray: THREE.Object3D): THREE.Object3D {
    ray.updateWorldMatrix(true, false);
    ray.matrixWorld.decompose(this.pinchRay.position, this.pinchRay.quaternion, this.pinchRay.scale);
    this.pinchRay.visible = true;
    this.pinchRay.userData.inputSource = ray.userData.inputSource;
    this.pinchRay.updateMatrixWorld(true);
    return this.pinchRay;
  }

  private readGrip(source: XRInputSource, frame?: XRFrame | null): boolean {
    const space = this.renderer.xr.getReferenceSpace?.();
    if (!frame || !space) return false;
    if (source.gripSpace) {
      const p = frame.getPose(source.gripSpace, space)?.transform.position;
      if (p && Number.isFinite(p.x + p.y + p.z)) {
        this.pinchGrip.set(p.x, p.y, p.z);
        return true;
      }
    }
    // When hand-tracking is active on AVP, fall back to the tracked hand's wrist
    // joint if transient-pointer omits gripSpace so PinchGlide & menu summon stay reliable.
    const getJointPose = (frame as XRFrame & {
      getJointPose?: (joint: XRJointSpace, baseSpace: XRSpace) => XRJointPose | null;
    }).getJointPose;
    if (this.isAVPSession && typeof getJointPose === 'function') {
      const session = this.renderer.xr.getSession() ?? this.session;
      const sources = session?.inputSources;
      if (sources) {
        let fallbackHand: XRHand | null = null;
        for (let i = 0; i < sources.length; i++) {
          const s = sources[i];
          if (!s?.hand || s.targetRayMode !== 'tracked-pointer') continue;
          if (source.handedness && source.handedness !== 'none' && s.handedness === source.handedness) {
            fallbackHand = s.hand;
            break;
          }
          if (!fallbackHand) fallbackHand = s.hand;
        }
        const wrist = fallbackHand?.get('wrist');
        const wp = wrist ? getJointPose.call(frame, wrist, space)?.transform.position : null;
        if (wp && Number.isFinite(wp.x + wp.y + wp.z)) {
          this.pinchGrip.set(wp.x, wp.y, wp.z);
          return true;
        }
      }
    }
    return false;
  }

  /**
   * Resolves a transient-pointer target ray directly from `event.frame` (premultiplied
   * by `xrRig.matrixWorld`), with fallback to Three's connected controller object.
   * VisionOS Safari can deliver `selectstart` before Three's `inputsourceschange`
   * slot finishes connecting, so reading the frame pose directly ensures pinches
   * always capture the exact eye-gaze ray.
   */
  private readTargetRay(source: XRInputSource, frame?: XRFrame | null): THREE.Object3D | null {
    const space = this.renderer.xr.getReferenceSpace?.();
    const pose = source.targetRaySpace && frame && space
      ? frame.getPose(source.targetRaySpace, space)
      : null;
    if (pose && pose.transform?.matrix && Array.from(pose.transform.matrix).every(Number.isFinite)) {
      this.tmpRayMat.fromArray(pose.transform.matrix);
      if (this.attachedRig) {
        this.attachedRig.updateWorldMatrix(true, false);
        this.tmpRayMat.premultiply(this.attachedRig.matrixWorld);
      }
      this.tmpRayMat.decompose(this.pinchRay.position, this.pinchRay.quaternion, this.pinchRay.scale);
      this.pinchRay.visible = true;
      this.pinchRay.updateMatrixWorld(true);
      return this.pinchRay;
    }
    const ray = this.boundControllers.find(entry => entry.controller.userData.inputSource === source)?.controller;
    if (!ray?.visible || !ray.matrix.elements.every(Number.isFinite)) return null;
    ray.updateWorldMatrix(true, false);
    ray.matrixWorld.decompose(this.pinchRay.position, this.pinchRay.quaternion, this.pinchRay.scale);
    this.pinchRay.visible = true;
    this.pinchRay.updateMatrixWorld(true);
    return this.pinchRay;
  }

  private readonly beginPinch = (event: XRInputSourceEvent) => {
    const src = event.inputSource;
    if (src.targetRayMode !== 'transient-pointer' || !this.acceptsEvents || this.pinchSource) return;
    this.layout.transient = true;
    this.layout.transientGrip = this.readGrip(src, event.frame);
    const panelVisible = this.callbacks.isPanelVisible?.() ?? false;
    // Deduplicate against an XRHand joint-pinch click fired moments earlier for the same gesture.
    if (panelVisible && this.nowMs() - this.lastHandSelectAt < 350) return;
    const handAim = panelVisible ? this.resolveHandAimRay(src.handedness) : null;
    const resolvedRay = handAim ? this.snapshotRay(handAim) : this.readTargetRay(src, event.frame);
    const controllerRay = this.boundControllers.find(entry => entry.controller.userData.inputSource === src)?.controller;
    this.pinchSource = src;
    this.pinchSelected = false;
    if (!resolvedRay) {
      // A missing gaze ray may summon controls but never select a card.
      this.pinchUse = 'menu';
    } else if (
      !handAim &&
      this.callbacks.onRequestPinch &&
      this.layout.transientGrip &&
      this.callbacks.onRequestPinch((controllerRay ?? resolvedRay) as THREE.XRTargetRaySpace, this.pinchGrip)
    ) {
      this.pinchUse = 'move';
    } else {
      // Freeze the targeted ray at pinch-down (either the pitched hand ray when
      // aiming at the panel, or WebKit's gaze ray otherwise) so finger-closing
      // movement cannot pull the selection off the button before commit.
      this.pinchUse = 'point';
      if (!handAim) this.callbacks.onTransientRay?.(this.pinchRay);
    }
  };

  private readonly selectPinch = (event: XRInputSourceEvent) => {
    if (event.inputSource !== this.pinchSource || !this.acceptsEvents) return;
    // A short push can start and finish between animation frames.
    if (this.pinchUse === 'move' && this.readGrip(event.inputSource, event.frame)) this.callbacks.onGripPose?.(this.pinchGrip);
    this.pinchSelected = true;
    // Commit UI clicks directly on `select` so visionOS never drops a click if
    // `inputsourceschange(removed)` or `selectend` arrives in an unusual order.
    if (this.pinchUse === 'point') {
      this.releasePinch(true);
    }
  };

  private readonly endPinch = (event: XRInputSourceEvent) => {
    // A cancelled gesture delivers selectend without a preceding select.
    if (event.inputSource === this.pinchSource) this.releasePinch(this.pinchSelected && this.acceptsEvents);
  };

  private readonly sourcesChanged = (event: XRInputSourcesChangeEvent) => {
    // On visionOS Safari, `inputsourceschange` (removed) can arrive after `select`
    // and before `selectend`. Preserve a committed `select` instead of dropping it.
    if (this.pinchSource && event.removed.includes(this.pinchSource)) {
      this.releasePinch(this.pinchSelected && this.acceptsEvents);
    }
  };

  private releasePinch(commit: boolean) {
    if (!this.pinchSource) return;
    const use = this.pinchUse;
    this.pinchSource = null;
    this.pinchSelected = false;
    if (use === 'point') this.callbacks.onTransientRay?.(null);
    if (use === 'move') this.callbacks.onReleasePinch?.(commit);
    else if (commit && use === 'point') {
      this.lastHandSelectAt = this.nowMs();
      this.callbacks.onPoint?.(this.pinchRay, false);
    } else if (commit && !this.callbacks.isMenuOpen?.()) this.callbacks.onMenu?.();
  }

  private detachInputs(session: XRSession) {
    this.reference?.removeEventListener?.('reset', this.resetReference);
    this.reference = null;
    session.removeEventListener('selectstart', this.beginPinch);
    session.removeEventListener('select', this.selectPinch);
    session.removeEventListener('selectend', this.endPinch);
    session.removeEventListener('inputsourceschange', this.sourcesChanged);
    this.releasePinch(false);
  }

  readonly layout = new InputLayout();
  private snapYawOffset = 0;
  private rightStickCooldown = 0;
  readonly movement = new THREE.Vector2();
  lift = 0;
  private flightAim: number | undefined;

  get pointers(): THREE.Object3D[] {
    return this.boundControllers.map(entry => entry.aimNode);
  }

  private isBareHandRay(src?: XRInputSource): boolean {
    return Boolean(src?.hand && src.targetRayMode === 'tracked-pointer' && !controllerPad(src));
  }

  private handRayPitchFor(src?: XRInputSource): number {
    if (!this.isBareHandRay(src)) return 0;
    return this.layout.isAVP
      ? this.inputConfig.avpHandRayPitchOffsetRad
      : this.inputConfig.handRayPitchOffsetRad;
  }

  constructor(
    renderer: WebXRRendererLike,
    camera: THREE.PerspectiveCamera,
    callbacks: WebXRSessionCallbacks = {},
    options: WebXRSessionManagerOptions = {},
  ) {
    this.renderer = renderer;
    this.camera = camera;
    this.callbacks = callbacks;
    this.injectedXR = options.xrSystem;
    this.inputConfig = {
      ...DEFAULT_WEBXR_INPUT_CONFIG,
      ...options.inputConfig,
    };

    const preset = options.preset ?? 'balanced';
    this.renderTuning =
      typeof preset === 'string'
        ? { ...QUEST3_RENDER_PRESETS[preset] }
        : {
            framebufferScaleFactor: preset.framebufferScaleFactor,
            foveation: preset.foveation,
          };

    this.renderer.xr.enabled = true;
    this.renderer.xr.setReferenceSpaceType('local-floor');
  }

  public isSupported(): boolean {
    return this.supported;
  }

  public isActive(): boolean {
    return this.active;
  }

  public getSession(): XRSession | null {
    return this.session;
  }

  public getReferenceSpaceType(): XRReferenceSpaceType {
    return this.referenceSpaceType;
  }

  public snap(direction: number, seatYaw: number, xrRig: THREE.Group): void {
    if (!direction || !this.acceptsEvents || this.rightStickCooldown > 1e-6 || this.callbacks.isMenuOpen?.()) return;
    this.rightStickCooldown = this.inputConfig.snapTurnCooldownSec;
    this.snapYawOffset = normalizeRadians(this.snapYawOffset - Math.sign(direction) * this.inputConfig.snapTurnRadians);
    xrRig.rotation.y = seatYaw + this.snapYawOffset;
    this.callbacks.onSnapTurn?.(this.snapYawOffset, xrRig.rotation.y);
  }

  public getSnapYawOffset(): number {
    return this.snapYawOffset;
  }

  public resetSnapYaw(offset = 0): void {
    this.snapYawOffset = normalizeRadians(offset);
  }

  public getRenderTuning(): Readonly<WebXRRenderTuning> {
    return this.renderTuning;
  }

  public setRenderPreset(preset: Quest3RenderPresetName | WebXRRenderTuning): void {
    this.renderTuning =
      typeof preset === 'string'
        ? { ...QUEST3_RENDER_PRESETS[preset] }
        : {
            framebufferScaleFactor: preset.framebufferScaleFactor,
            foveation: preset.foveation,
          };
    if (this.active && typeof this.renderer.xr.setFoveation === 'function') {
      this.renderer.xr.setFoveation(this.renderTuning.foveation);
    }
  }

  /**
   * Probes `navigator.xr.isSessionSupported('immersive-vr')` safely without throwing.
   */
  public async probeSupport(): Promise<boolean> {
    let supported = false;
    try {
      const xr = this.resolveXRSystem();
      if (xr && typeof xr.isSessionSupported === 'function') {
        supported = Boolean(await xr.isSessionSupported('immersive-vr'));
      }
    } catch { /* An explicit user action can still retry. */ }
    if (this.active || this.entering) return this.supported;
    this.supported = supported;
    this.callbacks.onSupportChange?.(this.supported, this.active);
    return this.supported;
  }

  /**
   * Attaches subtle controller pointer rays and `selectstart` handlers to `xrRig`.
   * Works seamlessly for both Touch Plus controllers and hand-tracking pinch / minimal 3DoF pointers
   * (without double-triggering when a controller also exposes standard gamepad buttons).
   */
  public setupControllers(xrRig: THREE.Group): void {
    if (this.boundControllers.length > 0) {
      if (this.attachedRig === xrRig) return;
      this.teardownControllers();
    }

    this.attachedRig = xrRig;
    this.rayGeometry = new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0, 0, -this.inputConfig.controllerRayLengthMeters),
    ]);
    this.rayMaterial = new THREE.LineBasicMaterial({
      color: 0xeef4ff,
      transparent: true,
      opacity: 0.48,
      depthWrite: false,
    });

    for (let i = 0; i < rayCount; i++) {
      const controller = this.renderer.xr.getController(i);
      const rayLine = new THREE.Line(this.rayGeometry, this.rayMaterial);
      rayLine.name = `LocusXRControllerRay_${i}`;
      rayLine.visible = false;
      rayLine.renderOrder = 10;
      controller.add(rayLine);

      const aimNode = new THREE.Object3D();
      aimNode.name = `LocusXRAimNode_${i}`;
      aimNode.visible = controller.visible;
      controller.add(aimNode);

      const onConnected = (event: { data?: XRInputSource }) => {
        const src = event.data;
        controller.userData.inputSource = src;
        aimNode.userData.inputSource = src;
        aimNode.visible = controller.visible;
        rayLine.visible = false;
        const pitch = this.handRayPitchFor(src);
        rayLine.rotation.x = pitch;
        aimNode.rotation.x = pitch;
      };
      const onDisconnected = () => {
        delete controller.userData.inputSource;
        delete aimNode.userData.inputSource;
        aimNode.visible = false;
        rayLine.visible = false;
        rayLine.rotation.x = 0;
        aimNode.rotation.x = 0;
        this.handPinched[i] = false;
      };
      const onSelectStart = (event: { data?: XRInputSource }) => {
        if (!this.acceptsEvents) return;
        const src = event?.data;
        if (src?.targetRayMode === 'transient-pointer') return;
        // Full controllers with gamepad buttons are handled on rising-edge in pollInput() to avoid double triggers;
        // hand-tracking pinch & minimal controllers without gamepad buttons trigger cleanly here.
        if (!controllerPad(src)?.buttons.length) {
          if (this.isBareHandRay(src)) {
            if (this.nowMs() - this.lastHandSelectAt < 350) return;
            const pitch = this.handRayPitchFor(src);
            aimNode.userData.inputSource = src;
            aimNode.visible = controller.visible;
            aimNode.rotation.x = pitch;
            this.lastHandSelectAt = this.nowMs();
            this.callbacks.onPoint?.(aimNode, false);
          } else {
            this.callbacks.onPoint?.(controller, src?.targetRayMode === 'gaze');
          }
        }
      };

      controller.addEventListener('connected', onConnected);
      controller.addEventListener('disconnected', onDisconnected);
      controller.addEventListener('selectstart', onSelectStart);

      xrRig.add(controller);
      this.boundControllers.push({
        controller,
        rayLine,
        aimNode,
        onConnected,
        onDisconnected,
        onSelectStart,
      });
    }
  }

  /**
   * Requests an `immersive-vr` WebXR session with `local-floor` preference (gracefully falling back
   * if optional/floor features are rejected), applies Quest 3 Balanced rendering parameters, and
   * registers a guaranteed `sessionend` recovery handler.
   */
  public async enterVR(onPoseSync?: XRPoseSyncCallback, desktopXR = false): Promise<boolean> {
    const xr = this.resolveXRSystem();
    if (!xr || this.active || this.entering) {
      return false;
    }

    this.entering = true;
    let session: XRSession | null = null;
    let endHandlerAttached = false;
    let recovered = false;

    try {
      // Preserve the click's transient activation. Request hand-tracking and
      // WebXR layers (for native-sharp XRQuadLayer UI on Quest) as optional features.
      const avp = isVisionOSBrowser(undefined, undefined, undefined, Boolean(xr));
      const fallbackOptional = ['local-floor', 'bounded-floor', 'hand-tracking', 'layers'];
      session = desktopXR || !this.supported
        ? await xr.requestSession('immersive-vr', {
            optionalFeatures: fallbackOptional,
          })
        : await this.requestSessionWithFallback(xr);

      // Snapshot desktop renderer & camera projection BEFORE WebXR mutates them
      this.savedPixelRatio = this.renderer.getPixelRatio();
      this.renderer.getSize(this.savedSize);
      this.savedFov = this.camera.fov;
      this.savedAspect = this.camera.aspect;
      this.savedZoom = this.camera.zoom;

      // Apply rendering preset BEFORE setSession so XRWebGLLayer / XRProjectionLayer honor framebufferScaleFactor.
      // On Apple Vision Pro Safari, native per-eye resolution (~3660×3200 with 4× MSAA) is much
      // larger than Quest 3; cap initial stereo scale and maximize foveation so fast head turns
      // stay within WebKit's GPU memory & frame-watchdog budget.
      const effectiveScale = avp
        ? Math.min(
            this.renderTuning.framebufferScaleFactor,
            this.renderTuning.framebufferScaleFactor >= 0.99
              ? 0.92
              : this.renderTuning.framebufferScaleFactor <= 0.8
                ? 0.74
                : 0.84,
          )
        : this.renderTuning.framebufferScaleFactor;
      const effectiveFoveation = avp ? 1.0 : this.renderTuning.foveation;
      if (typeof this.renderer.xr.setFramebufferScaleFactor === 'function') {
        this.renderer.xr.setFramebufferScaleFactor(effectiveScale);
      }
      if (typeof this.renderer.xr.setFoveation === 'function') {
        this.renderer.xr.setFoveation(effectiveFoveation);
        this.activeFoveation = effectiveFoveation;
      }

      this.activePoseSync = onPoseSync ?? null;

      const handleSessionEnd = () => {
        if (recovered) return;
        recovered = true;
        if (session) {
          this.detachInputs(session);
          session.removeEventListener('visibilitychange', this.suspendInput);
          session.removeEventListener('end', handleSessionEnd);
        }
        this.activeEndHandler = null;
        this.recoverFromSessionEnd();
      };
      this.activeEndHandler = handleSessionEnd;
      session.addEventListener('visibilitychange', this.suspendInput);
      session.addEventListener('end', handleSessionEnd);
      endHandlerAttached = true;

      // Bind session to Three.js WebXRManager, falling back from 'local-floor' to 'local' if needed
      this.referenceSpaceType = 'local-floor';
      this.renderer.xr.setReferenceSpaceType('local-floor');
      try {
        await this.renderer.xr.setSession(session);
      } catch (refErr) {
        if (!isFeatureOrRefSpaceRejection(refErr)) {
          throw refErr;
        }
        this.referenceSpaceType = 'local';
        this.renderer.xr.setReferenceSpaceType('local');
        await this.renderer.xr.setSession(session);
      }

      if (recovered) return false;
      this.reference = this.renderer.xr.getReferenceSpace?.() ?? null;
      this.reference?.addEventListener?.('reset', this.resetReference);

      // Re-apply foveation after layer creation so active XRProjectionLayer/XRWebGLLayer receives it
      if (typeof this.renderer.xr.setFoveation === 'function') {
        this.renderer.xr.setFoveation(effectiveFoveation);
        this.activeFoveation = effectiveFoveation;
      }
      // Raise XR near plane to 12 cm to double outdoor depth precision and prevent window Z-fighting
      try {
        session.updateRenderState?.({ depthNear: 0.12, depthFar: 2200 });
      } catch {
        // Optional when runtime restricts depthNear/depthFar updates.
      }

      this.session = session;
      this.supported = true;
      this.active = true;
      this.snapYawOffset = 0;
      this.resetInputState();
      this.isAVPSession = avp;
      this.activeFoveation = effectiveFoveation;

      // Register after Three's setSession so the target ray already reflects
      // this event, even when the source appeared between animation frames.
      session.addEventListener('selectstart', this.beginPinch);
      session.addEventListener('select', this.selectPinch);
      session.addEventListener('selectend', this.endPinch);
      session.addEventListener('inputsourceschange', this.sourcesChanged);

      this.callbacks.onSessionStart?.();
      this.activePoseSync?.({
        active: true,
        referenceSpaceType: this.referenceSpaceType,
        snapYawOffset: this.snapYawOffset,
      });
      this.callbacks.onSupportChange?.(this.supported, true);
      return true;
    } catch (err) {
      if (session && endHandlerAttached && this.activeEndHandler) {
        this.detachInputs(session);
        session.removeEventListener('visibilitychange', this.suspendInput);
        session.removeEventListener('end', this.activeEndHandler);
        this.activeEndHandler = null;
      }
      if (session) {
        try {
          await session.end();
        } catch {
          // Ignore secondary errors while tearing down a failed session
        }
      }
      this.active = false;
      this.session = null;
      this.activePoseSync = null;
      this.snapYawOffset = 0;
      this.resetInputState();
      // Permission and missing-device failures occur before the desktop
      // snapshot. Restoring stale values here would jump a zoomed camera.
      if (session) this.restoreDesktopCameraAndRenderer();

      const missing = !session && err instanceof Error && err.name === 'NotSupportedError';
      if (missing) this.supported = false;
      const msg = missing
        ? (desktopXR ? 'Connect a headset in SteamVR or your OpenXR runtime, then try VR again.'
          : 'WebXR headset not detected')
        : err instanceof Error && (err.name === 'SecurityError' || err.name === 'NotAllowedError')
          ? 'Allow VR access in this browser, then try again.'
          : err instanceof Error ? err.message : 'Unable to start WebXR session';
      this.callbacks.onSupportChange?.(this.supported, false);
      this.callbacks.onError?.(msg);
      return false;
    } finally {
      this.entering = false;
    }
  }

  /**
   * Polls WebXR controller thumbsticks and buttons with ZERO per-frame heap allocations.
   *
   * Controls:
   * - Right thumbstick X (or single controller): 22.5° comfort snap-turn with deadzone & cooldown
   * - Left thumbstick: analogue travel. Right vertical: altitude in Flight.
   * - Trigger selects a target or summons controls. Grip is intentionally unbound.
   * - A / X toggles the menu. B / Y navigates back. Only a visible card
   *   can change places. Button edges never carry a destination.
   */
  public pollInput(delta: number, currentSeatYaw: number, xrRig: THREE.Group, flightPitch?: number): void {
    this.movement.set(0, 0);
    this.lift = 0;
    if (!this.active) return;
    const session = this.renderer.xr.getSession() ?? this.session;
    if (!session || !session.inputSources || (session.visibilityState && session.visibilityState !== 'visible')) {
      this.suspendInput();
      return;
    }

    const dt = Number.isFinite(delta) && delta > 0 ? delta : 0;
    if (this.rightStickCooldown > 0) {
      this.rightStickCooldown = dt + 1e-6 >= this.rightStickCooldown ? 0 : this.rightStickCooldown - dt;
    }
    const {layout}=this;
    const inMenu = this.callbacks.isMenuOpen?.() ?? false;
    const deadzone = this.inputConfig.stickDeadzone;
    const threshold = this.inputConfig.stickActivationThreshold;
    layout.read(session.inputSources,deadzone);
    if (this.suppressed) {
      layout.hold(deadzone);
      this.suppressed = false;
      return;
    }

    if (this.pinchSource && this.pinchUse === 'move') {
      if (!inMenu && this.readGrip(this.pinchSource, this.renderer.xr.getFrame?.())) {
        this.callbacks.onGripPose?.(this.pinchGrip);
      } else {
        if (!inMenu) this.layout.transientGrip = false;
        this.releasePinch(false);
      }
    }

    let aiming = false;
    let pause = inMenu;
    const hasLeft = layout.hasLeft;
    for (let i = 0; i < layout.pads.length; i++) {
      const pad = layout.pads[i], src = pad.source;
      if (!src || !pad.down) continue;
      const isRightPaired = hasLeft && src.handedness === 'right';
      if ((pad.down & buttons.systemMenu) || (!isRightPaired && (pad.down & buttons.menu))) {
        this.callbacks.onMenu?.();
        pause = true;
        break;
      }
      if (!pause && (pad.down & buttons.stick)) {
        this.callbacks.onReset?.();
        pause = true;
      }
      if ((pad.down & buttons.trigger) && !(pad.buttons & (isRightPaired ? buttons.systemMenu : buttons.menu))) {
        let ray: THREE.Object3D | null = null;
        for (let k = 0; k < this.boundControllers.length; k++) {
          const c = this.boundControllers[k].controller;
          if (c.userData.inputSource === src) { ray = c; break; }
        }
        if (this.callbacks.onPoint?.(ray, false)) pause = true;
        break;
      }
      if ((pad.down & buttons.secondary) && (!isRightPaired || inMenu)) {
        this.callbacks.onBack?.();
        pause = true;
        break;
      }
    }

    const menuNowOpen = this.callbacks.isMenuOpen?.() ?? false;
    if (pause || menuNowOpen) {
      // Do not carry a held stick or lift button from the panel into the new pose.
      layout.hold(deadzone);
      if (inMenu && menuNowOpen && dt > 0) {
        const wy = layout.walk ? layout.walk.y : 0;
        const ty = layout.turn && layout.turn !== layout.walk ? layout.turn.y : 0;
        const scrollY = Math.abs(wy) >= Math.abs(ty) ? wy : ty;
        if (Math.abs(scrollY) > deadzone) {
          this.callbacks.onScroll?.(scrollY * dt * 620);
        }
      }
    } else {
      const { walk, turn } = layout;
      if (walk && !walk.locked) {
        stick(this.movement, walk === turn ? 0 : walk.x, -walk.y, deadzone);
        if (flightPitch !== undefined && layout.sticks !== 'paired' && this.movement.y !== 0) {
          // Keep the initial inclination until release, so looking around
          // cannot suddenly send the wearer into the floor or a ceiling.
          aiming = true;
          const pitch = this.flightAim ??= flightPitch;
          const v = Math.sign(pitch) * THREE.MathUtils.smoothstep(Math.abs(pitch), Math.PI / 15, Math.PI / 3);
          this.lift = this.movement.y * v;
          this.movement.y *= Math.sqrt(1 - v * v);
        }
      }
      if (turn && !turn.locked) {
        if (turn !== walk && Math.abs(turn.y) > deadzone && Math.abs(turn.x) < threshold) {
          this.lift = -Math.sign(turn.y) * (Math.abs(turn.y) - deadzone) / (1 - deadzone);
        }
        if (Math.abs(turn.x) >= threshold) this.snap(turn.x, currentSeatYaw, xrRig);
      }
      // Quest Unity (ComfortTravelInput.cs) altitude: Right B (buttons[5]) = Rise (+1),
      // Right A (buttons[4]) = Lower (-1) when paired with a left controller.
      if (hasLeft) {
        const rightPad = layout.rightPad;
        if (rightPad && !rightPad.liftLocked) {
          const rightB = Boolean(rightPad.buttons & buttons.secondary);
          const rightA = Boolean(rightPad.buttons & buttons.menu);
          if (rightB || rightA) {
            this.lift = rightB === rightA ? 0 : rightB ? 1 : -1;
          }
        }
      }
    }

    if (!aiming) this.flightAim = undefined;

    // Read after the press callbacks so no ray is left across the scene on close.
    const showRays = this.callbacks.isPanelVisible?.() ?? false;

    // On Quest, disable fixed foveation while the floating UI is rendered via
    // the fallback WebGL quad; skip the foveation drop when XRQuadLayer handles UI natively.
    if (!this.isAVPSession && typeof this.renderer.xr.setFoveation === 'function') {
      const needsSharpEyeBuffer = showRays && !(this.callbacks.isPanelUsingQuadLayer?.() ?? false);
      const targetFoveation = needsSharpEyeBuffer ? 0 : this.renderTuning.foveation;
      if (Math.abs(targetFoveation - this.activeFoveation) > 0.01) {
        this.renderer.xr.setFoveation(targetFoveation);
        this.activeFoveation = targetFoveation;
      }
    }

    const frame = this.renderer.xr.getFrame?.() ?? null;
    const space = this.renderer.xr.getReferenceSpace?.() ?? null;
    const getJointPose = (frame as (XRFrame & {
      getJointPose?: (joint: XRJointSpace, baseSpace: XRSpace) => XRJointPose | null;
    }) | null)?.getJointPose;

    for (let i = 0; i < this.boundControllers.length; i++) {
      const entry = this.boundControllers[i];
      const src = entry.controller.userData.inputSource as XRInputSource | undefined;
      const pitch = this.handRayPitchFor(src);
      entry.rayLine.rotation.x = pitch;
      entry.aimNode.rotation.x = pitch;
      entry.aimNode.visible = entry.controller.visible;
      entry.aimNode.userData.inputSource = src;
      entry.rayLine.visible = showRays && layout.showPointer(src);

      // Apple Vision Pro hand-tracking sources expose XRHand joints without
      // firing controller `selectstart`. Detect crisp thumb-to-index pinches
      // directly (deduplicated with `transient-pointer`) so aiming either hand
      // ray at a button and pinching always clicks reliably.
      if (
        this.isAVPSession &&
        showRays &&
        src &&
        this.isBareHandRay(src) &&
        entry.controller.visible &&
        layout.showPointer(src) &&
        src.hand &&
        frame &&
        space &&
        typeof getJointPose === 'function'
      ) {
        const thumb = src.hand.get('thumb-tip');
        const index = src.hand.get('index-finger-tip');
        const tp = thumb ? getJointPose.call(frame, thumb, space)?.transform.position : null;
        const ip = index ? getJointPose.call(frame, index, space)?.transform.position : null;
        if (tp && ip) {
          const dist = Math.hypot(tp.x - ip.x, tp.y - ip.y, tp.z - ip.z);
          if (!this.handPinched[i] && dist < 0.017) {
            this.handPinched[i] = true;
            const now = this.nowMs();
            if (
              !this.pinchSource &&
              now - this.lastHandSelectAt >= 350 &&
              (this.callbacks.isPointerOnPanel?.(entry.aimNode) ?? true)
            ) {
              this.lastHandSelectAt = now;
              this.callbacks.onPoint?.(entry.aimNode, false);
            }
          } else if (this.handPinched[i] && dist > 0.032) {
            this.handPinched[i] = false;
          }
        }
      } else {
        this.handPinched[i] = false;
      }
    }

  }

  public async exitVR(): Promise<void> {
    const activeSession = this.session ?? this.renderer.xr.getSession();
    if (!activeSession) return;
    await activeSession.end();
  }

  public dispose(): void {
    const activeSession = this.session;
    if (activeSession) {
      this.detachInputs(activeSession);
      if (this.activeEndHandler) {
        activeSession.removeEventListener('visibilitychange', this.suspendInput);
        activeSession.removeEventListener('end', this.activeEndHandler);
        this.activeEndHandler = null;
      }
      void activeSession.end().catch(() => {});
    }
    this.active = false;
    this.session = null;
    this.activePoseSync = null;
    this.snapYawOffset = 0;
    this.resetInputState();
    this.teardownControllers();
  }

  private resolveXRSystem(): XRSystemLike | null {
    if (this.injectedXR !== undefined) {
      return this.injectedXR;
    }
    if (typeof navigator !== 'undefined' && 'xr' in navigator && navigator.xr) {
      return navigator.xr as unknown as XRSystemLike;
    }
    return null;
  }

  private async requestSessionWithFallback(xr: XRSystemLike): Promise<XRSession> {
    try {
      return await xr.requestSession('immersive-vr', {
        requiredFeatures: ['local-floor'],
        optionalFeatures: ['bounded-floor', 'hand-tracking', 'layers'],
      });
    } catch (firstErr) {
      if (!isFeatureOrRefSpaceRejection(firstErr)) {
        throw firstErr;
      }
      // Graceful fallback when 'local-floor' or optional features cannot be guaranteed as required
      try {
        return await xr.requestSession('immersive-vr', {
          optionalFeatures: ['local-floor', 'bounded-floor', 'hand-tracking', 'layers'],
        });
      } catch (secondErr) {
        if (!isFeatureOrRefSpaceRejection(secondErr)) {
          throw secondErr;
        }
        return await xr.requestSession('immersive-vr');
      }
    }
  }

  private recoverFromSessionEnd(): void {
    this.active = false;
    this.session = null;
    this.snapYawOffset = 0;
    this.resetInputState();

    for (let i = 0; i < this.boundControllers.length; i++) {
      const entry = this.boundControllers[i];
      entry.rayLine.visible = false;
      entry.rayLine.rotation.x = 0;
      entry.aimNode.rotation.x = 0;
      entry.aimNode.visible = false;
    }

    this.restoreDesktopCameraAndRenderer();

    const poseSync = this.activePoseSync;
    this.activePoseSync = null;
    poseSync?.({
      active: false,
      referenceSpaceType: this.referenceSpaceType,
      snapYawOffset: 0,
    });
    this.callbacks.onSessionEnd?.();
    this.callbacks.onSupportChange?.(this.supported, false);
  }

  private restoreDesktopCameraAndRenderer(): void {
    const targetDpr = this.callbacks.getDesktopPixelRatio?.() ?? this.savedPixelRatio;
    if (targetDpr > 0) {
      this.renderer.setPixelRatio(targetDpr);
    }

    const viewport = this.callbacks.getViewportSize?.();
    const width = viewport?.width ?? this.savedSize.x;
    const height = viewport?.height ?? this.savedSize.y;
    if (width > 0 && height > 0) {
      this.renderer.setSize(width, height, false);
      this.camera.aspect = width / height;
    } else {
      this.camera.aspect = this.savedAspect;
    }

    this.camera.fov = this.savedFov;
    this.camera.zoom = this.savedZoom;
    this.camera.updateProjectionMatrix();
  }

  private resetInputState(): void {
    this.suppressed = false;
    this.rightStickCooldown = 0;
    this.movement.set(0, 0);
    this.lift = 0;
    this.layout.reset();
    this.flightAim = undefined;
    this.handPinched.fill(false);
    this.lastHandSelectAt = -Infinity;
    this.activeFoveation = -1;
    this.isAVPSession = false;
  }

  private teardownControllers(): void {
    for (let i = 0; i < this.boundControllers.length; i++) {
      const entry = this.boundControllers[i];
      entry.controller.removeEventListener('connected', entry.onConnected);
      entry.controller.removeEventListener('disconnected', entry.onDisconnected);
      entry.controller.removeEventListener('selectstart', entry.onSelectStart);
      entry.controller.remove(entry.rayLine);
      entry.controller.remove(entry.aimNode);
      if (this.attachedRig) {
        this.attachedRig.remove(entry.controller);
      }
    }
    this.boundControllers.length = 0;
    this.attachedRig = null;

    if (this.rayGeometry) {
      this.rayGeometry.dispose();
      this.rayGeometry = null;
    }
    if (this.rayMaterial) {
      this.rayMaterial.dispose();
      this.rayMaterial = null;
    }
  }
}
