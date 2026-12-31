import { uploadStageTextures } from './StageTextures';
import { ViewportBudget } from '../xr/ViewportBudget';
import { RoomRadiance } from './RoomRadiance';
import { EnvironmentMap } from './EnvironmentMap';
import { captureInterior } from './MetalProbe';
import { useDepthComparison, bindSunDepth } from './SunShadow';
import { ModelTransfers, type TransferStatus } from '../core/ModelTransfers';
import { bindWaterLight } from './WaterLight';
import { bindWeatherFinish } from './WeatherFinish';
import { addContactShading } from './RoomOcclusion';
import { availableJourney, readJourney, type JourneyClock, type JourneyBounds } from '../core/journey';
import { readDisc, type DiscSettings } from '../core/state';
import { HeadCentre } from '../xr/HeadCentre';
import { SpatialMenu } from '../xr/SpatialMenu';
import * as THREE from 'three';
import type { CatalogData, RoomManifest, SeatPoint, Vec3, ViewManifest } from '../types/catalog';
import {
  azElToDirection,
  clamp,
  computeSeatPose,
  computeViewGroundY,
  computeViewEnvironmentRotationY,
  computeViewRootYawRadians,
  rotateYawY,
  type EvaluatedSunState,
  type SeatPose,
} from '../core/coordinates';
import {
  defaultLightsForView, roomLights, type LightMode,
  savePersistedState,
  type ViewerSessionState,
} from '../core/state';
import { sceneState, type Scene } from '../core/scenes';
import { t } from '../i18n';
import { festivalFov, festivalPitch, fireworksFov, showSeconds } from '../core/fireworks';
import { advanceAtmosphere, defaultDayCycle, isEclipse, isTimedSky, normalizeAir, type Atmosphere, type SkyMode } from '../core/atmosphere';
import { flightBounds, shadowBounds } from '../core/moduleLayout';
import { NavigationInput, boundFlight, clampFov, discFov } from '../core/navigation';
import { Glide, loadGlide, snapAngle } from '../core/Glide';
import { GlideVignette } from './GlideVignette';
import { PinchGlide } from '../xr/PinchGlide';
import { Weather } from './Weather';
import type { RoomField } from './RoomField';
import { RoomRenderer, type StagedRoom } from './RoomRenderer';
import { SkyViewRenderer, type StagedView } from './SkyViewRenderer';
import { AmbientAudioEngine } from '../audio/AmbientAudioEngine';
import { WebXRSessionManager, isVisionOSBrowser, type Quest3RenderPresetName } from '../xr/WebXRSessionManager';

export interface EngineTelemetry {
  fps: number;
  frameTimeMs: number;
  drawCalls: number;
  triangles: number;
  xrSupported: boolean;
  xrActive: boolean;
  xrRequestedScale: number;
  loading: boolean;
  roomId: string;
  viewId: string;
  seatId: string;
  seatPose: SeatPose | null;
  viewYawDeg: number;
}

export interface EngineCallbacks {
  onTimeChange?: (state: ViewerSessionState) => void;
  onStateChange: (state: ViewerSessionState) => void;
  onLoadingChange: (loading: boolean, label?: string, preview?: [RoomManifest, ViewManifest]) => void;
  onTransfer?: (status: TransferStatus) => void;
  onXRSupportChange: (supported: boolean, active: boolean) => void;
  onError: (message: string) => void;
  onInitialLoadError?: (message: string | null) => void;
}

function summarizeLoadError(targetLabel: string, fallbackLabel: string | null, err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  const statusMatch = raw.match(/\b(4\d\d|5\d\d)\b/);
  const detail = statusMatch ? ` (${statusMatch[1]})` : '';
  if (fallbackLabel) {
    return t('Couldn’t load {target}. Staying in {fallback}.')
      .replace('{target}',()=>t(targetLabel)+detail).replace('{fallback}',()=>t(fallbackLabel));
  }
  return t('Couldn’t load {target}. Check your connection and try again.')
    .replace('{target}',()=>t(targetLabel)+detail);
}

export class LocusEngine {
  public readonly renderer: THREE.WebGLRenderer;
  public readonly scene: THREE.Scene;
  public readonly camera: THREE.PerspectiveCamera;
  public readonly xrRig: THREE.Group;

  readonly navigation = new NavigationInput(action => {
    if (action === 'seat') this.cycleSeat();
    if (action === 'reset') this.resetPosition();
    if (action === 'lights') this.setLightsOn(!this.state.lightsOn);
  });
  private readonly airHaze = new THREE.FogExp2(0x91abc4, 0);
  private readonly weather = new Weather();
  private field: RoomField | null = null;
  private readonly feet = new THREE.Vector3();
  private readonly displacement = new THREE.Vector3();
  private readonly rigOffset = new THREE.Vector3();
  private readonly trackedHead = new THREE.Vector3();
  private readonly head = new HeadCentre();
  readonly glide = new Glide(loadGlide());
  private readonly shade = new GlideVignette();
  private readonly pinch = new PinchGlide();
  private alignHead = false;
  private alignFacing = false;
  private alignWait = 0;
  private alignSettle = 0;
  private alignedLocalY = NaN;
  private rebase: { x: number; y: number; z: number; yaw: number } | null = null;
  private visualFloor = 0;
  private departureY = 0;
  private readonly skyAtlas?: RoomRadiance;
  private readonly pmrem: EnvironmentMap;
  private envRenderTarget: THREE.WebGLRenderTarget | null = null;
  private readonly sunLight: THREE.DirectionalLight;
  private readonly hemiLight: THREE.HemisphereLight;
  private readonly warmSkyFill = new THREE.Color(0xffdfc0);
  private readonly roomRenderer = new RoomRenderer();
  private readonly viewRenderer = new SkyViewRenderer();
  private readonly audio = new AmbientAudioEngine();

  private catalog: CatalogData;
  private state: ViewerSessionState;
  private callbacks: EngineCallbacks;
  private container: HTMLElement;

  private currentRoom: RoomManifest | null = null;
  private currentView: ViewManifest | null = null;
  private currentSeatPose: SeatPose | null = null;
  private currentSunState: EvaluatedSunState | null = null;

  // Monotonic transaction counter preventing concurrent load races & guaranteeing atomic commit/rollback
  private pairLoadGen = 0;
  private transfers?: ModelTransfers;
  private pendingTarget: { roomId: string; viewId: string } | null = null;
  private lastAttemptedInitial: { roomId: string; viewId: string; seatId?: string } | null = null;

  // Desktop / mobile look controls
  private targetYawRad = 0;
  private currentYawRad = 0;
  private targetPitchRad = 0;
  private currentPitchRad = 0;
  private targetFov = 62;
  private showFrame?: number;

  private frameFireworks(nominal:number) {
    this.showFrame=nominal;
    this.targetFov=fireworksFov(this.camera.aspect,nominal);
  }
  private frameRing(nominal=49): void {
    this.showFrame = nominal;
    this.targetFov = Math.max(nominal,discFov(this.camera.aspect));
  }
  private isDragging = false;
  private activePointerId: number | null = null;
  private lastPointerX = 0;
  private lastPointerY = 0;
  private pinchStartDist = 0;
  private pinchStartFov = 62;
  private activeTouches = new Map<number, { x: number; y: number }>();

  // Reusable scratch vectors (zero per-frame heap allocations in tick/seat transitions)
  private readonly tmpCamWorldPos = new THREE.Vector3();

  // WebXR session & spatial input manager
  private spatialMenu: SpatialMenu | null = null;
  private readonly viewport = new ViewportBudget();
  private readonly xrManager: WebXRSessionManager;
  private vrPreset: Quest3RenderPresetName = 'balanced';

  public getVrPreset() { return this.vrPreset; }

  public setVrPreset(preset: Quest3RenderPresetName): void {
    this.vrPreset = preset;
    this.xrManager.setRenderPreset(preset);
    try { localStorage.setItem('locus-web.vr-quality',preset); } catch { /* Private storage. */ }
  }

  public notifyLanguageChange(): void {
    this.spatialMenu?.notify();
  }
  private roomHasAnimatedShadows = false;
  private readonly handleResize: () => void;

  // Frame telemetry
  private clock = new THREE.Clock();
  private elapsed = 0;
  private clockTick = 0;
  private clockUI = 0;
  private journeyUI = 0;
  private shadowAge = 0;
  private readonly bounce = new THREE.Vector4();
  private readonly roomSkyColour = new THREE.Vector3(1,1,1);
  private readonly waterLevel = {value:0};
  private readonly waterLight = new THREE.Vector4(0,0,0,0);
  private frameAccumMs = 0;
  private frameCount = 0;
  private measuredFps = 60;
  private measuredFrameMs = 16.6;
  private loading = false;
  private isMobile = false;

  constructor(
    container: HTMLElement,
    catalog: CatalogData,
    initialState: ViewerSessionState,
    callbacks: EngineCallbacks,
  ) {
    this.container = container;
    this.catalog = catalog;
    this.state = { ...initialState };
    this.audio.setEnabled(initialState.soundEnabled);
    this.audio.music.setPool(
      catalog.rooms.flatMap((r) => (r.sound?.sources ?? []).filter((s) => s.role === 'music')),
    );
    this.targetFov = initialState.fov ?? 62;
    this.callbacks = callbacks;
    // Treat Apple Vision Pro Safari (which masks its UA as desktop macOS Safari)
    // as standalone XR hardware so scenes load 4K panoramas, 1024 depth shadows,
    // and compact reflection strips before entering WebXR.
    this.isMobile =
      /Android|iPhone|iPad|iPod|Mobile|Quest|OculusBrowser/i.test(navigator.userAgent) ||
      isVisionOSBrowser();

    this.renderer = new THREE.WebGLRenderer({
      antialias: true,
      powerPreference: 'high-performance',
      alpha: false,
      stencil: false,
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 0.96;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.shadowMap.autoUpdate = false;
    this.renderer.shadowMap.needsUpdate = true;
    this.renderer.xr.enabled = true;
    this.renderer.xr.setReferenceSpaceType('local-floor');
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, this.isMobile ? 1.5 : 2));
    this.renderer.setSize(container.clientWidth || window.innerWidth, container.clientHeight || window.innerHeight);

    this.renderer.domElement.className = 'locus-canvas';
    this.renderer.domElement.setAttribute('aria-label', 'Locus 3D Space');
    container.appendChild(this.renderer.domElement);

    this.pmrem = new EnvironmentMap(this.renderer);
    this.pmrem.compileEquirectangularShader();
    if (this.pmrem.volume) this.skyAtlas = new RoomRadiance();

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x090c11);

    // Far plane 3600m comfortably encompasses skyRadiusMeters up to 1600m;
    // 12 cm near plane doubles depth precision on distant exterior architecture.
    this.camera = new THREE.PerspectiveCamera(
      this.targetFov,
      (container.clientWidth || window.innerWidth) / Math.max(1, container.clientHeight || window.innerHeight),
      0.12,
      3600,
    );
    this.camera.rotation.order = 'YXZ';

    this.xrRig = new THREE.Group();
    this.xrRig.name = 'LocusXRRig';
    this.xrRig.add(this.camera);
    this.scene.add(this.xrRig);

    this.xrManager = new WebXRSessionManager(
      this.renderer,
      this.camera,
      {
        onSupportChange: (supported, active) => {
          this.callbacks.onXRSupportChange(supported, active);
        },
        onSessionStart: () => {
          this.navigation.clear();
          this.stopGlide();
          this.spatialMenu ??= new SpatialMenu(this,this.catalog,this.camera,
            this.xrManager.pointers,this.xrManager.layout);
          this.scene.add(this.spatialMenu.panel,this.spatialMenu.target.root);
          this.spatialMenu.attachQuadLayer(this.renderer);
          this.spatialMenu.begin();
          this.renderer.xr.cameraAutoUpdate = false;
          this.renderer.shadowMap.needsUpdate = true;
        },
        onSessionEnd: () => {
          this.viewport.reset();
          this.navigation.clear();
          this.stopGlide();
          if (this.spatialMenu) {
            this.spatialMenu.detachQuadLayer();
            this.spatialMenu.hide(true);
            this.spatialMenu.panel.removeFromParent();
            this.spatialMenu.target.root.removeFromParent();
          }
          this.renderer.xr.cameraAutoUpdate = true;
          this.renderer.shadowMap.needsUpdate = true;
        },
        onError: (msg) => this.callbacks.onError(msg),
        onBack: () => this.spatialMenu?.back(),
        onMenu: () => this.spatialMenu?.toggle(),
        onPoint: (controller,allowGaze) => this.spatialMenu?.select(controller,allowGaze) ?? false,
        onTransientRay: (ray) => this.spatialMenu?.setTransientRay(ray),
        onScroll: (deltaY) => this.spatialMenu?.scroll(deltaY),
        isMenuOpen: () => this.spatialMenu?.open ?? false,
        isPanelVisible: () => !!this.spatialMenu?.pointable,
        isPanelUsingQuadLayer: () => !!this.spatialMenu?.usesQuadLayer,
        isPointerOnPanel: (ray) => this.spatialMenu?.isPointingAtMenu(ray) ?? false,
        onReset: () => this.resetPosition(),
        onReferenceReset: () => {
          // A boundary reset changes the tracking origin, not the user's
          // chosen seat. Freeze the last binocular centre in world space.
          this.stopGlide(true);
          this.spatialMenu?.attachQuadLayer(this.renderer);
          if (this.spatialMenu?.aiming) this.spatialMenu.hide(true);
          if (this.alignHead || this.rebase) return;
          const p = this.displacement.copy(this.head.position).applyQuaternion(this.xrRig.quaternion).add(this.rigOffset);
          this.rebase = { x: p.x, y: p.y, z: p.z, yaw: this.xrRig.rotation.y + this.head.heading };
        },
        onRequestPinch: (_ray, grip) =>
          !!this.spatialMenu?.inSpace && !this.loading &&
          this.pinch.begin(grip, this.head.heading, this.xrRig.rotation.y, true),
        onGripPose: grip => this.pinch.pose(grip),
        onReleasePinch: commit => {
          if (this.pinch.release(commit) && this.spatialMenu?.inSpace) this.spatialMenu.toggle();
        },
        onSnapTurn: () => {
          this.glide.pulse();
          // Rotate about the actual headset, even when the wearer has stepped away from centre.
          this.displacement.copy(this.head.position).applyQuaternion(this.xrRig.quaternion);
          this.rigOffset.x += this.trackedHead.x - this.displacement.x;
          this.rigOffset.z += this.trackedHead.z - this.displacement.z;
        },
        getDesktopPixelRatio: () => Math.min(window.devicePixelRatio || 1, this.isMobile ? 1.5 : 2),
        getViewportSize: () => ({
          width: this.container.clientWidth || window.innerWidth,
          height: Math.max(1, this.container.clientHeight || window.innerHeight),
        }),
      },
      { preset: 'balanced' },
    );
    let preferred = new URLSearchParams(location.search).get('quality');
    try { preferred ??= localStorage.getItem('locus-web.vr-quality'); } catch { /* Private storage. */ }
    if (preferred === 'smooth' || preferred === 'detail' || preferred === 'balanced') {
      this.vrPreset = preferred;
      this.xrManager.setRenderPreset(preferred);
    }
    this.xrManager.setupControllers(this.xrRig);

    this.sunLight = new THREE.DirectionalLight(0xfff4e2, 1.9);
    this.sunLight.castShadow = true;
    this.sunLight.shadow.mapSize.set(this.isMobile ? 1024 : 2048, this.isMobile ? 1024 : 2048);
    this.sunLight.shadow.camera.near = 0.5;
    this.sunLight.shadow.camera.far = 45;
    const d = 11;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.bias = -0.0005;
    this.sunLight.shadow.normalBias = 0.025;
    if (this.isMobile) useDepthComparison(this.sunLight.shadow);
    this.scene.add(this.sunLight);
    this.scene.add(this.sunLight.target);

    // Subtle interior bounce light (restrained so shadows stay sculptural & rich)
    this.hemiLight = new THREE.HemisphereLight(0xc8dcff, 0x3b3026, 0.14);
    this.scene.add(this.hemiLight);

    this.viewRenderer.onPanoramaUpgrade = () => this.syncEnvironmentLighting(true);
    this.scene.add(this.viewRenderer.skyGroup);
    this.scene.add(this.viewRenderer.worldGroup);
    this.scene.add(this.roomRenderer.root);
    this.scene.add(this.weather.mesh, this.shade.mesh);
    this.scene.fog = this.airHaze;

    this.handleResize = () => {
      if (this.xrManager.isActive()) return;
      const w = this.container.clientWidth || window.innerWidth;
      const h = Math.max(1, this.container.clientHeight || window.innerHeight);
      this.camera.aspect = w / h;
      if (this.showFrame && this.state.air.sky==='fireworks') this.frameFireworks(this.showFrame);
      if (this.showFrame && this.state.disc) this.frameRing(this.showFrame);
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(w, h);
    };

    this.bindInputEvents();
    if (!this.desktopXR) void this.xrManager.probeSupport();

    this.renderer.setAnimationLoop((time,frame) => {
      if (frame && this.xrManager.isActive()) {
        const space = this.renderer.xr.getReferenceSpace();
        // Three keeps the previous eye matrices if tracking is temporarily
        // unavailable. Never use a stale pose as the new origin.
        if ((this.rebase || this.alignHead) && (!space || !frame.getViewerPose(space)?.views.length)) return;
        // Hold full stereo viewport scale while the fallback WebGL panel is visible;
        // when backed by a native XRQuadLayer, the UI is already full-res independently.
        this.viewport.update(
          time,
          frame,
          space,
          this.loading,
          this.vrPreset === 'detail' || (Boolean(this.spatialMenu?.pointable) && !this.spatialMenu?.usesQuadLayer),
        );
      }
      this.tick();
    });
  }

  public async start(): Promise<void> {
    this.lastAttemptedInitial = {
      roomId: this.state.roomId,
      viewId: this.state.viewId,
      seatId: this.state.seatId,
    };
    await this.loadPair(this.state.roomId, this.state.viewId, {
      seatId: this.state.seatId,
      preserveOverrides: true,
    });
  }

  public async retryInitialLoad(): Promise<void> {
    const target = this.lastAttemptedInitial ?? {
      roomId: this.state.roomId,
      viewId: this.state.viewId,
      seatId: this.state.seatId,
    };
    await this.loadPair(target.roomId, target.viewId, {
      seatId: target.seatId,
      preserveOverrides: true,
    });
  }

  public getState(): ViewerSessionState {
    return { ...this.state, fov: this.targetFov, journey: this.state.journey && { ...this.state.journey },
      disc: this.state.disc && { ...this.state.disc }, air: { ...this.state.air }, position: this.state.position ? [...this.state.position] : null };
  }

  get blockedOpening() { return this.roomRenderer.blockedOpening; }

  public getCurrentRoom(): RoomManifest | null {
    return this.currentRoom;
  }

  public getCurrentView(): ViewManifest | null {
    return this.currentView;
  }

  get music() { return this.audio.music; }

  public setMusicVolume(volume:number) {
    this.state.musicVolume=clamp(volume,0,1);
    this.audio.setMusicVolume(this.state.musicVolume);
    if (this.state.soundEnabled && this.state.musicVolume > 0) this.audio.unlock(true);
    this.persistAndNotify();
  }

  public hasAmbientSound(): boolean {
    return this.state.air.sky==='fireworks' || this.state.air.weather === 'rain' || this.audio.hasAnySound();
  }

  public getTelemetry(): EngineTelemetry {
    const info = this.renderer.info.render;
    return {
      fps: Math.round(this.measuredFps * 10) / 10,
      frameTimeMs: Math.round(this.measuredFrameMs * 100) / 100,
      drawCalls: info.calls,
      triangles: info.triangles,
      xrSupported: this.xrManager.isSupported(),
      xrActive: this.xrManager.isActive(),
      xrRequestedScale: this.viewport.requested,
      loading: this.loading,
      roomId: this.currentRoom?.id ?? this.state.roomId,
      viewId: this.currentView?.id ?? this.state.viewId,
      seatId: this.state.seatId,
      seatPose: this.currentSeatPose,
      viewYawDeg: Math.round((this.viewRenderer.getViewYaw() * 180) / Math.PI),
    };
  }

  public async selectScene(scene: Scene): Promise<void> {
    const target=sceneState(this.catalog,scene);
    await this.loadPair(target.roomId,target.viewId,{seatId:target.seatId,preserveOverrides:true,scene:target,autoFrame:!scene.saved});
  }

  /** Only called for an explicit Save. Copy the freshly rendered canvas
   * synchronously instead of preserving every frame's drawing buffer. */
  public captureCover():string {
    if (this.loading || this.xrManager.isActive()) return '';
    const img = document.createElement('canvas');
    img.width=512; img.height=300;
    const ctx=img.getContext('2d');
    if (!ctx) return '';
    const src=this.renderer.domElement, scale=Math.max(img.width/src.width,img.height/src.height);
    try {
      this.renderer.render(this.scene,this.camera);
      ctx.drawImage(src,(img.width-src.width*scale)/2,(img.height-src.height*scale)/2,src.width*scale,src.height*scale);
      return img.toDataURL('image/webp',.85);
    } catch { return ''; }
  }

  public async selectRoom(roomId: string): Promise<void> {
    // Only skip if this Room is ALREADY committed as active AND no other load is pending
    if (this.currentRoom?.id === roomId && !this.pendingTarget) {
      if (this.state.vista) this.setVista(false);
      return;
    }
    const targetViewId = this.pendingTarget?.viewId ?? this.currentView?.id ?? this.state.viewId;
    await this.loadPair(roomId, targetViewId, { preserveOverrides: false });
  }

  public async boardJourney(): Promise<void> {
    const pair = availableJourney(this.catalog);
    if (!pair || this.loading) return;
    await this.loadPair(pair.room.id, pair.view.id, { seatId: pair.room.seats[0]?.id, preserveOverrides: false, board: true });
  }

  public getJourneyBounds(): JourneyBounds | null { return this.viewRenderer.getRoute(); }

  public setDisc(changes: Partial<DiscSettings>): void {
    const disc = this.state.disc;
    if (!disc) return;
    if (changes.flow !== undefined && Number.isFinite(changes.flow)) disc.flow = clamp(changes.flow, .25, 3);
    if (changes.doppler !== undefined && Number.isFinite(changes.doppler)) disc.doppler = clamp(changes.doppler, 0, 1);
    this.persistAndNotify();
  }

  public setJourney(changes: Partial<JourneyClock>): void {
    const trip = this.state.journey, bounds = this.getJourneyBounds();
    if (!trip || !bounds) return;
    if (changes.time !== undefined && Number.isFinite(changes.time)) {
      trip.time = clamp(changes.time,0,bounds.duration-.001);
      this.viewRenderer.seekJourney(trip.time);
    }
    if (changes.speed !== undefined && Number.isFinite(changes.speed)) {
      trip.speed = clamp(changes.speed,...bounds.speedRange);
    }
    if (changes.paused !== undefined) {
      trip.paused = changes.paused;
      if (!trip.paused) this.state.motionEnabled = true;
    }
    this.syncTransport();
    this.persistAndNotify();
  }

  private syncTransport(): void {
    const trip = this.state.journey, pair = availableJourney(this.catalog);
    const paired = trip && pair?.room.id === this.state.roomId && pair?.view.id === this.state.viewId;
    const rate=paired && !trip.paused && this.state.motionEnabled ? trip.speed : 0;
    const track=this.getJourneyBounds();
    this.roomRenderer.setSpeedKmh(track ? track.meters*3.6*rate/track.duration : 0);
    this.audio.setTransportRate(paired ? rate : 1);
  }

  public async selectView(viewId: string): Promise<void> {
    if (this.currentView?.id === viewId && !this.pendingTarget) return;
    const targetRoomId = this.pendingTarget?.roomId ?? this.currentRoom?.id ?? this.state.roomId;
    await this.loadPair(targetRoomId, viewId, { seatId: this.state.seatId, preserveOverrides: false });
  }

  public selectSeat(seatId: string, instant = false): void {
    if (!this.currentRoom) return;
    const seat = this.currentRoom.seats.find((s) => s.id === seatId) ?? this.currentRoom.seats[0];
    if (!seat) return;

    if (this.state.vista) this.setVista(false);
    this.state.position = null;
    this.state.flying = false;
    this.state.seatId = seat.id;
    this.state.yawDeg = 0;
    this.state.pitchDeg = seat.initialPitchDegrees ?? 0;
    this.xrManager.resetSnapYaw();

    const pose = computeSeatPose(this.currentRoom, seat);
    this.currentSeatPose = pose;
    this.applySeatPose(pose);
    if (!instant) this.glide.pulse();

    this.roomRenderer.applyLightingState({
      lightsOn: this.state.lightsOn,
      roomEV: this.state.roomEV,
      disabledLuminaires: new Set(this.state.disabledLuminaires),
      activeSeatId: seat.id,
    });

    this.persistAndNotify();
  }

  public startLanding(pointer:THREE.Object3D|null):boolean {
    if (!this.xrManager.isActive() || !this.spatialMenu || !this.field ||
        this.state.vista || this.loading) return false;
    this.spatialMenu.target.start(pointer,this.state.flying ? this.currentSeatPose?.floorY ?? this.feet.y : this.feet.y);
    return true;
  }

  /** A single XR selection translates the rig and its world-anchored
   * controls together. Preserve head offset and orientation. Return the
   * displacement actually travelled, including at a flight boundary. */
  public stepFlight(delta: THREE.Vector3): void {
    if (!this.xrManager.isActive() || !this.spatialMenu?.open || !this.field ||
        this.loading) {
      delta.set(0, 0, 0);
      return;
    }
    const next = this.displacement.copy(this.feet);
    this.travel(next,delta);
    delta.subVectors(next, this.feet);
    this.feet.copy(next);
    this.visualFloor = this.feet.y;
    if (delta.lengthSq()>0) this.glide.pulse();
    this.state.position = this.feet.toArray(this.state.position ?? [0, 0, 0]);
    this.callbacks.onStateChange(this.getState());
  }

  public confirmLanding():void {
    const point=this.spatialMenu?.target.destination;
    if (!point || !this.xrManager.isActive() || !this.currentSeatPose ||
        this.loading || this.state.vista) return;
    this.state.flying=false;
    this.state.position=point.toArray();
    // Re-anchor about the wearer's physical displacement. Do not rotate
    // their head or change altitude in an interpolated camera flight.
    this.applySeatPose(this.currentSeatPose);
    this.glide.pulse();
    this.callbacks.onStateChange(this.getState());
  }

  public resetPosition(): void {
    this.targetFov = 62;
    this.selectSeat(this.state.seatId, true);
  }

  // One travel mode. The legacy ?fly=1 flag records *manual height*, not
  // permission to move. Returning to ground level re-engages the treads.
  private travel(point:THREE.Vector3,d:THREE.Vector3) {
    const field=this.field!;
    if (d.y!==0 && !this.state.flying) {
      this.departureY=point.y;
      this.state.flying=true;
    }
    if (this.state.vista || !this.glide.settings.autoSteps || d.y!==0) {
      point.add(d);
    } else {
      // Brushing past the top of a desk while deliberately hovering at
      // that height must not re-engage the stairs or change altitude.
      if (this.state.flying && Math.abs(point.y-this.departureY)<.05) {
        const y=field.floorAt(point.x,point.z,point.y);
        if (y!==null && Math.abs(y-point.y)<.045) this.state.flying=false;
      }
      if (this.state.flying) point.add(d);
      else field.followStairs(point,d.x,d.z);
    }
    boundFlight(point,this.currentRoom ? flightBounds(this.currentRoom) : field.bounds);
  }

  private liftOrigin = 0;

  public beginTouchLift(sign: number): void {
    if (!this.field || this.loading || this.xrManager.isActive()) return;
    this.liftOrigin = this.feet.y;
    this.navigation.touchLift = sign;
  }

  public endTouchLift(cancelled: boolean): void {
    const sign = this.navigation.touchLift;
    this.navigation.touchLift = 0;
    if (!sign || cancelled || !this.field || this.loading || this.xrManager.isActive()) return;
    // Short taps can end before the comfort fade has even begun. Give
    // one precise adjustment, accounting for any lift already integrated.
    if ((this.feet.y-this.liftOrigin)*sign >= this.glide.heightStep-1e-5) return;
    if (!this.state.flying) this.departureY=this.liftOrigin;
    this.feet.y=this.liftOrigin + sign*this.glide.heightStep;
    boundFlight(this.feet,this.currentRoom ? flightBounds(this.currentRoom) : this.field.bounds);
    this.visualFloor=this.feet.y;
    this.state.position=this.feet.toArray(this.state.position ?? [0,0,0]);
    this.state.flying=true;
    this.glide.pulse();
    this.callbacks.onStateChange(this.getState());
  }

  public cycleSeat(step = 1): void {
    if (!this.currentRoom || this.currentRoom.seats.length <= 1) return;
    const idx = this.currentRoom.seats.findIndex((s) => s.id === this.state.seatId);
    const next = (idx + step + this.currentRoom.seats.length) % this.currentRoom.seats.length;
    this.selectSeat(this.currentRoom.seats[next].id);
  }

  public cycleView(step = 1): void {
    if (this.catalog.views.length <= 1) return;
    // Advance from pendingTarget if user rapidly cycles in XR so every press moves forward deterministically
    const activeViewId = this.pendingTarget?.viewId ?? this.currentView?.id ?? this.state.viewId;
    const idx = this.catalog.views.findIndex((v) => v.id === activeViewId);
    const next = (idx + step + this.catalog.views.length) % this.catalog.views.length;
    void this.selectView(this.catalog.views[next].id);
  }

  public setLightsOn(on: boolean): void {
    this.setLightMode(on ? 'on' : 'off');
  }

  public setLightMode(mode: LightMode): void {
    if (!this.currentView) return;
    this.state.lightMode = mode;
    this.state.lightsOn = this.resolveLights(this.currentView, mode);
    this.syncEnvironmentLighting();
    this.syncRoomLighting();
    this.persistAndNotify();
  }

  public setRoomEV(ev: number): void {
    this.state.roomEV = clamp(ev, -4, 4);
    this.syncRoomLighting();
    this.persistAndNotify();
  }

  public toggleLuminaire(groupId: string): void {
    const set = new Set(this.state.disabledLuminaires);
    if (set.has(groupId)) {
      set.delete(groupId);
    } else {
      set.add(groupId);
    }
    this.state.disabledLuminaires = [...set];
    this.syncRoomLighting();
    this.persistAndNotify();
  }

  /** Sky presets temporarily take over the clock and, when the ceiling
   * blocks the subject, the camera. Leave an explicitly changed time or
   * viewpoint alone. Never rewind the train or move a tracked XR head. */
  private skyReturn?: {
    before: ViewerSessionState;
    framed?: ViewerSessionState;
    clock: boolean;
    weather?: Atmosphere['weather'];
    xr: boolean;
  };

  private leaveSky(restoreClock: boolean): void {
    this.showFrame=undefined;
    const visit = this.skyReturn;
    this.skyReturn = undefined;
    if (!visit) return;
    const {before, framed, clock, xr} = visit;
    if (restoreClock && clock) {
      this.state.sunHour = before.sunHour;
      this.state.air.cycle = before.air.cycle;
    }
    if (visit.weather) this.state.air.weather = visit.weather;
    if (!framed || !this.currentSeatPose || xr !== this.xrManager.isActive()) return;
    const s = this.state;
    if (s.seatId !== before.seatId || s.vista !== framed.vista ||
        s.flying !== framed.flying || s.yawDeg !== framed.yawDeg || s.pitchDeg !== framed.pitchDeg ||
        Boolean(s.position) !== Boolean(framed.position) ||
        s.position?.some((v,i) => v !== framed.position?.[i])) return;
    if (before.vista !== s.vista) this.showVista(before.vista);
    s.position = before.position;
    if (!xr) {
      s.flying = before.flying;
      s.yawDeg = before.yawDeg;
      s.pitchDeg = before.pitchDeg;
      this.targetFov = before.fov ?? 62;
      this.applySeatPose(this.currentSeatPose);
    }
  }

  public setSunHour(hour: number): void {
    if (!this.currentView?.environment.sunPath || !Number.isFinite(hour)) return;
    if (isTimedSky(this.state.air.sky)) this.leaveSky(false);
    else if (this.skyReturn) this.skyReturn.clock = false;
    this.state.sunHour = ((hour % 24) + 24) % 24;
    this.state.air.cycle = 0;
    if (isTimedSky(this.state.air.sky)) this.state.air = normalizeAir({ ...this.state.air, sky: 'original' }, this.currentView);
    this.syncSky();
    this.persistAndNotify();
  }

  public setAtmosphere(changes: Partial<Atmosphere>): void {
    const view = this.currentView;
    if (!view) return;
    const a = this.state.air;
    if (changes.sky && changes.sky !== 'original' && !this.skyReturn) {
      const before = this.getState();
      // A direct link to a timed show has no prior user clock to restore.
      if (isTimedSky(a.sky) && view.environment.sunPath) before.air.cycle = defaultDayCycle;
      this.skyReturn = { before, clock: true, xr: this.xrManager.isActive() };
    }
    if (this.skyReturn && changes.weather) this.skyReturn.weather = undefined;
    if (this.skyReturn && changes.sky && isTimedSky(changes.sky)) this.skyReturn.weather ??= a.weather;
    if (changes.sky) {
      this.showFrame=undefined;
      changes = { ...changes, progress: 0, playing: true };
      if (changes.sky !== 'original' && view.environment.sunPath) {
        changes.cycle = 0;
        this.state.sunHour = changes.sky === 'solar' ? 12 : changes.sky==='fireworks' ? 22.5 : 0;
      }
    } else if (isTimedSky(a.sky) && (changes.cycle || changes.weather)) {
      changes = { ...changes, sky: 'original' };
    }
    if (changes.sky === 'original') {
      if (!this.skyReturn && isTimedSky(a.sky) && view.environment.sunPath) a.cycle = defaultDayCycle;
      this.leaveSky(true);
    }
    else if (!changes.sky && changes.cycle !== undefined && this.skyReturn) this.skyReturn.clock = false;
    this.state.air = normalizeAir({ ...a, ...changes }, view);
    this.syncSky();
    this.persistAndNotify();
  }

  public setVista(enabled: boolean, keepPose = false): void {
    if (!this.currentView || !this.currentRoom || this.state.vista === enabled) return;
    this.state.position = keepPose ? this.feet.toArray() : null;
    if (!keepPose) this.state.flying = false;
    this.showVista(enabled);
    if (!keepPose && this.currentSeatPose) this.applySeatPose(this.currentSeatPose);
    this.persistAndNotify();
  }

  private showVista(enabled: boolean): void {
    if (!this.currentRoom || !this.currentView) return;
    this.state.vista = enabled;
    this.roomRenderer.root.visible = !enabled;
    this.viewRenderer.setVista(enabled);
    this.syncEnvironmentLighting();
    // Keep room music playing uninterrupted when hiding the room; only
    // mute spatial room ambient/effect audio alongside the hidden shell.
    void this.audio.configure(enabled ? null : this.currentRoom.sound ?? null,
      this.currentView.sound ?? null, this.viewRenderer.getViewYaw(), true);
  }

  public twilight(dusk:boolean) { return this.viewRenderer.lowSun(this.state.air.arc,dusk); }

  public showLowSun(dusk:boolean):void {
    if (!this.currentView?.environment.sunPath) return;
    this.setSunHour(this.twilight(dusk));
    this.focusSky('sun');
  }

  public focusSky(mode: SkyMode|'sun'): void {
    if (!this.currentView || !this.currentSeatPose) return;
    const xr = this.xrManager.isActive();
    const moon = this.currentView.sky?.moon;
    const offset = this.state.sunHour === null ? 0 : ((this.state.sunHour+12)%24)-12;
    const hole = this.currentView.blackHole;
    const aim = hole ? [hole.yawDegrees, hole.elevationDegrees]
      : mode === 'sun' && this.currentSunState ? [this.currentSunState.azimuthDegrees,this.currentSunState.elevationDegrees]
      : mode === 'solar' ? [0, this.currentSunState?.elevationDegrees ?? 32]
      : mode === 'fireworks' ? [0,festivalPitch]
      : mode === 'lunar' ? [-6, 27]
      : mode === 'moon' ? [(moon?.azimuthDegrees ?? 12) + 12.2 * offset, (moon?.elevationDegrees ?? 24) * Math.cos(offset*.237)]
      : mode === 'galaxy' ? [1, 28]
      : mode === 'aurora' ? [this.currentView.sky?.aurora?.northAzimuthDegrees ?? 0, 22]
      : [0, 0];
    const yaw = THREE.MathUtils.radToDeg(this.currentSeatPose.yawRadians - this.viewRenderer.getViewYaw()) + aim[0];
    const direction = new THREE.Vector3(...azElToDirection(aim[0],aim[1]))
      .applyAxisAngle(new THREE.Vector3(0,1,0),this.viewRenderer.getViewYaw());
    if (!this.state.vista) {
      const eye = this.camera.getWorldPosition(new THREE.Vector3());
      const ray = new THREE.Raycaster(eye, direction.clone(), .05, 80);
      this.roomRenderer.root.updateWorldMatrix(true,true);
      // Check the inner framing as well as the disc. A view through a
      // narrow gap in a ceiling fixture technically passes the centre ray.
      const occluded = () => ray.intersectObject(this.roomRenderer.root).some(hit => {
        let obj: THREE.Object3D | null = hit.object;
        while (obj) { if (!obj.visible) return false; obj = obj.parent; }
        const mats = (hit.object as THREE.Mesh).material;
        const mat = Array.isArray(mats) ? mats[hit.face?.materialIndex ?? 0] : mats;
        return mat && (!mat.transparent || mat.opacity > .8);
      });
      const right = new THREE.Vector3().crossVectors(direction, new THREE.Vector3(0,1,0)).normalize();
      const up = new THREE.Vector3().crossVectors(right,direction);
      const dx = .26 * Math.min(1, xr ? 1 : this.camera.aspect);
      const samples = [[0,0],[0,.27],[0,-.23],[dx,0],[-dx,0]];
      // A window mullion across a tip can leave the entire central shadow
      // visible. Test along the disc, including the receding limb.
      if (hole) for (const x of [-.64,-.55,-.46,-.37,.37,.46,.55,.64]) samples.push([x,-.11*x]);
      const blocked = samples.some(([x,y])=>{
        ray.ray.direction.copy(direction).addScaledVector(right,x).addScaledVector(up,y).normalize();
        return occluded();
      });
      if (blocked) this.setVista(true,xr);
    }
    if (xr) {
      if (this.skyReturn) this.skyReturn.framed = this.getState();
      this.spatialMenu?.guide(direction);
      return;
    }
    // A tall phone needs room for the outer streamers on both sides.
    const close = THREE.MathUtils.clamp(21 / this.camera.aspect, 31, 52);
    this.targetFov = mode==='sun' ? 52 : isEclipse(mode) || mode === 'moon' ? close : 62;
    if(mode==='fireworks') this.frameFireworks(festivalFov);
    if(hole) this.frameRing();
    this.setLookAngles(((yaw + 540) % 360 + 360) % 360 - 180, aim[1]);
    if (this.skyReturn) this.skyReturn.framed = this.getState();
  }

  private resolveLights(view: ViewManifest, mode: LightMode, previous = false): boolean {
    if (mode !== 'auto') return mode === 'on';
    if (!this.currentSunState || view.flexibleMotion?.underwater) {
      return defaultLightsForView(view, this.state.sunHour, this.state.air);
    }
    return roomLights(mode, this.currentSunState.phaseElevation, previous);
  }

  private syncSky(automatic = false): void {
    this.currentSunState = this.viewRenderer.updateSunHour(this.state.sunHour, this.state.air);
    const on = this.currentView && this.resolveLights(this.currentView, this.state.lightMode, this.state.lightsOn);
    const changed = on != null && this.state.lightsOn !== on;
    if (changed) this.state.lightsOn = on;
    this.syncEnvironmentLighting(automatic);
    if (changed) {
      this.syncRoomLighting();
      if (automatic) this.persistAndNotify();
    }
  }

  private advanceClock(dt: number): void {
    const a = this.state.air;
    if (this.loading || !this.currentView || !(a.cycle || (isTimedSky(a.sky) && a.playing))) return;
    this.clockTick += dt;
    this.clockUI += dt;
    this.shadowAge += dt;
    const interval = a.cycle === 86400 ? 1 : a.cycle ? 1 / 30 : 0;
    if (this.clockTick < interval) return;
    this.state.sunHour = advanceAtmosphere(a, this.state.sunHour, this.clockTick);
    this.clockTick = 0;
    if(a.sky!=='fireworks')this.syncSky(true);
    if (this.clockUI >= .1 || !a.playing) {
      this.clockUI = 0;
      this.callbacks.onTimeChange?.(this.state);
      if (a.progress === 1) this.spatialMenu?.notify();
    }
  }

  public setInteractiveState(controlId: string, stateId: string): void {
    this.state.interactiveStates = {
      ...this.state.interactiveStates,
      [controlId]: stateId,
    };
    this.roomRenderer.applyInteractiveStates(this.state.interactiveStates);
    this.callbacks.onStateChange(this.getState());
  }

  public unlockAudio(): void { this.audio.unlock(); }
  public get soundRunning(): boolean { return this.audio.running; }
  public get soundNeedsExplicitUnlock(): boolean { return this.audio.needsExplicitUnlock; }
  public onPlaybackChange(fn: () => void): void { this.audio.onPlaybackChange = fn; }

  public setSoundEnabled(enabled: boolean): void {
    this.state.soundEnabled = enabled;
    this.audio.setEnabled(enabled, true);
    this.persistAndNotify();
  }

  public setSoundVolume(vol: number): void {
    this.state.soundVolume = clamp(vol, 0, 1);
    if (this.state.soundEnabled && this.state.soundVolume > 0) this.audio.unlock(true);
    this.audio.setVolume(this.state.soundVolume);
    this.persistAndNotify();
  }

  public setMotionEnabled(enabled: boolean): void {
    this.state.motionEnabled = enabled;
    this.syncTransport();
    this.persistAndNotify();
  }

  public setLookAngles(yawDeg: number, pitchDeg: number): void {
    this.state.yawDeg = clamp(yawDeg, -180, 180);
    this.state.pitchDeg = clamp(pitchDeg, -80, 80);
    if (this.currentSeatPose) {
      this.targetYawRad = this.currentSeatPose.yawRadians - (this.state.yawDeg * Math.PI) / 180;
      this.currentYawRad = this.targetYawRad;
      this.targetPitchRad = (this.state.pitchDeg * Math.PI) / 180;
      this.currentPitchRad = this.targetPitchRad;
    }
    this.callbacks.onStateChange(this.getState());
  }

  // On a Windows PC even isSessionSupported can launch the external
  // runtime. This flag changes when we ask, never whether we allow VR.
  public readonly desktopXR = typeof navigator !== 'undefined' && /\bWindows\b/i.test(navigator.userAgent);

  public async enterVR(): Promise<void> {
    this.audio.unlock();
    // Keep xr.requestSession strictly inside the click's transient activation
    // (critical on visionOS Safari); shader/texture warmup already runs
    // asynchronously right after loadPair commits.
    await this.xrManager.enterVR(({ active }) => {
      const pose = this.currentSeatPose;
      if (!pose) return;
      if (active) {
        // Start along the direction chosen on the desktop. Never pitch or
        // roll the world to match the desktop framing, and never re-enter
        // below the room floor if a prior glide drifted downward.
        if (this.state.position && this.state.position[1] < pose.floorY - 0.15) {
          this.state.position = null;
          this.state.flying = false;
        }
        this.alignFacing = true;
      } else if (!this.alignHead && !this.alignFacing) {
        const angle = pose.yawRadians - this.xrRig.rotation.y - this.head.heading;
        this.state.yawDeg = THREE.MathUtils.radToDeg(Math.atan2(Math.sin(angle), Math.cos(angle)));
        this.state.pitchDeg = clamp(THREE.MathUtils.radToDeg(this.head.elevation), -80, 80);
      }
      this.applySeatPose(pose);
      if (!active) this.callbacks.onStateChange(this.getState());
    }, this.desktopXR);
  }

  public async exitVR(): Promise<void> {
    await this.xrManager.exitVR();
  }

  /**
   * Atomic stage-then-commit loader with monotonic transaction guard.
   * - Never clears the currently rendered Room/View or mutates `this.state`/`localStorage` until the new
   *   assets have fully loaded AND this transaction is still the latest (`txId === this.pairLoadGen`).
   * - On failure, staged GPU assets are disposed and the previous pair stays 100% rendered & consistent.
   * - On initial startup failure (no active pair yet), surfaces a clean Retry overlay via `onInitialLoadError`.
   */
  private async loadPair(
    roomId: string,
    viewId: string,
    options: { seatId?: string; preserveOverrides: boolean; board?: boolean; scene?: ViewerSessionState; autoFrame?: boolean },
  ): Promise<void> {
    const room = this.catalog.rooms.find((r) => r.id === roomId) ?? this.catalog.rooms[0];
    const view = this.catalog.views.find((v) => v.id === viewId) ?? this.catalog.views[0];
    if (!room || !view) return;

    const txId = ++this.pairLoadGen;
    const isCancelled = () => txId !== this.pairLoadGen;

    const prevRoom = this.currentRoom;
    const prevView = this.currentView;
    const roomChanged = !prevRoom || prevRoom.id !== room.id;
    const viewChanged = !prevView || prevView.id !== view.id;

    this.pendingTarget = { roomId: room.id, viewId: view.id };
    this.loading = true;
    this.callbacks.onInitialLoadError?.(null);
    this.transfers?.cancel();
    const label = `${room.title} · ${view.title}`;
    this.callbacks.onLoadingChange(true, label, !prevRoom ? [room, view] : undefined);
    const progressMenu = this.xrManager.isActive() ? this.spatialMenu : null;
    progressMenu?.startTransfer(label);
    let loadFailed = false;

    // Compute candidate next state WITHOUT mutating `this.state` yet
    const scene=options.scene;
    const nextSunHour = scene ? scene.sunHour :
      viewChanged && !options.preserveOverrides
        ? (view.environment.sunPath ? (view.environment.sunPath.startHour ?? 9) : null)
        : (view.environment.sunPath ? (this.state.sunHour ?? view.environment.sunPath.startHour ?? 9) : null);

    const nextAir = scene?.air ?? (options.preserveOverrides ? this.state.air :
      viewChanged ? normalizeAir({ weather:this.state.air.weather, amount:this.state.air.amount },view) :
      roomChanged ? { ...this.state.air, sunsetAzimuth:undefined } : this.state.air);

    // A first load (or retry) is also a Room change. The parsed controls
    // belong to that incoming Room, just as when selecting it in Places.
    const controls = scene ?? (!roomChanged || options.preserveOverrides ? this.state : undefined);
    const nextInteractiveStates = controls ? { ...controls.interactiveStates } :
      Object.fromEntries(room.interactiveStates.map(c => [c.id, c.defaultStateID]));
    const nextDisabledLuminaires = controls ? [...controls.disabledLuminaires] : [];

    let stagedView: StagedView | null = null;
    let stagedRoom: StagedRoom | null = null;

    try {
      const isXR = this.xrManager.isActive();
      const maxTexSize = this.renderer.capabilities.maxTextureSize || 4096;
      const capAniso = this.renderer.capabilities.getMaxAnisotropy();
      const maxAniso = Math.min(this.isMobile || isXR ? 4 : 16, Math.max(1, capAniso));

      const transfers = this.transfers = new ModelTransfers(roomChanged ? room : null, view, status => {
        this.callbacks.onTransfer?.(status);
        progressMenu?.transferProgress(status.total ? 100 * status.loaded / status.total : 0);
      }, this.isMobile || isXR);

      // Stage new View (always re-stage if view changed or room changed so yaw/ground/keep-out stay exact)
      stagedView = await this.viewRenderer.prepare(view, room, {
        openModel: transfers.view,
        fieldTransfer: transfers.field,
        sharedSky: this.catalog.sharedSky,
        air: nextAir,
        floatTargets: this.pmrem.halfFloat,
        maxTextureSize: maxTexSize,
        maxAnisotropy: maxAniso,
        isMobileOrXR: this.isMobile || isXR,
        sunHour: nextSunHour,
        isCancelled,
      });

      if (isCancelled()) {
        stagedView.dispose();
        return;
      }

      const viewYaw = computeViewRootYawRadians(room, view);
      const sunDir = this.computeSunDirectionFor(room, view, stagedView.sunState);
      const sunColor = this.computeSunColorFor(view, stagedView.sunState);
      const skyTint: Vec3 = stagedView.sunState ? stagedView.sunState.panoramaGrade : [1, 1, 1];

      // Stage new Room off-scene if Room changed
      if (roomChanged) {
        stagedRoom = await this.roomRenderer.prepare(room, {
          openModel: transfers.room,
          openModules: transfers.modules,
          initialControls: nextInteractiveStates,
          envPano: stagedView.activeEnvPano,
          envYaw: viewYaw,
          sunDir,
          sunColor,
          skyTint,
          maxAnisotropy: maxAniso,
          renderer: this.renderer,
          isMobileOrXR: this.isMobile || isXR,
          isCancelled,
        });
      }

      const targetSeat: SeatPoint =
        room.seats.find((s) => s.id === options.seatId) ??
        room.seats.find((s) => s.id === this.state.seatId) ??
        room.seats[0];

      const keepPosition = (!roomChanged || options.preserveOverrides) && !options.board;
      const pose = computeSeatPose(room, targetSeat);
      if (!isCancelled()) {
        await uploadStageTextures(this.renderer, stagedView, stagedRoom, pose,
          scene ?? (keepPosition ? this.state : null), this.camera.aspect, isXR, isCancelled);
      }
      if (isCancelled()) {
        stagedRoom?.dispose();
        stagedView.dispose();
        return;
      }

      const field = stagedRoom?.field ?? this.field;
      if (field) stagedView.sward?.footprint.fit(field,stagedView.viewGroundY);
      if (stagedRoom && field) {
        stagedRoom.interior = captureInterior(stagedRoom.sceneRoot,room,this.renderer,stagedRoom.luminaires);
        stagedRoom.occlusion = addContactShading(stagedRoom.sceneRoot,field,this.waterLight,this.waterLevel,
          this.bounce,this.roomSkyColour);
        const weather = this.weather.mesh.material.uniforms;
        bindWeatherFinish(stagedRoom.sceneRoot,weather,stagedRoom.interior?.uniforms);
        bindSunDepth(stagedRoom.sceneRoot,this.sunLight);
        this.skyAtlas?.bind(stagedRoom.sceneRoot);
        if (stagedRoom.modules) {
          stagedRoom.modules.bindSurfaces(weather,this.waterLight,this.waterLevel,this.bounce,this.roomSkyColour,this.sunLight);
          this.skyAtlas?.bind(stagedRoom.modules.root);
        }
      }
      const contact = stagedRoom?.occlusion ?? this.roomRenderer.occlusion;
      if (contact) {
        const bind = (water: StagedView['waterInstances']) => bindWaterLight(
          water,contact,this.roomRenderer.root,this.sunLight,this.isMobile || isXR);
        bind(stagedView.waterInstances);
        if (stagedRoom) bind(stagedRoom.waterInstances);
      }
      if (view.midground && !stagedView.route)
        bindWeatherFinish(stagedView.worldStageGroup, this.weather.mesh.material.uniforms);

      bindSunDepth(stagedView.worldStageGroup,this.sunLight);

      // === ATOMIC COMMIT POINT (no awaits below — guaranteed consistent state & scene) ===
      if (stagedView.iblTexture) {
        stagedView.iblTexture.mapping = THREE.EquirectangularReflectionMapping;
        const nextRt = this.pmrem.fromEquirectangular(stagedView.iblTexture);
        // The moving sea also samples the original, soft sky image.
        // Its stage owns that texture until the route is unloaded.
        if (!stagedView.route) {
          stagedView.iblTexture.dispose();
          stagedView.iblTexture = null;
        }
        if (this.envRenderTarget) this.envRenderTarget.dispose();
        this.envRenderTarget = nextRt;
        this.skyAtlas?.update(this.renderer,nextRt);
        this.scene.environment = nextRt.texture;
      }

      this.field = field;
      const skyForPools=stagedView.reflection;
      this.viewRenderer.commit(stagedView, viewChanged || !!scene);
      stagedView = null;
      this.skyReturn = undefined;
      this.currentView = view;
      this.state.air = nextAir;
      this.clockTick = this.clockUI = 0;
      this.currentSunState = this.viewRenderer.updateSunHour(nextSunHour, this.state.air);

      if (stagedRoom) {
        this.roomRenderer.commit(stagedRoom);
        stagedRoom = null;
        this.currentRoom = room;
        this.roomHasAnimatedShadows = room.animationNames.length > 0;
      } else {
        this.roomRenderer.updateWaterEnvironment(this.viewRenderer.getEnvPanorama(), viewYaw, sunDir, sunColor, skyTint);
      }

      this.roomRenderer.linkWaterSky(skyForPools);
      const route = this.getJourneyBounds();
      const journey = route
        ? scene?.journey ?? (options.board || (viewChanged && !options.preserveOverrides) ? readJourney(view) : this.state.journey ?? readJourney(view))
        : undefined;
      if (route && journey) {
        journey.time %= route.duration;
        this.viewRenderer.seekJourney(journey.time);
      }
      if (scene || !keepPosition) this.targetFov=scene?.fov ?? 62;
      if (scene || this.state.air.sky!=='fireworks') this.showFrame=undefined;
      if (this.state.air.sky==='fireworks' && (options.autoFrame || (!this.currentSeatPose && this.targetFov===62))) {
        this.frameFireworks(festivalFov);
      }
      const target=scene ?? this.state;
      if (view.blackHole && (options.autoFrame || (!this.currentSeatPose && this.targetFov===62))) {
        this.frameRing(target.vista ? 49 : this.targetFov);
      }
      this.state = {
        ...this.state,
        journey,
        disc: view.blackHole ? (view.id === target.viewId ? target.disc : undefined) ?? readDisc(view) : undefined,
        motionEnabled: options.board ? true : target.motionEnabled,
        vista: keepPosition && target.vista,
        position: keepPosition ? target.position : null,
        flying: keepPosition && target.flying,
        roomEV: target.roomEV,
        lightMode: target.lightMode,
        roomId: room.id,
        viewId: view.id,
        seatId: targetSeat.id,
        sunHour: nextSunHour,
        lightsOn: this.resolveLights(view, target.lightMode, !scene && !viewChanged && target.lightsOn),
        interactiveStates: nextInteractiveStates,
        disabledLuminaires: nextDisabledLuminaires,
        yawDeg: keepPosition ? target.yawDeg : 0,
        pitchDeg: keepPosition ? target.pitchDeg : targetSeat.initialPitchDegrees ?? 0,
      };

      this.currentSeatPose = pose;
      this.roomRenderer.root.visible = !this.state.vista;
      this.viewRenderer.setVista(this.state.vista);
      if (roomChanged || options.board || scene) {
        this.xrManager.resetSnapYaw();
        this.applySeatPose(pose);
      }

      if (scene && this.xrManager.isActive()) {
        // A picked Scene already includes its own sightline and Room visibility.
        // Respect the heading just as on XR entry. Let the wearer look up.
        this.alignFacing = true;
      }
      this.syncEnvironmentLighting();
      this.syncRoomLighting();
      this.roomRenderer.applyInteractiveStates(this.state.interactiveStates, true);

      this.syncTransport();
      this.audio.setVolume(this.state.soundVolume);
      this.audio.setEnabled(this.state.soundEnabled);
      this.audio.setMusicVolume(this.state.musicVolume);
      const roomMusic = (room.sound?.sources ?? []).find((s) => s.role === 'music') ?? null;
      this.music.setRoomTrack(room.id, roomMusic);
      void this.audio.configure(this.state.vista ? null : room.sound ?? null, view.sound ?? null, viewYaw, true);

      this.persistAndNotify();

      // Background idle warmup (one slice per frame while outside XR) so every
      // off-axis landmark texture & shader (e.g. coastal villages outside the
      // train's side windows) is already GPU-resident before entering WebXR and
      // turning the head on Apple Vision Pro.
      const warmGen = txId;
      globalThis.setTimeout(() => {
        if (warmGen !== this.pairLoadGen || this.xrManager.isActive()) return;
        try {
          this.viewRenderer.warmShaders(this.renderer, this.scene, this.camera);
        } catch {
          // Non-fatal warmup.
        }
        const pending: THREE.Texture[] = [];
        const seen = new Set<THREE.Texture>();
        const collectTex = (root: THREE.Object3D) => {
          root.traverse((obj) => {
            if (!(obj instanceof THREE.Mesh)) return;
            for (const mat of Array.isArray(obj.material) ? obj.material : [obj.material]) {
              if (!mat) continue;
              for (const v of Object.values(mat)) {
                if (v instanceof THREE.Texture && v.version && !v.isRenderTargetTexture && !seen.has(v)) {
                  seen.add(v);
                  pending.push(v);
                }
              }
            }
          });
        };
        collectTex(this.viewRenderer.worldGroup);
        if (!this.state.vista) collectTex(this.roomRenderer.root);
        let idx = 0;
        const pump = () => {
          if (warmGen !== this.pairLoadGen || this.xrManager.isActive()) return;
          const start = performance.now();
          while (idx < pending.length && performance.now() - start < 4) {
            try {
              this.renderer.initTexture(pending[idx++]);
            } catch {
              idx++;
            }
          }
          if (idx < pending.length) globalThis.setTimeout(pump, 16);
        };
        if (pending.length) globalThis.setTimeout(pump, 16);
      }, 120);
    } catch (err) {
      // Clean up any partial staged GPU resources; active scene remains untouched!
      stagedRoom?.dispose();
      stagedView?.dispose();

      if (isCancelled()) return;

      loadFailed = true;
      const targetLabel = roomChanged ? room.title : view.title;
      const fallbackLabel = prevRoom && prevView ? (roomChanged ? prevRoom.title : prevView.title) : null;
      const friendlyMsg = summarizeLoadError(targetLabel, fallbackLabel, err);

      if (prevRoom && prevView) {
        // Keep previous pair, state, title, and storage 100% consistent
        this.callbacks.onStateChange(this.getState());
        this.callbacks.onError(friendlyMsg);
      } else {
        // Initial load failed before any pair was rendered: show Retry overlay
        if (this.callbacks.onInitialLoadError) this.callbacks.onInitialLoadError(friendlyMsg);
        else this.callbacks.onError(friendlyMsg);
      }
    } finally {
      if (!isCancelled()) {
        this.transfers?.cancel();
        this.transfers = undefined;
        this.pendingTarget = null;
        this.loading = false;
        this.callbacks.onLoadingChange(false);
        progressMenu?.finishTransfer(loadFailed && this.xrManager.isActive() ? label : undefined);
      }
    }
  }

  private computeSunDirectionFor(room: RoomManifest, view: ViewManifest, sunState: EvaluatedSunState | null): Vec3 {
    const viewYaw = computeViewRootYawRadians(room, view);
    let localDir: Vec3;
    if (sunState) {
      localDir = sunState.directionToSun;
    } else if (view.environment.directSun?.enabled) {
      localDir = azElToDirection(
        view.environment.directSun.azimuthDegrees ?? 45,
        view.environment.directSun.elevationDegrees ?? 28,
      );
    } else {
      localDir = azElToDirection(35, 32);
    }
    return rotateYawY(localDir, viewYaw);
  }

  private computeSunColorFor(view: ViewManifest, sunState: EvaluatedSunState | null): Vec3 {
    if (sunState) return sunState.sunLightColor;
    if (view.environment.condition === 'night') return [0.42, 0.56, 0.88];
    if (view.environment.condition === 'dusk') return [1.0, 0.68, 0.42];
    return [1.0, 0.96, 0.89];
  }

  private getActiveSunDirection(): Vec3 {
    if (!this.currentRoom || !this.currentView) return [0.35, 0.65, -0.65];
    return this.computeSunDirectionFor(this.currentRoom, this.currentView, this.currentSunState);
  }

  private getActiveSunColor(): Vec3 {
    if (!this.currentView) return [1.0, 0.96, 0.89];
    return this.computeSunColorFor(this.currentView, this.currentSunState);
  }

  private syncEnvironmentLighting(automatic = false): void {
    if (!this.currentRoom || !this.currentView) return;
    const env = this.currentView.environment;
    const sunDir = this.getActiveSunDirection();
    const sunCol = this.getActiveSunColor();
    const viewYaw = computeViewRootYawRadians(this.currentRoom, this.currentView);

    this.scene.environmentRotation.set(0, computeViewEnvironmentRotationY(viewYaw), 0);

    // Balanced physical IBL calibration: prevents flat overexposed washout on positive exposureEV Views
    const baseExpEV = clamp(env.exposureEV ?? 0, -2.5, 1.0);
    const sunAmbientEV = this.currentSunState ? this.currentSunState.ambientEV : 0;
    const condScale = env.condition === 'night' ? 0.40 : env.condition === 'dusk' ? 0.68 : 1.0;
    const iblIntensity = clamp(
      Math.pow(2, baseExpEV * 0.52 + sunAmbientEV * 0.55) * .71 * condScale,
      0.12,
      1.12,
    );
    const overcast = this.state.air.weather === 'clear' ? 0 : this.state.air.amount;
    this.airHaze.density = overcast ? .005 + .012 * overcast : 0;
    const visibility = this.currentSunState ? (1 - .93*this.currentSunState.nightSkyVisibility) :
      env.condition === 'night' ? .07 : env.condition === 'dusk' ? .47 : 1;
    this.airHaze.color.setRGB(.26, .34, .44).multiplyScalar(visibility);
    this.weather.configure(this.field, computeViewGroundY(this.currentRoom), this.state.vista, this.state.air, iblIntensity);
    if (!automatic) this.audio.setRain(this.state.air.weather === 'rain' ? this.state.air.amount : 0);
    // Skylight from a large overcast dome reaches under the eaves. A
    // snowfield also returns a broad, cool fill through the windows.
    const snow = this.state.air.weather==='snow' ? overcast : 0;
    this.scene.environmentIntensity = iblIntensity * (1 + .18 * overcast + .31*snow);

    const {min:bmin,max:bmax}=shadowBounds(this.currentRoom);
    const cx = (bmin[0] + bmax[0]) * 0.5;
    const cy = (bmin[1] + bmax[1]) * 0.5;
    const cz = (bmin[2] + bmax[2]) * 0.5;
    const halfSpan = clamp(Math.max(bmax[0] - bmin[0], bmax[2] - bmin[2], bmax[1] - bmin[1]) * 0.65, 7, this.currentRoom.repeatableModules?.length ? 52 : 22);
    if (this.sunLight.shadow.camera.right !== halfSpan) {
      this.sunLight.shadow.camera.left = -halfSpan;
      this.sunLight.shadow.camera.right = halfSpan;
      this.sunLight.shadow.camera.top = halfSpan;
      this.sunLight.shadow.camera.bottom = -halfSpan;
      this.sunLight.shadow.camera.far = halfSpan * 4.5;
      this.sunLight.shadow.camera.updateProjectionMatrix();
    }

    this.sunLight.target.position.set(cx, cy, cz);
    this.sunLight.position.set(
      cx + sunDir[0] * (halfSpan * 2.0),
      cy + Math.max(sunDir[1], 0.001) * (halfSpan * 2.0),
      cz + sunDir[2] * (halfSpan * 2.0),
    );
    this.sunLight.color.setRGB(sunCol[0], sunCol[1], sunCol[2], THREE.LinearSRGBColorSpace);

    let dirIntensity = 0;
    if (this.currentSunState) {
      dirIntensity = clamp((this.currentSunState.sunLightLux / 5000) * 2.1, 0, 2.75);
      if (this.currentSunState.elevationDegrees < -1) dirIntensity = 0;
    } else if (env.directSun?.enabled) {
      const lux = env.directSun.illuminanceLux ?? 5000;
      dirIntensity = clamp((lux / 5000) * 1.95, 0.2, 2.5);
    } else if (env.condition !== 'night') {
      dirIntensity = env.condition === 'overcast' ? 0.42 : 0.95;
    }

    if (!this.currentSunState) dirIntensity *= 1 - .87 * overcast;
    // Sunlit timber and fabric need a full stop of separation from
    // the skylit room. Leave the indoor lamps on their own exposure curve.
    const wet=this.currentView.flexibleMotion?.underwater;
    const refraction=.75/Math.sqrt(.44+.56*sunDir[1]*sunDir[1]);
    this.waterLevel.value = computeViewGroundY(this.currentRoom) + (wet?.surfaceMeters ?? 0);
    this.waterLight.set(sunDir[0]*refraction, sunDir[2]*refraction, wet?.roomInfluence ?? 0, this.elapsed);
    // The source panorama sees an open sky. Inside a room some of its
    // irradiance returns from the floor and walls. Approximate one diffuse
    // bounce, allowing the horizon and eclipse to remove it with the sun.
    const skyRoom=!!env.sunPath?.daySky && !wet;
    const daylight=skyRoom ? THREE.MathUtils.smoothstep(visibility,.08,1) : 0;
    // Our PMREM is the ungraded noon environment. Tint only the energy
    // entering through the openings. Lamp lightmaps and fire stay local.
    const amber=this.currentSunState?.goldenLight ?? 0;
    this.roomSkyColour.set(1-.09*amber,1-.31*amber,1-.54*amber);
    const fill=daylight*(.13*iblIntensity+.21*THREE.MathUtils.smoothstep(dirIntensity,.08,2.5));
    this.bounce.set(fill*(.97+.19*sunCol[0]),fill*(.83+.17*sunCol[1]),fill*(.67+.18*sunCol[2]),
      daylight*(.63-.26*overcast));
    this.sunLight.intensity = dirIntensity * 1.84;
    // A sunset must not change the shader variant of every material at
    // once. Keep the depth binding, fade out its influence and stop
    // refreshing it while there is no directional illumination.
    const sun = this.sunLight;
    sun.castShadow = !!env.sunPath || dirIntensity > .15;
    const hadShadows = sun.shadow.intensity > 0;
    sun.shadow.intensity = env.sunPath ? THREE.MathUtils.smoothstep(dirIntensity * sunCol[0], .01, .23) : 1;
    const clockMoved = this.state.air.cycle && this.shadowAge > (this.xrManager.isActive() ? .2 : .055);
    const refresh = sun.shadow.intensity > 0 && (!hadShadows || !automatic || clockMoved);
    if (sun.castShadow && (!sun.shadow.map || refresh)) {
      this.renderer.shadowMap.needsUpdate = true;
      this.shadowAge = 0;
    }

    // Restrained interior bounce preserves deep architectural shadow contrast; warm hint under dark night skies
    const warmth = this.state.lightsOn
      ? env.condition === 'night' ? 1 : 1 - THREE.MathUtils.smoothstep(iblIntensity, .23, .37)
      : 0;
    const darkInteriorWarmBoost = warmth * .08;
    this.hemiLight.color.setHex(0xc8dcff).lerp(this.warmSkyFill, warmth);
    this.hemiLight.intensity = clamp(iblIntensity * (.23 + .41*overcast + .56*snow)
      + darkInteriorWarmBoost, .06, .72);

    const skyTint: Vec3 = this.currentSunState ? this.currentSunState.panoramaGrade : [1, 1, 1];
    this.roomRenderer.updateWaterEnvironment(this.viewRenderer.getEnvPanorama(), viewYaw, sunDir, sunCol, skyTint, this.state.air.weather === 'rain' ? overcast : 0);
  }

  private syncRoomLighting(): void {
    this.roomRenderer.applyLightingState({
      lightsOn: this.state.lightsOn,
      roomEV: this.state.roomEV,
      disabledLuminaires: new Set(this.state.disabledLuminaires),
      activeSeatId: this.state.seatId,
    });
  }

  private stopGlide(wait = false) {
    this.glide.reset(wait);
    this.pinch.release(false);
    this.shade.mesh.visible = false;
  }

  private applySeatPose(pose: SeatPose): void {
    this.rebase = null;
    // Flush held inputs only. A new press after a cut may happen before
    // the next frame, particularly on a low refresh-rate display.
    this.stopGlide(this.xrManager.isActive());
    this.navigation.clear();
    if (this.state.position) this.feet.fromArray(this.state.position);
    else if (this.state.vista && this.currentRoom) this.feet.set(0, computeViewGroundY(this.currentRoom), 0);
    else this.feet.set(pose.x, pose.floorY, pose.z);
    this.departureY = pose.floorY;
    this.visualFloor = this.feet.y;
    if (this.xrManager.isActive()) {
      this.alignHead = true;
      this.alignWait = 0;
      this.alignSettle = 0;
      this.alignedLocalY = NaN;
      const eye = pose.eyeY - pose.floorY;
      this.rigOffset.set(0, this.xrManager.getReferenceSpaceType() === 'local' ? eye : 0, 0);
      this.xrRig.position.copy(this.feet).add(this.rigOffset);
      this.xrRig.rotation.set(0, pose.yawRadians + this.xrManager.getSnapYawOffset(), 0);
      this.camera.position.set(0, 0, 0);
      this.camera.rotation.set(0, 0, 0);
      this.xrRig.updateMatrixWorld(true);
      return;
    }

    this.alignHead = this.alignFacing = false;
    this.alignWait = this.alignSettle = 0;
    this.alignedLocalY = NaN;
    this.xrRig.position.set(0, 0, 0);
    this.xrRig.rotation.set(0, 0, 0);

    // Do not fly through furniture, walls or other floors to change seats.
    this.camera.position.copy(this.feet);
    this.camera.position.y += pose.eyeY - pose.floorY;
    this.targetYawRad = this.currentYawRad = pose.yawRadians - THREE.MathUtils.degToRad(this.state.yawDeg);
    this.targetPitchRad = this.currentPitchRad = THREE.MathUtils.degToRad(this.state.pitchDeg);
  }

  private rotateLook(yaw: number, pitch: number): void {
    if (!this.currentSeatPose) return;
    this.targetYawRad += yaw;
    this.targetPitchRad = clamp(this.targetPitchRad + pitch, -1.3962634, 1.3962634);
    const angle = this.currentSeatPose.yawRadians - this.targetYawRad;
    this.state.yawDeg = THREE.MathUtils.radToDeg(Math.atan2(Math.sin(angle), Math.cos(angle)));
    this.state.pitchDeg = THREE.MathUtils.radToDeg(this.targetPitchRad);
  }

  private navigate(delta: number, xr: boolean, startYaw: number): void {
    const pose = this.currentSeatPose;
    if (!pose || !this.field || this.loading) {
      this.stopGlide();
      return;
    }
    const input = this.navigation;
    const axis = xr ? this.xrManager.movement : input.move;
    const hand = xr && this.pinch.active;
    const up = hand ? this.pinch.lift : xr ? this.xrManager.lift : input.lift;
    const eye = pose.eyeY - pose.floorY;
    const d = this.glide.advance(delta, hand ? this.pinch.right : axis.x,
      hand ? this.pinch.forward : axis.y, up, hand ? this.pinch.yaw : startYaw, !xr && input.fast, xr);
    if (d.lengthSq() > 0) {
      if (xr) this.spatialMenu?.dismissLauncher();
      this.travel(this.feet,d);
      const firstStep = !this.state.position;
      this.state.position = this.feet.toArray(this.state.position ?? [0, 0, 0]);
      if (firstStep) this.callbacks.onStateChange(this.getState());
    }
    if (this.state.position) {
      // Do not let vertical motion linger after the stick is released.
      if (this.state.flying || this.state.vista || !this.glide.settings.autoSteps ||
          this.glide.settings.motion==='steps') this.visualFloor=this.feet.y;
      else this.visualFloor += (this.feet.y - this.visualFloor) * (1 - Math.exp(-16 * delta));
      if (!xr) this.camera.position.set(this.feet.x, this.visualFloor + eye, this.feet.z);
    }
    if (xr) {
      this.xrRig.position.copy(this.feet).add(this.rigOffset);
      this.xrRig.position.y = this.visualFloor + this.rigOffset.y;
    }
  }

  private tick(): void {
    const interval = this.clock.getDelta();
    const delta = Math.min(interval, 0.1);
    if (interval > .25 && (this.glide.active || this.pinch.active)) this.stopGlide(true);
    // Only scene time pauses. Input and the XR rig stay live.
    if (this.state.motionEnabled) {
      this.elapsed += delta;
      this.advanceClock(delta);
    }

    this.frameAccumMs += delta * 1000;
    this.frameCount++;
    if (this.frameAccumMs >= 500) {
      this.measuredFrameMs = this.frameAccumMs / this.frameCount;
      this.measuredFps = 1000 / Math.max(0.1, this.measuredFrameMs);
      this.frameAccumMs = 0;
      this.frameCount = 0;
    }

    const isXR = this.xrManager.isActive();
    if (isXR) {
      if (!this.head.sample(this.renderer.xr.getCamera())) {
        this.stopGlide(true);
        return;
      }
      const local = this.head.position;
      if (this.rebase && this.currentSeatPose) {
        const p = this.rebase;
        this.xrManager.resetSnapYaw(p.yaw - this.currentSeatPose.yawRadians - this.head.heading);
        this.xrRig.rotation.y = this.currentSeatPose.yawRadians + this.xrManager.getSnapYawOffset();
        this.rigOffset.set(p.x, p.y, p.z).sub(this.displacement.copy(local).applyQuaternion(this.xrRig.quaternion));
        // A real floor continues to define standing height on Quest. On visionOS or
        // seated (`local`) space the runtime may reset the vertical origin too.
        if (this.xrManager.getReferenceSpaceType() !== 'local' && local.y >= 0.75 && !isVisionOSBrowser()) {
          this.rigOffset.y = 0;
        }
        this.rebase = null;
      }
      if (this.alignFacing && this.currentSeatPose) {
        this.alignFacing = false;
        this.xrManager.resetSnapYaw(-THREE.MathUtils.degToRad(this.state.yawDeg) - this.head.heading);
        this.xrRig.rotation.y = this.currentSeatPose.yawRadians + this.xrManager.getSnapYawOffset();
      }
      this.trackedHead.copy(local).applyQuaternion(this.xrRig.quaternion);
      const startYaw = this.xrRig.rotation.y + this.head.heading;
      this.xrManager.pollInput(delta, this.currentSeatPose?.yawRadians ?? 0, this.xrRig,
        this.head.elevation);
      let poseJumped = false;
      if (this.alignHead) {
        this.trackedHead.copy(local).applyQuaternion(this.xrRig.quaternion);
        const seatEye = this.currentSeatPose ? this.currentSeatPose.eyeY - this.currentSeatPose.floorY : 1.25;
        // VisionOS Safari can deliver an uninitialized (0, 0, 0) eye pose on the
        // first frame(s) of `local-floor` before floor tracking settles to ~1.2–1.6 m.
        // Wait up to 0.35 s for a real non-zero floor height before locking rigOffset.y
        // and anchoring SpatialMenu so we never double-add seatEye on top of local.y.
        // While waiting at local.y≈0, keep rigOffset.y = seatEye so the user starts at
        // eye height rather than flashing on the floor.
        const waitingForFloorPose =
          this.xrManager.getReferenceSpaceType() === 'local-floor' &&
          Math.abs(local.y) < 0.05 &&
          this.alignWait < 0.35;
        if (waitingForFloorPose) {
          this.alignWait += delta;
          this.rigOffset.set(-this.trackedHead.x, seatEye, -this.trackedHead.z);
        } else {
          const alignVertical =
            this.xrManager.getReferenceSpaceType() === 'local' ||
            local.y < 0.75 ||
            (isVisionOSBrowser() && !this.state.position);
          const rigY = alignVertical ? seatEye - local.y : 0;
          this.rigOffset.set(-this.trackedHead.x, rigY, -this.trackedHead.z);
          this.alignedLocalY = local.y;
          this.alignSettle = 3.0;
          this.alignHead = false;
        }
      } else if (this.alignSettle > 0) {
        this.alignSettle = Math.max(0, this.alignSettle - delta);
        // Catch any delayed ARKit floor-origin discontinuity (e.g. 0 -> 1.4 m) during
        // the first 3 s after session start and re-sync eye height + floating UI.
        if (
          Number.isFinite(this.alignedLocalY) &&
          Math.abs(local.y - this.alignedLocalY) > 0.25 &&
          !this.state.flying
        ) {
          const seatEye = this.currentSeatPose ? this.currentSeatPose.eyeY - this.currentSeatPose.floorY : 1.25;
          const alignVertical =
            this.xrManager.getReferenceSpaceType() === 'local' ||
            local.y < 0.75 ||
            (isVisionOSBrowser() && !this.state.position);
          this.rigOffset.y = alignVertical ? seatEye - local.y : 0;
          this.alignedLocalY = local.y;
          poseJumped = true;
        }
      }
      if (this.spatialMenu?.open) this.pinch.release(false);
      const handTurn = this.pinch.takeTurn();
      if (handTurn) this.xrManager.snap(handTurn, this.currentSeatPose?.yawRadians ?? 0, this.xrRig);
      this.navigate(delta, true, startYaw);
      this.xrRig.updateMatrixWorld(true);
      this.renderer.xr.updateCamera(this.camera);
      if (poseJumped) this.spatialMenu?.reanchor();
      if(this.spatialMenu?.aiming && this.field) this.spatialMenu.target.update(this.field,this.camera);
      if (!this.alignHead) this.spatialMenu?.update(delta);
      this.spatialMenu?.syncQuadLayer(this.xrRig, this.renderer.xr.getFrame?.());
    } else {
      this.navigation.read();
      const look = this.navigation.look;
      const heading = this.currentYawRad;
      const turn = this.glide.turn(look.x,look.y,delta);
      if (turn) {
        // The ordinary drag camera remains continuous. Do not ease through
        // a snapped view or alter the locked movement bearing with it.
        if (Math.abs(turn)===1) {
          this.rotateLook(-turn*snapAngle,0);
          this.currentYawRad = this.targetYawRad;
        } else {
          this.rotateLook(0,Math.sign(turn)*snapAngle*.5);
          this.currentPitchRad = this.targetPitchRad;
        }
      }
      this.navigate(delta, false, heading);
      const damp = 1 - Math.exp(-14 * delta);
      let dyaw = this.targetYawRad - this.currentYawRad;
      while (dyaw > Math.PI) dyaw -= Math.PI * 2;
      while (dyaw < -Math.PI) dyaw += Math.PI * 2;
      this.currentYawRad += dyaw * damp;
      this.currentPitchRad += (this.targetPitchRad - this.currentPitchRad) * damp;

      this.camera.rotation.y = this.currentYawRad;
      this.camera.rotation.x = this.currentPitchRad;
      this.camera.rotation.z = 0;

      if (Math.abs(this.camera.fov - this.targetFov) > 0.02) {
        this.camera.fov += (this.targetFov - this.camera.fov) * damp;
        this.camera.updateProjectionMatrix();
      }
      this.camera.updateMatrixWorld(false);
    }

    // XRManager has copied the headset pose onto this rig-parented camera.
    // Updating the unparented ArrayCamera here would discard the rig transform.
    const activeCam = this.camera;
    activeCam.getWorldPosition(this.tmpCamWorldPos);
    const blocked = this.blockedOpening;
    if (this.roomRenderer.updateOpenings(this.state.motionEnabled ? delta : Infinity,
      this.state.vista ? undefined : this.tmpCamWorldPos)) {
      this.renderer.shadowMap.needsUpdate = true;
      this.weather.refreshRoof();
    }
    if (blocked !== this.blockedOpening) {
      this.callbacks.onStateChange(this.getState());
      this.spatialMenu?.notify();
    }

    const trip = this.state.journey, route = this.viewRenderer.getRoute();
    if (trip && route && this.state.motionEnabled && !trip.paused) {
      trip.time = (trip.time + delta * trip.speed) % route.duration;
      this.viewRenderer.seekJourney(trip.time);
      this.journeyUI += delta;
      if (this.journeyUI > .1) {
        this.journeyUI = 0;
        this.spatialMenu?.journeyTick(trip.time);
        this.callbacks.onTimeChange?.(this.state);
      }
    }
    this.viewRenderer.update(this.renderer, this.elapsed, delta, this.tmpCamWorldPos, this.state.motionEnabled, activeCam, this.state.air, this.state.disc);
    if (this.currentRoom?.repeatableModules) {
      // visionOS can report 1000 m on the active session while Three's camera still says 3600.
      const farClip = isXR ? this.renderer.xr.getSession()?.renderState.depthFar : undefined;
      this.roomRenderer.updateModuleVisibility(this.tmpCamWorldPos, this.airHaze.density, farClip ?? activeCam.far);
    }
    if (!this.state.vista) this.roomRenderer.update(this.renderer, this.elapsed, delta, activeCam, this.state.motionEnabled);
    this.waterLight.w=this.elapsed;
    this.weather.update(this.elapsed, this.tmpCamWorldPos, this.state.motionEnabled ? delta : 0,
      route?.velocity, trip && !trip.paused ? trip.speed : 0);
    if (this.state.air.weather === 'rain') {
      const eye=this.tmpCamWorldPos;
      this.audio.setRain(this.state.air.amount,
        !this.state.vista && this.field ? this.field.shelter(eye.x,eye.y,eye.z) : 0);
    }
    const air=this.state.air;
    this.audio.showSound(air.sky==='fireworks' && air.playing && this.state.motionEnabled && !this.loading
      ? air.progress*showSeconds : null);
    this.audio.updateListener(activeCam);

    if (this.roomHasAnimatedShadows && this.state.motionEnabled &&
        this.sunLight.castShadow && this.sunLight.shadow.intensity > 0 && !isXR) {
      this.renderer.shadowMap.needsUpdate = true;
    }

    this.shade.update(this.glide,isXR,this.head.forward,this.xrRig.quaternion);
    this.renderer.render(this.scene, this.camera);
  }

  private bindInputEvents(): void {
    const dom = this.renderer.domElement;

    dom.addEventListener('pointerdown', (e) => {
      if (!this.currentSeatPose || this.xrManager.isActive()) return;
      if (e.button !== 0 && e.pointerType === 'mouse') return;
      this.activeTouches.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (this.activeTouches.size === 2) {
        const pts = [...this.activeTouches.values()];
        this.pinchStartDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        this.pinchStartFov = this.targetFov;
        this.isDragging = false;
        return;
      }

      this.isDragging = true;
      this.activePointerId = e.pointerId;
      this.lastPointerX = e.clientX;
      this.lastPointerY = e.clientY;
      dom.setPointerCapture(e.pointerId);
      dom.classList.add('is-dragging');
    });

    dom.addEventListener('pointermove', (e) => {
      if (this.activeTouches.has(e.pointerId)) {
        this.activeTouches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      }
      if (this.activeTouches.size === 2 && this.pinchStartDist > 10) {
        const pts = [...this.activeTouches.values()];
        const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        const ratio = this.pinchStartDist / Math.max(10, dist);
        this.showFrame=undefined;
        this.targetFov = clampFov(this.pinchStartFov * ratio, !!this.state.disc || this.state.air.sky==='fireworks');
        return;
      }
      if (!this.isDragging || e.pointerId !== this.activePointerId) return;

      const dx = e.clientX - this.lastPointerX;
      const dy = e.clientY - this.lastPointerY;
      this.lastPointerX = e.clientX;
      this.lastPointerY = e.clientY;

      const sens = 0.0036 * (this.targetFov / 62);
      this.rotateLook(dx * sens, dy * sens);
    });

    const endPointer = (e: PointerEvent) => {
      this.activeTouches.delete(e.pointerId);
      if (e.pointerId === this.activePointerId) {
        this.isDragging = false;
        this.activePointerId = null;
        dom.classList.remove('is-dragging');
      }
    };
    dom.addEventListener('pointerup', endPointer);
    dom.addEventListener('pointercancel', endPointer);
    dom.addEventListener('lostpointercapture', endPointer);

    dom.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        if (!this.currentSeatPose || this.xrManager.isActive()) return;
        const units = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? dom.clientHeight : 1;
        this.showFrame=undefined;
        this.targetFov = clampFov(this.targetFov * Math.exp(e.deltaY * units * .00060), !!this.state.disc || this.state.air.sky==='fireworks');
      },
      { passive: false },
    );

    dom.addEventListener('dblclick', () => {
      if (!this.currentSeatPose || this.xrManager.isActive()) return;
      // Keep the point of interest under the loupe. Returning to a seat
      // (R) is a separate action, including while observing an eclipse.
      if(this.state.air.sky==='fireworks') this.frameFireworks(festivalFov);
      else this.targetFov = 62;
    });

    window.addEventListener('resize', this.handleResize);
  }

  private persistAndNotify(): void {
    this.spatialMenu?.notify();
    savePersistedState(this.state);
    this.callbacks.onStateChange(this.getState());
  }

  public dispose(): void {
    this.pairLoadGen++;
    this.transfers?.cancel();
    window.removeEventListener('resize', this.handleResize);
    this.navigation.dispose();
    this.shade.dispose();
    this.renderer.setAnimationLoop(null);
    this.xrManager.dispose();
    this.spatialMenu?.dispose();
    this.audio.dispose();
    this.weather.dispose();
    this.roomRenderer.dispose();
    this.viewRenderer.dispose();
    if (this.envRenderTarget) this.envRenderTarget.dispose();
    this.sunLight.shadow.dispose();
    this.skyAtlas?.dispose();
    this.pmrem.dispose();
    this.renderer.dispose();
  }
}
