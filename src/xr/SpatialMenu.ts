import { lastPlaceTab, placeTabs, rememberPlaceTab } from '../core/placeTab';
import { t } from '../i18n';
import { glideGroups, glideSwitches, paceTitle, paceValue, steeringHint } from '../ui/GlideOptions';
import { scenes, savedScenes, type Scene } from '../core/scenes';
import type { InputLayout } from './InputLayout';
import { travel } from '../core/navigation';
import { LandingTarget } from './LandingTarget';
import { PlaceThumbnails } from './PlaceThumbnails';
import { SpatialQuadLayer, type XRRendererForLayer } from './SpatialQuadLayer';
import { type Action, type Setting, roomSettings, outdoorSettings, playbackSettings } from './Adjustments';
import { journeyTime } from '../core/journey';
import * as THREE from 'three';
import { canShow, defaultDayCycle, hasNightSky, hasWeather, hasSurf, isTimedSky, type SkyMode } from '../core/atmosphere';
import type { CatalogData } from '../types/catalog';
import type { ViewerSessionState } from '../core/state';
import type { LocusEngine } from '../engine/LocusEngine';
import {
  CANVAS_H,
  CANVAS_W,
  COLORS,
  DPR,
  LAYOUT,
  LOGICAL_H,
  LOGICAL_W,
  PANEL_HEIGHT,
  PANEL_WIDTH,
  containsRect,
  drawCountdownRing,
  drawGlassPanel,
  drawIcon,
  drawPill,
  drawSegmentedTrack,
  drawText,
  spatialFont,
  type IconName,
  type Rect,
} from './SpatialTheme';

type Choice = { x: number; y: number; w: number; h: number; action: () => void; label?: string };
type Mode = 'hidden' | 'bar' | 'menu' | 'dismissHint' | 'guide' | 'landing' | 'transfer';
type DockTab = 'places' | 'seat' | 'light' | 'ride' | 'sky' | 'help' | 'settings';
type SkySubTab = 'sky' | 'weather';
type SettingsSubTab = 'glide' | 'audio' | 'controls';

interface SceneMeta {
  id: string;
  room: string;
  view: string;
  weather: string;
  sky: string;
}

type ExtendedInputLayout = InputLayout & {
  isAVP?: boolean;
  isQuestController?: boolean;
  menuButtonLabel?: string;
};

const DISMISS_DURATION = 3.0;
const DISMISS_FADE = 0.45;
const RING_REDRAW_INTERVAL = 1 / 12;
const ROW_H = 50;
const ROW_GAP = 14;
const QUEST_GUIDE_KEY = 'locus-web.vr-quest-guide-seen';
const AVP_GUIDE_KEY = 'locus-web.vr-avp-guide-seen';
let questGuideSeenMemory = false;
let avpGuideSeenMemory = false;

export function resetQuestGuideMemory(): void {
  questGuideSeenMemory = false;
  avpGuideSeenMemory = false;
}

function readGuideSeen(kind: 'quest' | 'avp'): boolean {
  if (kind === 'quest' ? questGuideSeenMemory : avpGuideSeenMemory) return true;
  const key = kind === 'quest' ? QUEST_GUIDE_KEY : AVP_GUIDE_KEY;
  try {
    return typeof localStorage !== 'undefined' && typeof localStorage.getItem === 'function' &&
      localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}

function writeGuideSeen(kind: 'quest' | 'avp'): void {
  if (kind === 'quest') questGuideSeenMemory = true;
  else avpGuideSeenMemory = true;
  const key = kind === 'quest' ? QUEST_GUIDE_KEY : AVP_GUIDE_KEY;
  try {
    if (typeof localStorage !== 'undefined' && typeof localStorage.setItem === 'function') {
      localStorage.setItem(key, '1');
    }
  } catch {
    // Private browsing or unavailable storage.
  }
}

/**
 * One high-DPI binocular glass plane, anchored once in world space. Both
 * controllers and transient gaze rays resolve to the same logical canvas
 * coordinates (1080 × 740 backed at 2× = 2160 × 1480).
 */
export class SpatialMenu {
  private readonly canvas = document.createElement('canvas');
  private readonly ctx: CanvasRenderingContext2D;
  private readonly map: THREE.CanvasTexture;
  readonly panel: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  private readonly cursors: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>[] = [];
  private readonly gazeCursor: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>;
  private transientRay: THREE.Object3D | null = null;
  private gazeHovered = -1;
  private readonly local = new THREE.Matrix4();
  private readonly relative = new THREE.Matrix4();
  private readonly point = new THREE.Vector3();
  private readonly direction = new THREE.Vector3();
  private collection: Scene[] = [];
  private sceneMeta: SceneMeta[] = [];
  private readonly actions: Choice[] = [];
  private readonly hovered: number[];
  private shownGuidance = -1;
  private shownMenu?: InputLayout['menu'];
  private shownSticks?: InputLayout['sticks'];
  private shownQuest = false;
  private shownAvp = false;
  private shownMenuLabel = '';

  private activeTab: DockTab = 'places';
  private placesSubTab = 0; // 0: Scenes, 1: Rooms, 2: Views
  private activeSceneId: string | null = null;
  private skySubTab: SkySubTab = 'sky';
  private settingsSubTab: SettingsSubTab = 'glide';
  private overlay: 'steps' | null = null;
  private scrollOffset = 0;
  private maxScroll = 0;
  private firstArrival = true;

  private stride = 0.75;
  private atLimit = false;
  private stepLabel = '';
  private feedback = 0;

  private readonly thumbnails = new PlaceThumbnails(() => {
    if (this.mode === 'menu' && !this.overlay && this.activeTab === 'places') this.dirty = true;
  });

  private displayedSecond = -1;
  private dirty = false;
  private hint = 0;
  private dismissTimer = 0;
  private dismissRedrawAccum = 0;
  private pending = false;
  readonly target = new LandingTarget();
  private canLand = false;
  private selectingRay: THREE.Object3D | null = null;
  private mode: Mode = 'hidden';
  private transferLabel = '';
  private transferDelay = 0;
  private percent = 0;
  private readonly destination = new THREE.Vector3();
  private readonly rotation = new THREE.Quaternion();
  private message = '';
  private sheetBounds: Rect = {
    x: LAYOUT.sheet.x,
    y: LAYOUT.sheet.y,
    w: LAYOUT.sheet.w,
    h: LAYOUT.sheet.h,
  };
  private dockBounds: Rect = {
    x: (LOGICAL_W - 880) / 2,
    y: LAYOUT.dock.y,
    w: 880,
    h: LAYOUT.dock.h,
  };
  private onboardingBounds: Rect | null = null;
  private onboardingKind: 'quest' | 'avp' | null = null;
  private questGuideSeen = readGuideSeen('quest');
  private avpGuideSeen = readGuideSeen('avp');
  private brandIcon: HTMLImageElement | null = null;
  private brandIconReady = false;
  private lastHitX = -1;
  private lastHitY = -1;
  private readonly quadLayer = new SpatialQuadLayer();
  private canvasChangedSinceUpload = false;
  private readonly layerDots: Array<{ x: number; y: number; color: string; visible: boolean }> = [];

  constructor(
    private readonly engine: LocusEngine,
    private readonly catalog: CatalogData,
    private readonly camera: THREE.Camera,
    private readonly controllers: THREE.Object3D[],
    private readonly inputs: InputLayout,
  ) {
    this.hovered = controllers.map(() => -1);
    this.canvas.width = CANVAS_W;
    this.canvas.height = CANVAS_H;
    this.ctx = this.canvas.getContext('2d')!;
    if (typeof this.ctx.setTransform !== 'function' && typeof this.ctx.scale === 'function') {
      this.ctx.scale(DPR, DPR);
    }
    this.map = new THREE.CanvasTexture(this.canvas);
    this.map.colorSpace = THREE.SRGBColorSpace;
    // Mipmaps + trilinear + anisotropic filtering eliminate bilinear minification
    // mush on Quest 3 when sampling the 2160×1480 UI canvas into stereo viewports.
    this.map.generateMipmaps = true;
    this.map.minFilter = THREE.LinearMipmapLinearFilter;
    this.map.magFilter = THREE.LinearFilter;
    const maxAniso =
      (engine as unknown as { renderer?: { capabilities?: { getMaxAnisotropy?: () => number } } })
        .renderer?.capabilities?.getMaxAnisotropy?.() ?? 4;
    this.map.anisotropy = Math.min(8, Math.max(1, maxAniso));
    if (typeof Image !== 'undefined') {
      const icon = new Image();
      icon.decoding = 'async';
      icon.onload = () => {
        this.brandIconReady = icon.naturalWidth > 0;
        if (this.panel.visible) this.dirty = true;
      };
      icon.src = '/app-icon.png';
      this.brandIcon = icon;
    }
    const panelMaterial = new THREE.MeshBasicMaterial({
      map: this.map,
      transparent: true,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
      fog: false,
    });
    // Negative mip LOD bias (-0.85) keeps WebGL2 trilinear sampling in Mip 0/1
    // (2160×1480 / 1080×740) instead of blurring into Mip 2 (540×370) in stereo VR.
    panelMaterial.customProgramCacheKey = () => 'spatial-menu-sharp-mip';
    panelMaterial.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace(
        'texture2D( map, vMapUv )',
        'texture2D( map, vMapUv, -0.85 )',
      );
    };
    this.panel = new THREE.Mesh(
      new THREE.PlaneGeometry(PANEL_WIDTH, PANEL_HEIGHT),
      panelMaterial,
    );
    this.panel.name = 'Locus spatial controls';
    this.panel.renderOrder = 22;
    this.panel.visible = false;
    for (let i = 0; i < this.controllers.length; i++) {
      this.layerDots.push({ x: -1, y: -1, color: '#ffd59b', visible: false });
      const dot = new THREE.Mesh(
        new THREE.RingGeometry(0.0045, 0.0093, 32),
        new THREE.MeshBasicMaterial({
          color: 0xffd59b,
          toneMapped: false,
          fog: false,
          transparent: true,
          depthTest: false,
          depthWrite: false,
        }),
      );
      dot.visible = false;
      // A dark inner and outer edge retain contrast over both the gold
      // selected text and a bright scene behind the panel.
      const rim = new THREE.Mesh(
        new THREE.RingGeometry(0.0025, 0.0116, 32),
        new THREE.MeshBasicMaterial({
          color: 0x091322,
          toneMapped: false,
          fog: false,
          transparent: true,
          depthTest: false,
          depthWrite: false,
        }),
      );
      rim.renderOrder = 23;
      dot.add(rim);
      dot.renderOrder = 24;
      this.panel.add(dot);
      this.cursors.push(dot);
    }
    this.gazeCursor = new THREE.Mesh(
      new THREE.RingGeometry(0.004, 0.0085, 32),
      new THREE.MeshBasicMaterial({
        color: 0xffd59b,
        toneMapped: false,
        fog: false,
        transparent: true,
        opacity: 0.9,
        depthTest: false,
        depthWrite: false,
      }),
    );
    this.gazeCursor.visible = false;
    const gazeRim = new THREE.Mesh(
      new THREE.RingGeometry(0.0022, 0.0108, 32),
      new THREE.MeshBasicMaterial({
        color: 0x091322,
        toneMapped: false,
        fog: false,
        transparent: true,
        opacity: 0.7,
        depthTest: false,
        depthWrite: false,
      }),
    );
    gazeRim.renderOrder = 23;
    this.gazeCursor.add(gazeRim);
    this.gazeCursor.renderOrder = 24;
    this.panel.add(this.gazeCursor);
  }

  get usesQuadLayer(): boolean {
    return this.quadLayer.active;
  }

  attachQuadLayer(renderer: XRRendererForLayer): boolean {
    const active = this.quadLayer.attach(renderer, this.canvas);
    this.panel.material.visible = !active;
    if (active) {
      for (const c of this.cursors) c.visible = false;
      this.gazeCursor.visible = false;
      this.dirty = true;
    }
    return active;
  }

  detachQuadLayer(): void {
    this.quadLayer.detach();
    this.panel.material.visible = true;
    for (const d of this.layerDots) d.visible = false;
  }

  syncQuadLayer(xrRig: THREE.Group, frame: XRFrame | null | undefined): void {
    if (!this.quadLayer.active) return;
    const ok = this.quadLayer.sync(this.panel, xrRig, frame, this.canvas, this.canvasChangedSinceUpload);
    this.canvasChangedSinceUpload = false;
    if (!ok) {
      this.panel.material.visible = true;
      this.dirty = true;
    }
  }

  /** Receives the live AVP transient-pointer world ray during pinch-down so the targeted button highlights immediately. */
  setTransientRay(ray: THREE.Object3D | null): void {
    this.transientRay = ray;
    if (!ray) {
      this.gazeCursor.visible = false;
      if (this.gazeHovered !== -1) {
        this.gazeHovered = -1;
        this.dirty = true;
      }
      return;
    }
    if (this.pointable) {
      if (this.dirty) this.draw();
      this.gazeCursor.material.opacity = 0.95;
      this.gazeCursor.material.color.setHex(0xffd59b);
      const hit = this.hit(ray, this.gazeCursor);
      if (hit !== this.gazeHovered) {
        this.gazeHovered = hit;
        this.dirty = true;
      }
      if (this.dirty) this.draw();
    }
  }

  private get extInputs(): ExtendedInputLayout {
    return this.inputs as ExtendedInputLayout;
  }

  private get isQuest(): boolean {
    return Boolean(this.extInputs.isQuestController) || this.inputs.sticks !== 'none';
  }

  private get isAVPDevice(): boolean {
    return Boolean(this.extInputs.isAVP) || this.inputs.gazePinch;
  }

  private get menuButtonLabel(): string {
    return this.extInputs.menuButtonLabel || this.inputs.opener;
  }

  /** True when the wearer is in open space (hidden or showing the non-blocking dismiss countdown). */
  get inSpace(): boolean {
    return (this.mode === 'hidden' || this.mode === 'dismissHint') && !this.pending;
  }

  private hasUnackedOnboarding(): boolean {
    if (this.isQuest && !this.questGuideSeen && !this.inputs.walkPad && !this.inputs.turnPad) return true;
    if (!this.isQuest && this.isAVPDevice && !this.avpGuideSeen) return true;
    return false;
  }

  dismissLauncher(): void {
    // Never auto-dismiss while the user is still reading the unacknowledged
    // first-time tutorial and testing movement sticks / buttons / gestures.
    if (this.mode === 'bar' && !this.hasUnackedOnboarding()) this.hide(true);
  }

  get aiming(): boolean {
    return this.mode === 'landing';
  }

  get pointable(): boolean {
    return this.mode === 'bar' || this.mode === 'menu';
  }

  get open(): boolean {
    return this.mode === 'menu' || this.aiming;
  }

  begin(): void {
    this.overlay = null;
    this.activeTab = 'places';
    this.placesSubTab = Math.max(0, placeTabs.indexOf(lastPlaceTab()));
    this.activeSceneId = null;
    this.skySubTab = 'sky';
    this.settingsSubTab = 'glide';
    this.scrollOffset = 0;
    this.maxScroll = 0;
    this.firstArrival = true;
    this.questGuideSeen = readGuideSeen('quest');
    this.avpGuideSeen = readGuideSeen('avp');
    this.onboardingBounds = null;
    this.onboardingKind = null;
    this.dismissTimer = 0;
    this.dismissRedrawAccum = 0;
    this.panel.material.opacity = 1;
    this.collection = [...scenes(this.catalog), ...savedScenes(this.catalog)];
    this.sceneMeta = this.collection.map((scene) => {
      const p = new URLSearchParams(scene.search);
      return {
        id: scene.id,
        room: p.get('room') ?? '',
        view: p.get('view') ?? '',
        weather: p.get('weather') ?? 'clear',
        sky: p.get('sky') ?? 'original',
      };
    });
    this.pending = true;
  }

  reanchor(): void {
    if (this.panel.visible && this.pointable) this.anchor();
  }

  private anchor(): void {
    // Don't inherit roll, and keep the panel reachable if invoked while looking up.
    const dir = this.camera.getWorldDirection(this.direction);
    // The Dock sits near the bottom of the 740px canvas (y = 650, ~15° below panel
    // center at 1.32 m). Lifting panel center by +0.16 rad (+9.2°) places the Dock at
    // a comfortable -6° just below eye level and centers the Tutorial card & "Got it"
    // button right at eye level instead of sinking near the floor.
    const lift = this.mode === 'dismissHint' ? -0.02 : 0.16;
    const pitch = THREE.MathUtils.clamp(Math.asin(dir.y), -0.42, 0.35) + lift;
    this.panel.rotation.set(pitch, Math.atan2(-dir.x, -dir.z), 0, 'YXZ');
    this.camera.getWorldPosition(this.panel.position);
    // Anchor at 1.32 m (~13% more angular pixels per glyph on Quest while staying
    // comfortably beyond the 1.2 m vergence-accommodation comfort floor).
    this.panel.position.add(dir.set(0, 0, -1.32).applyQuaternion(this.panel.quaternion));
    this.panel.updateMatrixWorld(true);
    this.local.copy(this.panel.matrixWorld).invert();
    this.panel.material.opacity = 1;
    this.panel.visible = true;
    this.hovered.fill(-1);
    this.gazeHovered = -1;
    this.gazeCursor.visible = false;
    this.dirty = true;
    this.pending = false;
  }

  back(): void {
    if (this.overlay) {
      this.overlay = null;
      this.dirty = true;
    } else if (this.mode === 'landing') {
      this.hide(true);
    } else {
      this.hide();
    }
  }

  /** Smoothly scrolls the active sheet (e.g. Places card grid) in logical pixels. */
  scroll(deltaY: number): void {
    if (this.mode !== 'menu' || this.overlay) return;
    if (this.dirty) this.draw();
    if (this.maxScroll <= 0 || !Number.isFinite(deltaY) || deltaY === 0) return;
    const next = THREE.MathUtils.clamp(this.scrollOffset + deltaY, 0, this.maxScroll);
    if (next !== this.scrollOffset) {
      this.scrollOffset = next;
      this.dirty = true;
    }
  }

  private acknowledgeOnboarding(): void {
    const kind: 'quest' | 'avp' | null =
      this.onboardingKind ?? (this.isQuest ? 'quest' : this.isAVPDevice ? 'avp' : null);
    if (kind === 'quest') this.questGuideSeen = true;
    else if (kind === 'avp') this.avpGuideSeen = true;
    if (kind) writeGuideSeen(kind);
    this.onboardingKind = null;
    this.onboardingBounds = null;
    if (this.mode === 'menu' && this.activeTab === 'help') {
      this.mode = 'bar';
      this.activeTab = 'places';
    }
    this.dirty = true;
  }

  private openTab(tab: DockTab, sub?: { places?: number; sky?: SkySubTab; settings?: SettingsSubTab }): void {
    this.firstArrival = false;
    this.overlay = null;
    const sameTab =
      this.mode === 'menu' &&
      this.activeTab === tab &&
      (sub?.sky === undefined || this.skySubTab === sub.sky) &&
      (sub?.settings === undefined || this.settingsSubTab === sub.settings);
    if (sameTab) {
      this.mode = 'bar';
      this.hovered.fill(-1);
      this.dirty = true;
      return;
    }
    const tabChanged = this.activeTab !== tab;
    this.activeTab = tab;
    if (sub?.places !== undefined) {
      this.placesSubTab = sub.places;
      if (placeTabs[sub.places]) rememberPlaceTab(placeTabs[sub.places]);
    } else if (tab === 'places') {
      this.placesSubTab = Math.max(0, placeTabs.indexOf(lastPlaceTab()));
    }
    if (sub?.sky !== undefined) this.skySubTab = sub.sky;
    if (sub?.settings !== undefined) this.settingsSubTab = sub.settings;
    if (tabChanged || sub?.places !== undefined || sub?.sky !== undefined || sub?.settings !== undefined) {
      this.scrollOffset = 0;
      this.maxScroll = 0;
    }
    this.dismissTimer = 0;
    const wasHidden = this.mode !== 'bar' && this.mode !== 'menu';
    this.mode = 'menu';
    if (wasHidden || !this.panel.visible || this.outOfReach()) {
      this.anchor();
    } else {
      this.panel.material.opacity = 1;
      this.hovered.fill(-1);
      this.dirty = true;
    }
  }

  // Keep a readable menu anchored in the world. If it is out of sight,
  // a deliberate menu press brings it back without turning the wearer.
  private outOfReach(): boolean {
    const toPanel = this.camera.getWorldPosition(this.point).sub(this.panel.position).negate();
    const distance = toPanel.length();
    return (
      distance < 0.45 ||
      distance > 2.8 ||
      this.camera.getWorldDirection(this.direction).dot(toPanel) < distance * 0.6
    );
  }

  toggle(): void {
    if (this.mode === 'menu' && this.outOfReach()) {
      this.anchor();
      return;
    }
    if (this.open) {
      this.hide();
      return;
    }
    this.firstArrival = false;
    this.dismissTimer = 0;
    this.dismissRedrawAccum = 0;
    const wasBar = this.mode === 'bar' && this.panel.visible && !this.outOfReach();
    if (!wasBar && this.hasUnackedOnboarding()) {
      this.activeTab = 'help';
    }
    this.mode = 'menu';
    if (wasBar) {
      this.panel.material.opacity = 1;
      this.hovered.fill(-1);
      this.dirty = true;
    } else {
      this.anchor();
    }
  }

  // Keep the live scene visible until the new pair is ready. Anchor the small
  // status strip once and never move it with the head or steal an open menu.
  startTransfer(label: string): void {
    if (this.mode === 'transfer') this.hide(true);
    this.transferLabel = label;
    this.percent = 0;
    this.transferDelay = 0.32;
  }

  transferProgress(percent: number): void {
    // Each redraw uploads a canvas texture for both eyes.
    const step = Math.floor(percent / 5) * 5;
    if (step === this.percent) return;
    this.percent = step;
    if (this.mode === 'transfer') this.dirty = true;
  }

  finishTransfer(error?: string): void {
    this.transferDelay = 0;
    if (this.mode === 'transfer') this.hide(true);
    if (error && !this.open) {
      this.transferLabel = error;
      this.hint = 5;
      this.percent = -1;
      this.mode = 'transfer';
      this.anchor();
    }
  }

  journeyTick(seconds: number): void {
    if (
      this.mode === 'menu' &&
      !this.overlay &&
      this.activeTab === 'ride' &&
      Math.floor(seconds) !== this.displayedSecond
    ) {
      this.dirty = true;
    }
  }

  notify(message = ''): void {
    this.message = message;
    if (this.pointable || this.open) this.dirty = true;
  }

  hide(silent = false): void {
    const prevMode = this.mode;
    this.overlay = null;
    this.target.hide();
    this.pending = false;
    this.hovered.fill(-1);
    this.gazeHovered = -1;
    this.transientRay = null;
    for (const cursor of this.cursors) cursor.visible = false;
    this.gazeCursor.visible = false;

    if (!silent && (prevMode === 'bar' || prevMode === 'menu')) {
      this.firstArrival = false;
      this.mode = 'dismissHint';
      this.dismissTimer = DISMISS_DURATION;
      this.dismissRedrawAccum = 0;
      if (!this.panel.visible || this.outOfReach()) {
        this.anchor();
      } else {
        this.panel.material.opacity = 1;
        this.panel.visible = true;
        this.dirty = true;
      }
      return;
    }

    this.mode = 'hidden';
    this.dismissTimer = 0;
    this.dismissRedrawAccum = 0;
    this.panel.material.opacity = 1;
    this.panel.visible = false;
  }

  private isInsideMenuSurface(x: number, y: number): boolean {
    if (this.mode === 'bar') {
      const d = this.dockBounds;
      // Forgiving 14px halo around the floating dock so hand/gaze pinches near
      // the dock edge don't accidentally dismiss the bar into open space.
      if (x >= d.x - 14 && x <= d.x + d.w + 14 && y >= d.y - 14 && y <= d.y + d.h + 14) return true;
      const g = this.onboardingBounds;
      if (g) {
        if (containsRect(g, x, y)) return true;
        if (y > g.y + g.h && y < d.y && x >= Math.min(g.x, d.x) && x <= Math.max(g.x + g.w, d.x + d.w)) return true;
      }
      return false;
    }
    if (this.mode === 'menu') {
      if (this.overlay === 'steps') {
        return containsRect(LAYOUT.steps, x, y);
      }
      const s = this.sheetBounds;
      const d = this.dockBounds;
      if (containsRect(s, x, y) || containsRect(d, x, y)) return true;
      // 24px gap between the active Sheet bottom and the floating Dock is inert (-2).
      const gapLeft = Math.min(s.x, d.x);
      const gapRight = Math.max(s.x + s.w, d.x + d.w);
      if (y > s.y + s.h && y < d.y && x >= gapLeft && x <= gapRight) return true;
      return false;
    }
    return false;
  }

  /** True when `ray` currently points inside the visible menu surface (button or glass body). */
  isPointingAtMenu(ray: THREE.Object3D): boolean {
    if (!this.pointable || !ray.visible) return false;
    if (this.dirty) this.draw();
    return this.hit(ray) !== -1;
  }

  private hit(ray: THREE.Object3D, cursor?: THREE.Mesh): number {
    if (cursor) cursor.visible = false;
    this.lastHitX = -1;
    this.lastHitY = -1;
    if (!ray.visible) return -1;
    ray.updateWorldMatrix(true, false);
    this.relative.multiplyMatrices(this.local, ray.matrixWorld);
    const d = this.direction.set(0, 0, -1).transformDirection(this.relative);
    const p = this.point.setFromMatrixPosition(this.relative);
    if (d.z >= -0.01 || p.z < 0) return -1;
    p.addScaledVector(d, -p.z / d.z);
    const x = LOGICAL_W * (0.5 + p.x / PANEL_WIDTH);
    const y = LOGICAL_H * (0.5 - p.y / PANEL_HEIGHT);
    if (x < 0 || x > LOGICAL_W || y < 0 || y > LOGICAL_H || !this.isInsideMenuSurface(x, y)) return -1;
    this.lastHitX = x;
    this.lastHitY = y;
    if (cursor) {
      cursor.position.set(p.x, p.y, 0.001);
      cursor.visible = true;
    }
    for (let i = 0; i < this.actions.length; i++) {
      const b = this.actions[i];
      if (x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h) return i;
    }
    // Forgiving edge snap for hand/gaze pinches inside the dock, onboarding card,
    // or sheet body (keeping the 24px Sheet-to-Dock gap strictly inert).
    const onTutorialCard =
      (this.mode === 'bar' && this.onboardingBounds !== null && containsRect(this.onboardingBounds, x, y)) ||
      (this.mode === 'menu' && this.activeTab === 'help' && containsRect(this.sheetBounds, x, y));
    const snapRadius = onTutorialCard
      ? 18
      : this.mode === 'bar'
        ? 10
        : this.mode === 'menu' &&
            (this.overlay === 'steps'
              ? containsRect(LAYOUT.steps, x, y)
              : containsRect(this.sheetBounds, x, y) || containsRect(this.dockBounds, x, y))
          ? 6
          : 0;
    if (snapRadius > 0) {
      let best = -1;
      let bestDistSq = snapRadius * snapRadius;
      for (let i = 0; i < this.actions.length; i++) {
        const b = this.actions[i];
        const dx = x < b.x ? b.x - x : x > b.x + b.w ? x - (b.x + b.w) : 0;
        const dy = y < b.y ? b.y - y : y > b.y + b.h ? y - (b.y + b.h) : 0;
        const d2 = dx * dx + dy * dy;
        if (d2 <= bestDistSq) {
          bestDistSq = d2;
          best = i;
        }
      }
      if (best >= 0) return best;
    }
    // Padding and the Sheet-to-Dock gap are intentionally inert.
    return -2;
  }

  select(ray: THREE.Object3D | null, allowGaze: boolean): boolean {
    // Losing a controller pose is never a request to select whatever the
    // user is looking at. A trigger may still summon the panel from idle.
    if (!allowGaze && !ray?.visible) {
      if (this.mode === 'bar' || this.mode === 'hidden' || this.mode === 'dismissHint') this.toggle();
      return true;
    }
    if (this.aiming) {
      if (this.target.accepts(ray)) this.engine.confirmLanding();
      this.hide(true);
      return true;
    }
    if (!this.pointable) {
      if (this.mode !== 'transfer') this.toggle();
      return true;
    }
    if (this.dirty) this.draw();
    // Only an explicit gaze select can substitute the camera for the ray.
    const activeRay = ray?.visible ? ray : this.camera;
    let index = this.hit(activeRay);
    // Absorb slight finger-closing wrist jolt when pinching with a tracked hand:
    // if the pinch slipped onto nearby inert padding within 24px of the button
    // that was hovered on the immediately preceding frame, keep that target.
    if (index === -2 && ray && this.lastHitX >= 0) {
      const slot = this.controllers.indexOf(ray);
      const prev = slot >= 0 ? this.hovered[slot] : -1;
      if (prev >= 0 && prev < this.actions.length) {
        const b = this.actions[prev];
        const dx = this.lastHitX < b.x ? b.x - this.lastHitX : this.lastHitX > b.x + b.w ? this.lastHitX - (b.x + b.w) : 0;
        const dy = this.lastHitY < b.y ? b.y - this.lastHitY : this.lastHitY > b.y + b.h ? this.lastHitY - (b.y + b.h) : 0;
        if (dx * dx + dy * dy <= 24 * 24) index = prev;
      }
    }
    if (index === -1 && (this.mode === 'bar' || this.outOfReach())) {
      if (this.mode === 'bar' && !this.outOfReach()) this.hide();
      else this.toggle();
      return true;
    }
    if (index >= 0) {
      const source = ray?.userData.inputSource as XRInputSource | undefined;
      // A transient pointer only exists during a pinch. Use the head
      // vector for the preview between two such gestures.
      this.selectingRay = ray?.visible && source?.targetRayMode === 'tracked-pointer' ? ray : null;
      this.actions[index].action();
      this.selectingRay = null;
      this.dirty = true;
    }
    return true;
  }

  // Selecting an event must never rotate the user's head. A short-lived
  // marker at a comfortable disparity points towards it until it is in view.
  guide(direction: THREE.Vector3): void {
    this.hide(true);
    this.destination.copy(direction).normalize();
    this.mode = 'guide';
    this.hint = 8;
    this.dirty = true;
    this.panel.visible = true;
    this.update(0);
  }

  private guideFrame(dt: number): void {
    const q = this.camera.getWorldQuaternion(this.panel.quaternion);
    const d = this.direction.copy(this.destination).applyQuaternion(this.rotation.copy(q).invert());
    const angle = Math.acos(THREE.MathUtils.clamp(-d.z, -1, 1));
    this.hint -= dt;
    if (this.hint <= 0 || angle < 0.17) {
      this.hide(true);
      return;
    }
    // One glyph in the shared world, independent of either viewport's FOV.
    const theta = Math.atan2(d.y, d.x);
    const r = 0.61 * THREE.MathUtils.smoothstep(angle, 0.08, 0.59);
    this.camera.getWorldPosition(this.panel.position);
    this.panel.position.add(this.point.set(r * Math.cos(theta), r * Math.sin(theta), -1.65).applyQuaternion(q));
    this.panel.rotateZ(theta - Math.PI / 2);
    this.panel.material.opacity = THREE.MathUtils.smoothstep(angle, 0.17, 0.48) * Math.min(1, this.hint * 1.5);
  }

  update(dt: number): void {
    if (this.feedback > 0 && (this.feedback -= dt) <= 0 && this.overlay === 'steps') this.dirty = true;
    const quest = this.isQuest;
    const avp = this.isAVPDevice;
    const menuLbl = this.menuButtonLabel;
    if (
      this.shownMenu !== this.inputs.menu ||
      this.shownSticks !== this.inputs.sticks ||
      this.shownGuidance !== this.inputs.guidance ||
      this.shownQuest !== quest ||
      this.shownAvp !== avp ||
      this.shownMenuLabel !== menuLbl
    ) {
      this.shownGuidance = this.inputs.guidance;
      this.shownMenu = this.inputs.menu;
      this.shownSticks = this.inputs.sticks;
      this.shownQuest = quest;
      this.shownAvp = avp;
      this.shownMenuLabel = menuLbl;
      if (this.mode === 'bar' || this.mode === 'menu' || this.mode === 'dismissHint') this.dirty = true;
    }
    if (this.pending) {
      this.mode = 'bar';
      this.anchor();
    }
    if (this.transferDelay > 0) {
      this.transferDelay -= dt;
      if (this.transferDelay <= 0 && (this.mode === 'hidden' || this.mode === 'bar' || this.mode === 'dismissHint')) {
        this.dismissTimer = 0;
        this.mode = 'transfer';
        this.anchor();
      }
    }
    if (this.mode === 'transfer') {
      if (this.percent < 0 && (this.hint -= dt) <= 0) {
        this.hide(true);
        return;
      }
      if (this.dirty) this.draw();
      return;
    }
    if (this.mode === 'dismissHint') {
      if (dt > 0) {
        this.dismissTimer -= dt;
        this.dismissRedrawAccum += dt;
      }
      if (this.dismissTimer <= 0) {
        this.hide(true);
        return;
      }
      this.panel.material.opacity =
        this.dismissTimer < DISMISS_FADE ? Math.max(0, this.dismissTimer / DISMISS_FADE) : 1;
      if (this.dirty || this.dismissRedrawAccum >= RING_REDRAW_INTERVAL || (this.quadLayer.active && this.dismissTimer < DISMISS_FADE)) {
        this.dismissRedrawAccum = 0;
        this.draw();
      }
      return;
    }
    if (this.mode === 'hidden') return;
    if (this.aiming) {
      const valid = !!this.target.destination;
      if (this.canLand !== valid) {
        this.canLand = valid;
        this.dirty = true;
      }
      if (this.dirty) this.draw();
      return;
    }
    if (this.mode === 'guide') {
      this.guideFrame(dt);
      if (this.dirty && this.panel.visible) this.draw();
      return;
    }
    if (this.pointable) {
      let anyController = false;
      const useQuad = this.quadLayer.active;
      for (let i = 0; i < this.controllers.length; i++) {
        const ray = this.controllers[i],
          cursor = this.cursors[i],
          dot = this.layerDots[i];
        cursor.visible = false;
        let hit = -1;
        let dotVisible = false;
        let dotX = -1;
        let dotY = -1;
        let dotColor = '#ffd59b';
        if (this.inputs.showPointer(ray.userData.inputSource)) {
          anyController = true;
          hit = this.hit(ray, useQuad ? undefined : cursor);
          const isLeft = ray.userData.inputSource.handedness === 'left';
          if (useQuad) {
            if (hit !== -1 && this.lastHitX >= 0) {
              dotVisible = true;
              dotX = this.lastHitX;
              dotY = this.lastHitY;
              dotColor = isLeft ? '#fafcff' : '#ffd59b';
            }
          } else if (cursor.visible) {
            cursor.material.color.setHex(isLeft ? 0xfafcff : 0xffd59b);
          }
        }
        if (dot) {
          if (
            dot.visible !== dotVisible ||
            (dotVisible && (Math.abs(dot.x - dotX) > 0.75 || Math.abs(dot.y - dotY) > 0.75 || dot.color !== dotColor))
          ) {
            dot.visible = dotVisible;
            dot.x = dotX;
            dot.y = dotY;
            dot.color = dotColor;
            if (useQuad) this.dirty = true;
          }
        }
        if (hit !== this.hovered[i]) {
          this.hovered[i] = hit;
          this.dirty = true;
        }
      }

      // Only show the transient-pointer reticle during an active eye-gaze pinch
      // when no tracked hand or controller rays are driving the live cursors.
      // Never project a head-locked dot onto the panel while idle.
      this.gazeCursor.visible = false;
      let nextGazeHit = -1;
      if (!anyController && this.isAVPDevice && this.transientRay) {
        this.gazeCursor.material.opacity = 0.95;
        this.gazeCursor.material.color.setHex(0xffd59b);
        nextGazeHit = this.hit(this.transientRay, useQuad ? undefined : this.gazeCursor);
      }
      if (nextGazeHit !== this.gazeHovered) {
        this.gazeHovered = nextGazeHit;
        this.dirty = true;
      }
    }
    if (this.dirty) this.draw();
  }

  private register(x: number, y: number, w: number, h: number, action: () => void, label?: string): boolean {
    const idx = this.actions.length;
    const hover = this.gazeHovered === idx || this.hovered.includes(idx);
    this.actions.push({ x, y, w, h, action, label });
    return hover;
  }

  private pillButton(
    x: number,
    y: number,
    w: number,
    h: number,
    [title, action, active]: Action,
    opts?: { r?: number; fontSize?: number; icon?: IconName; danger?: boolean; ghost?: boolean; literal?: boolean },
  ): void {
    const hover = this.register(x, y, w, h, action, title);
    const r = opts?.r ?? Math.min(14, h / 2);
    drawPill(this.ctx, x, y, w, h, r, {
      active,
      hover,
      danger: opts?.danger,
      ghost: opts?.ghost,
    });
    const textColor = opts?.danger && hover ? COLORS.dangerText : active ? COLORS.accent : COLORS.text;
    const caption = opts?.literal ? title : t(title);
    const size = opts?.fontSize ?? 15;
    if (opts?.icon) {
      const iconSize = 18;
      if (!caption) {
        drawIcon(this.ctx, opts.icon, x + w / 2, y + h / 2, iconSize, textColor, 1.9);
      } else {
        this.ctx.font = spatialFont(size, active ? 600 : 500);
        const tw = Math.min(this.ctx.measureText(caption).width, w - 40);
        const total = iconSize + 7 + tw;
        const startX = x + (w - total) / 2;
        drawIcon(this.ctx, opts.icon, startX + iconSize / 2, y + h / 2, iconSize, textColor, 1.9);
        drawText(this.ctx, caption, startX + iconSize + 7, y + h / 2, {
          size,
          weight: active ? 600 : 500,
          color: textColor,
          align: 'left',
          maxWidth: w - 40,
        });
      }
    } else {
      drawText(this.ctx, caption, x + w / 2, y + h / 2, {
        size,
        weight: active ? 600 : 500,
        color: textColor,
        maxWidth: w - 20,
      });
    }
  }

  private drawSegmentedControl(
    x: number,
    y: number,
    w: number,
    h: number,
    items: Action[],
    opts?: { fontSize?: number; literal?: boolean },
  ): void {
    const pad = 4;
    const r = Math.min(14, h / 2);
    drawSegmentedTrack(this.ctx, x, y, w, h, r);
    const gap = 4;
    const itemW = (w - pad * 2 - gap * (items.length - 1)) / Math.max(1, items.length);
    const itemH = h - pad * 2;
    const itemR = Math.max(8, r - 3);
    items.forEach((item, i) => {
      const ix = x + pad + i * (itemW + gap);
      const iy = y + pad;
      const [title, action, active] = item;
      const hover = this.register(ix, iy, itemW, itemH, action, title);
      drawPill(this.ctx, ix, iy, itemW, itemH, itemR, { active, hover, ghost: true });
      const caption = opts?.literal ? title : t(title);
      drawText(this.ctx, caption, ix + itemW / 2, iy + itemH / 2, {
        size: opts?.fontSize ?? 14.5,
        weight: active ? 600 : 500,
        color: active ? COLORS.accent : hover ? COLORS.text : COLORS.muted,
        maxWidth: itemW - 14,
      });
    });
  }

  /** Anchors the floating glass sheet bottom-up directly above the 24px gap over the Dock. */
  private beginSheet(desiredHeight: number): Rect {
    const h = Math.round(THREE.MathUtils.clamp(desiredHeight, 180, LAYOUT.sheet.h));
    const y = LAYOUT.dock.y - LAYOUT.sheetGap - h;
    const rect: Rect = { x: LAYOUT.sheet.x, y, w: LAYOUT.sheet.w, h };
    this.sheetBounds = rect;
    drawGlassPanel(this.ctx, rect.x, rect.y, rect.w, rect.h, LAYOUT.sheet.r, 'sheet');
    return rect;
  }

  /** Resolves which Scene card matches the currently loaded Room/View/atmosphere. */
  private resolveActiveSceneId(state: ViewerSessionState): string | null {
    if (state.vista) return null;
    if (this.activeSceneId) {
      const explicit = this.sceneMeta.find((m) => m.id === this.activeSceneId);
      if (explicit && explicit.room === state.roomId && explicit.view === state.viewId) {
        return explicit.id;
      }
    }
    const pairMatches = this.sceneMeta.filter((m) => m.room === state.roomId && m.view === state.viewId);
    if (!pairMatches.length) return null;
    const exact = pairMatches.find((m) => m.weather === state.air.weather && m.sky === state.air.sky);
    return (exact ?? pairMatches[0]).id;
  }

  /** Maps the active solar hour to the nearest Time-of-day preset when not cycling. */
  private activeTimePreset(state: ViewerSessionState): 'dawn' | 'day' | 'dusk' | 'night' | null {
    if (state.sunHour === null || state.air.cycle || isTimedSky(state.air.sky)) return null;
    const h = ((state.sunHour % 24) + 24) % 24;
    if (h >= 4.5 && h < 8.5) return 'dawn';
    if (h >= 8.5 && h < 16.5) return 'day';
    if (h >= 16.5 && h < 20.5) return 'dusk';
    return 'night';
  }

  /** Renders the floating bottom glass pill dock in both `bar` and `menu` modes. */
  private drawDock(): void {
    const e = this.engine;
    const s = e.getState();
    const hasRide = Boolean(e.getJourneyBounds());

    type NavDef = { id: string; label: string; icon: IconName; active: boolean; action: () => void };
    const navItems: NavDef[] = [
      {
        id: 'places',
        label: 'Places',
        icon: 'places',
        active: this.mode === 'menu' && this.activeTab === 'places',
        action: () => this.openTab('places'),
      },
      {
        id: 'seat',
        label: 'Seat',
        icon: 'seat',
        active: this.mode === 'menu' && this.activeTab === 'seat',
        action: () => this.openTab('seat'),
      },
      {
        id: 'light',
        label: 'Light',
        icon: 'light',
        active: this.mode === 'menu' && this.activeTab === 'light',
        action: () => this.openTab('light'),
      },
    ];
    if (hasRide) {
      navItems.push({
        id: 'ride',
        label: 'Ride',
        icon: 'ride',
        active: this.mode === 'menu' && this.activeTab === 'ride',
        action: () => this.openTab('ride'),
      });
    }
    navItems.push({
      id: 'sky',
      label: 'Sky',
      icon: 'sky',
      active: this.mode === 'menu' && this.activeTab === 'sky',
      action: () => this.openTab('sky'),
    });

    const outerPad = 12;
    const navGap = 6;
    const utilGap = 6;
    const navBtnH = 56;
    const iconBtnSize = 46; // Sleeker circular diameter matching pill vertical inset
    const navW = hasRide ? 104 : 114;
    const exitW = 114;
    const dividerMainBlock = 25; // 12px left + 1px hairline + 12px right
    const dividerCloseBlock = 21; // 10px left + 1px hairline + 10px right

    const totalW = Math.min(
      LAYOUT.dock.maxW,
      outerPad * 2 +
        navItems.length * navW +
        (navItems.length - 1) * navGap +
        dividerMainBlock +
        iconBtnSize * 3 +
        exitW +
        utilGap * 3 +
        dividerCloseBlock +
        iconBtnSize,
    );
    const dockX = Math.round((LOGICAL_W - totalW) / 2);
    const dockY = LAYOUT.dock.y;
    const dockH = LAYOUT.dock.h;
    this.dockBounds = { x: dockX, y: dockY, w: totalW, h: dockH };

    drawGlassPanel(this.ctx, dockX, dockY, totalW, dockH, LAYOUT.dock.r, 'dock');

    let cx = dockX + outerPad;
    const navY = dockY + Math.round((dockH - navBtnH) / 2);
    const iconY = dockY + Math.round((dockH - iconBtnSize) / 2);

    // Primary navigation pills (gold active state reserved strictly for the open sheet tab)
    navItems.forEach((item, idx) => {
      const hover = this.register(cx, navY, navW, navBtnH, item.action, item.label);
      drawPill(this.ctx, cx, navY, navW, navBtnH, navBtnH / 2, { active: item.active, hover, ghost: true });
      const color = item.active ? COLORS.accent : COLORS.text;
      const label = t(item.label);
      const labelSize = 15;
      this.ctx.font = spatialFont(labelSize, item.active ? 600 : 500);
      const tw = Math.min(this.ctx.measureText(label).width, navW - 36);
      const iconSize = 18.5;
      const contentW = iconSize + 7 + tw;
      const startX = cx + (navW - contentW) / 2;
      drawIcon(this.ctx, item.icon, startX + iconSize / 2, navY + navBtnH / 2, iconSize, color, 1.9);
      drawText(this.ctx, label, startX + iconSize + 7, navY + navBtnH / 2, {
        size: labelSize,
        weight: item.active ? 600 : 500,
        color,
        align: 'left',
        maxWidth: navW - 36,
      });
      cx += navW + (idx < navItems.length - 1 ? navGap : 0);
    });

    // Hairline divider 1 (between sheet tabs and utility controls)
    this.ctx.save();
    this.ctx.fillStyle = COLORS.divider;
    this.ctx.fillRect(cx + 12, dockY + 22, 1, dockH - 44);
    this.ctx.restore();
    cx += dividerMainBlock;

    // Sound quick toggle (neutral icon — never wears the open-tab gold ring)
    const soundHover = this.register(cx, iconY, iconBtnSize, iconBtnSize, () => e.setSoundEnabled(!s.soundEnabled), 'Sound');
    drawPill(this.ctx, cx, iconY, iconBtnSize, iconBtnSize, iconBtnSize / 2, {
      hover: soundHover,
      ghost: true,
    });
    drawIcon(
      this.ctx,
      s.soundEnabled ? 'soundOn' : 'soundOff',
      cx + iconBtnSize / 2,
      iconY + iconBtnSize / 2,
      19,
      s.soundEnabled ? COLORS.text : soundHover ? COLORS.textSoft : COLORS.dim,
      1.9,
    );
    cx += iconBtnSize + utilGap;

    // Controls tutorial / Help button (re-opens the visual guide anytime)
    const helpActive = (this.mode === 'menu' && this.activeTab === 'help') || (this.mode === 'bar' && this.onboardingBounds !== null);
    const helpHover = this.register(cx, iconY, iconBtnSize, iconBtnSize, () => this.openTab('help'), 'Help');
    drawPill(this.ctx, cx, iconY, iconBtnSize, iconBtnSize, iconBtnSize / 2, {
      active: helpActive,
      hover: helpHover,
      ghost: true,
    });
    drawIcon(
      this.ctx,
      'help',
      cx + iconBtnSize / 2,
      iconY + iconBtnSize / 2,
      19,
      helpActive ? COLORS.accent : COLORS.text,
      1.95,
    );
    cx += iconBtnSize + utilGap;

    // Settings gear (gold active ring ONLY when Settings sheet is open)
    const settingsActive = this.mode === 'menu' && this.activeTab === 'settings';
    const settingsHover = this.register(cx, iconY, iconBtnSize, iconBtnSize, () => this.openTab('settings'), 'Settings');
    drawPill(this.ctx, cx, iconY, iconBtnSize, iconBtnSize, iconBtnSize / 2, {
      active: settingsActive,
      hover: settingsHover,
      ghost: true,
    });
    drawIcon(
      this.ctx,
      'settings',
      cx + iconBtnSize / 2,
      iconY + iconBtnSize / 2,
      19,
      settingsActive ? COLORS.accent : COLORS.text,
      1.9,
    );
    cx += iconBtnSize + utilGap;

    // Exit VR (AVP `rectangle.portrait.and.arrow.right` icon + label, warm/red hover)
    const exitHover = this.register(
      cx,
      navY,
      exitW,
      navBtnH,
      () => {
        void e.exitVR();
      },
      'Exit VR',
    );
    drawPill(this.ctx, cx, navY, exitW, navBtnH, navBtnH / 2, {
      hover: exitHover,
      danger: true,
      ghost: true,
    });
    const exitColor = exitHover ? COLORS.dangerText : COLORS.text;
    const exitLabel = t('Exit VR');
    const exitSize = 15;
    this.ctx.font = spatialFont(exitSize, 500);
    const exitTw = Math.min(this.ctx.measureText(exitLabel).width, exitW - 34);
    const exitContentW = 18.5 + 7 + exitTw;
    const exitStartX = cx + (exitW - exitContentW) / 2;
    drawIcon(this.ctx, 'exitVR', exitStartX + 9.25, navY + navBtnH / 2, 18.5, exitColor, 1.9);
    drawText(this.ctx, exitLabel, exitStartX + 25.5, navY + navBtnH / 2, {
      size: exitSize,
      weight: 500,
      color: exitColor,
      align: 'left',
      maxWidth: exitW - 34,
    });
    cx += exitW;

    // Hairline divider 2 (prevents mis-clicking Exit VR when closing the Dock)
    this.ctx.save();
    this.ctx.fillStyle = COLORS.divider;
    this.ctx.fillRect(cx + 10, dockY + 24, 1, dockH - 48);
    this.ctx.restore();
    cx += dividerCloseBlock;

    // Compact circular Close button (triggers 3-second countdown dismiss hint)
    const closeHover = this.register(cx, iconY, iconBtnSize, iconBtnSize, () => this.hide(), 'Close');
    drawPill(this.ctx, cx, iconY, iconBtnSize, iconBtnSize, iconBtnSize / 2, { hover: closeHover, ghost: true });
    drawIcon(
      this.ctx,
      'close',
      cx + iconBtnSize / 2,
      iconY + iconBtnSize / 2,
      17.5,
      closeHover ? COLORS.text : COLORS.muted,
      2.0,
    );
  }

  /** Draws the rounded official Locus app icon onto the VR canvas when loaded. */
  private drawBrandMark(x: number, y: number, size: number, radius = 7): boolean {
    if (!this.brandIconReady || !this.brandIcon) return false;
    const c = this.ctx;
    c.save();
    c.beginPath();
    c.roundRect(x, y, size, size, radius);
    c.clip();
    c.drawImage(this.brandIcon, x, y, size, size);
    c.restore();
    c.save();
    c.beginPath();
    c.roundRect(x + 0.5, y + 0.5, size - 1, size - 1, radius);
    c.strokeStyle = 'rgba(255, 255, 255, 0.22)';
    c.lineWidth = 1;
    c.stroke();
    c.restore();
    return true;
  }

  /** Visual Controller / Gesture guide card — shown automatically on first visit until acked, or anytime via `?` on the Dock. */
  private drawOnboarding(forced = false): boolean {
    const showQuest = this.isQuest && !this.inputs.walkPad && !this.inputs.turnPad && (forced || !this.questGuideSeen);
    const showAvp = !showQuest && (this.isAVPDevice || forced) && (forced || !this.avpGuideSeen);
    if (!showQuest && !showAvp) {
      this.onboardingBounds = null;
      this.onboardingKind = null;
      return false;
    }

    const kind: 'quest' | 'avp' = showQuest ? 'quest' : 'avp';
    this.onboardingKind = kind;

    const c = this.ctx;
    const w = 900;
    const h = 330;
    const x = Math.round((LOGICAL_W - w) / 2);
    const y = LAYOUT.dock.y - h - 20;
    const rect = { x, y, w, h };
    if (forced) {
      this.sheetBounds = rect;
      this.onboardingBounds = null;
    } else {
      this.onboardingBounds = rect;
    }

    drawGlassPanel(c, x, y, w, h, 26, 'sheet');

    // Header: Locus logo + title + subtle guide badge
    const padX = 28;
    const hasLogo = this.drawBrandMark(x + padX, y + 18, 30, 8);
    const titleX = x + padX + (hasLogo ? 42 : 0);
    drawText(c, t(showQuest ? 'Controller Controls' : 'Gesture Controls'), titleX, y + 33, {
      size: 21,
      weight: 650,
      color: COLORS.text,
      align: 'left',
      maxWidth: 480,
    });
    const badge = forced && (kind === 'quest' ? this.questGuideSeen : this.avpGuideSeen) ? 'Controls' : 'First-time guide';
    drawText(c, t(badge), x + w - padX, y + 33, {
      size: 14,
      weight: 500,
      color: COLORS.muted,
      align: 'right',
      maxWidth: 240,
    });

    c.save();
    c.fillStyle = COLORS.hairline;
    c.fillRect(x + padX, y + 64, w - padX * 2, 1);
    c.restore();

    const drawKeyRow = (
      colX: number,
      rowY: number,
      keycap: string,
      desc: string,
      highlight = false,
    ) => {
      const capW = 114;
      const capH = 34;
      drawPill(c, colX, rowY - capH / 2, capW, capH, 10, { active: highlight });
      drawText(c, t(keycap), colX + capW / 2, rowY, {
        size: 14,
        weight: 650,
        color: highlight ? COLORS.accentBright : COLORS.text,
        maxWidth: capW - 12,
      });
      drawText(c, t(desc), colX + capW + 14, rowY, {
        size: 15,
        weight: highlight ? 650 : 550,
        color: highlight ? COLORS.accentBright : COLORS.textSoft,
        align: 'left',
        maxWidth: 264,
      });
    };

    const leftX = x + padX;
    const rightX = x + Math.round(w / 2) + 12;

    // Vertical column divider
    c.save();
    c.fillStyle = COLORS.hairline;
    c.fillRect(x + Math.round(w / 2) - 8, y + 82, 1, 166);
    c.restore();

    if (showQuest) {
      drawText(c, t('Left Controller'), leftX, y + 90, {
        size: 14,
        weight: 650,
        color: COLORS.muted,
        align: 'left',
      });
      drawText(c, t('Right Controller'), rightX, y + 90, {
        size: 14,
        weight: 650,
        color: COLORS.muted,
        align: 'left',
      });

      drawKeyRow(leftX, y + 132, 'L Stick', 'Move forward / back / left / right');
      drawKeyRow(leftX, y + 186, this.menuButtonLabel, 'Summon / hide menu', true);
      drawText(c, t('Press anytime to bring back the menu'), leftX, y + 228, {
        size: 13.5,
        weight: 500,
        color: COLORS.muted,
        align: 'left',
        maxWidth: 390,
      });

      drawKeyRow(rightX, y + 132, 'R Stick', 'Turn left / right · Fly up / down');
      drawKeyRow(rightX, y + 186, 'B / A', 'Rise (B) · Lower (A)', true);
      drawKeyRow(rightX, y + 236, 'Trigger', 'Point and select');
    } else {
      drawText(c, t('Menu & Selection'), leftX, y + 90, {
        size: 14,
        weight: 650,
        color: COLORS.muted,
        align: 'left',
      });
      drawText(c, t('Glide & Move (hide menu first)'), rightX, y + 90, {
        size: 14,
        weight: 650,
        color: COLORS.muted,
        align: 'left',
      });

      drawKeyRow(leftX, y + 132, 'Ray + Pinch', 'Point at a button and pinch');
      drawKeyRow(leftX, y + 186, 'Tap Space', 'Summon menu in open space', true);
      drawText(c, t('Pinch open space anytime to bring back the menu'), leftX, y + 228, {
        size: 13.5,
        weight: 500,
        color: COLORS.muted,
        align: 'left',
        maxWidth: 390,
      });

      drawKeyRow(rightX, y + 132, 'Push / Pull', 'Pinch & push / pull to move', true);
      drawKeyRow(rightX, y + 186, 'Slide Side', 'Pinch & slide sideways to turn');
      drawKeyRow(rightX, y + 236, 'Lift / Lower', 'Pinch & lift or lower to fly');
    }

    // Bottom divider + footer note + generous Got it ack button (easy to pinch on AVP)
    c.save();
    c.fillStyle = COLORS.hairline;
    c.fillRect(x + padX, y + h - 72, w - padX * 2, 1);
    c.restore();

    drawText(c, t('View anytime via ? on the bar'), leftX, y + h - 36, {
      size: 14,
      weight: 500,
      color: COLORS.muted,
      align: 'left',
      maxWidth: 520,
    });

    const btnW = 180;
    const btnH = 52;
    const btnX = x + w - padX - btnW;
    const btnY = y + h - 62;
    const hover = this.register(btnX, btnY, btnW, btnH, () => this.acknowledgeOnboarding(), 'Got it');
    drawPill(c, btnX, btnY, btnW, btnH, btnH / 2, { active: true, hover });
    drawText(c, t('Got it'), btnX + btnW / 2, btnY + btnH / 2, {
      size: 17,
      weight: 650,
      color: COLORS.accentBright,
      maxWidth: btnW - 24,
    });

    return true;
  }

  /** Tasteful floating hint pill neatly above the dock when in `bar` arrival mode. */
  private drawEntryHint(): void {
    if (this.drawOnboarding()) return;
    let text = '';
    if (this.isQuest && (this.inputs.walkPad || this.inputs.turnPad)) {
      text = t('Press the pad to move    ·    Trigger for menu');
    } else if (this.isAVPDevice && this.firstArrival) {
      text = this.inputs.hasTrackedHand
        ? t('Point and pinch · Pinch space to glide')
        : t('Look and pinch · Pinch space to glide');
    } else if (this.firstArrival && !this.isQuest) {
      text = t('Look and pinch, or point and select');
    }
    if (!text) return;

    const fontSize = 15.5;
    this.ctx.font = spatialFont(fontSize, 500);
    const textW = this.ctx.measureText(text).width;
    const pillW = Math.min(920, Math.max(240, Math.ceil(textW + 48)));
    const pillX = Math.round((LOGICAL_W - pillW) / 2);
    const pillY = LAYOUT.entryHint.y;
    const pillH = LAYOUT.entryHint.h;

    drawGlassPanel(this.ctx, pillX, pillY, pillW, pillH, LAYOUT.entryHint.r, 'pill');
    drawText(this.ctx, text, LOGICAL_W / 2, pillY + pillH / 2, {
      size: fontSize,
      weight: 500,
      color: COLORS.textSoft,
      maxWidth: pillW - 32,
    });
  }

  /** AVP-inspired 3-second countdown capsule sized tightly to its localized label. */
  private drawDismissHint(): void {
    const progress = THREE.MathUtils.clamp(this.dismissTimer / DISMISS_DURATION, 0, 1);
    const icon: IconName = this.isAVPDevice ? 'pinch' : 'menuKey';
    const message = this.isAVPDevice
      ? t('Pinch anywhere to reopen')
      : this.isQuest
        ? t('Press X / Menu to reopen')
        : t('Press trigger to reopen');

    const fontSize = 17;
    const leftPad = 20;
    const ringRadius = 17;
    const ringDiameter = ringRadius * 2;
    const gap = 14;
    const rightPad = 26;

    this.ctx.font = spatialFont(fontSize, 500);
    const textW = this.ctx.measureText(message).width;
    const pillW = THREE.MathUtils.clamp(
      Math.ceil(leftPad + ringDiameter + gap + textW + rightPad),
      LAYOUT.dismissHint.minW,
      LAYOUT.dismissHint.maxW,
    );
    const pillX = Math.round((LOGICAL_W - pillW) / 2);
    const pillY = LAYOUT.dismissHint.y;
    const pillH = LAYOUT.dismissHint.h;

    drawGlassPanel(this.ctx, pillX, pillY, pillW, pillH, LAYOUT.dismissHint.r, 'pill');
    drawCountdownRing(this.ctx, pillX + leftPad + ringRadius, pillY + pillH / 2, ringRadius, progress, icon);
    drawText(this.ctx, message, pillX + leftPad + ringDiameter + gap, pillY + pillH / 2, {
      size: fontSize,
      weight: 500,
      color: COLORS.text,
      align: 'left',
      maxWidth: pillW - leftPad - ringDiameter - gap - rightPad + 4,
    });
  }

  /** Renders the floating glass sheet header (title, subtitle, optional segmented tabs). */
  private drawSheetHeader(
    sheet: Rect,
    tabs?: { items: Action[]; width?: number },
    rightBadge?: string,
  ): void {
    const padX = LAYOUT.sheet.padX;
    const state = this.engine.getState();
    const room = this.engine.getCurrentRoom();
    const view = this.engine.getCurrentView();

    const title = state.vista ? t('View only') : room?.title ? t(room.title) : 'Locus';
    const waiting = this.activeTab === 'light' && this.engine.blockedOpening;
    const subtitle = waiting
      ? t('Move clear to continue')
      : this.message
        ? t(this.message)
        : view?.title
          ? t(view.title)
          : '';

    const segW = tabs ? (tabs.width ?? Math.min(360, tabs.items.length * 108)) : 0;
    const hasLogo = this.drawBrandMark(sheet.x + padX, sheet.y + 18, 32, 8);
    const titleX = sheet.x + padX + (hasLogo ? 44 : 0);
    const maxTitleW = sheet.w - padX * 2 - (hasLogo ? 44 : 0) - (tabs ? segW + 24 : rightBadge ? 220 : 0);

    drawText(this.ctx, title, titleX, sheet.y + 26, {
      size: 21,
      weight: 650,
      color: COLORS.text,
      align: 'left',
      maxWidth: maxTitleW,
    });
    if (subtitle) {
      drawText(this.ctx, subtitle, titleX, sheet.y + 49, {
        size: 14,
        weight: 500,
        color: waiting ? COLORS.accent : COLORS.muted,
        align: 'left',
        maxWidth: maxTitleW,
      });
    }

    if (tabs) {
      this.drawSegmentedControl(sheet.x + sheet.w - padX - segW, sheet.y + 14, segW, 40, tabs.items, {
        fontSize: 14.5,
      });
    } else if (rightBadge) {
      drawText(this.ctx, rightBadge, sheet.x + sheet.w - padX, sheet.y + 34, {
        size: 14.5,
        weight: 500,
        color: COLORS.accent,
        align: 'right',
        maxWidth: 220,
      });
    }

    // Hairline bottom divider under sheet header aligned flush with padX
    this.ctx.save();
    this.ctx.fillStyle = COLORS.hairline;
    this.ctx.fillRect(sheet.x + padX, sheet.y + LAYOUT.sheetHeaderH, sheet.w - padX * 2, 1);
    this.ctx.restore();
  }

  /** Renders a sleek vertical scrollbar + compact circular ▲ / ▼ buttons when scrollable. */
  private drawScrollRail(railX: number, viewY: number, viewH: number, totalH: number, stepPx: number): void {
    this.maxScroll = Math.max(0, totalH - viewH);
    this.scrollOffset = THREE.MathUtils.clamp(this.scrollOffset, 0, this.maxScroll);
    if (this.maxScroll <= 0) return;

    const btnSize = 30;
    const atTop = this.scrollOffset <= 0.5;
    const atBottom = this.scrollOffset >= this.maxScroll - 0.5;

    // ▲ Scroll Up button (dimmed to 35% alpha at scroll top)
    const upHover = this.register(
      railX,
      viewY + 2,
      btnSize,
      btnSize,
      () => {
        this.scrollOffset = Math.max(0, this.scrollOffset - stepPx);
      },
      'Scroll up',
    );
    this.ctx.save();
    if (atTop) this.ctx.globalAlpha = 0.35;
    drawPill(this.ctx, railX, viewY + 2, btnSize, btnSize, btnSize / 2, {
      hover: upHover && !atTop,
      disabled: atTop,
    });
    drawIcon(
      this.ctx,
      'chevronUp',
      railX + btnSize / 2,
      viewY + 2 + btnSize / 2,
      15,
      atTop ? COLORS.muted : upHover ? COLORS.accent : COLORS.text,
      1.9,
    );
    this.ctx.restore();

    // Slim track + thumb
    const trackY = viewY + btnSize + 14;
    const trackH = Math.max(40, viewH - (btnSize + 14) * 2);
    const trackX = railX + Math.round((btnSize - 5) / 2);
    this.ctx.save();
    this.ctx.beginPath();
    this.ctx.roundRect(trackX, trackY, 5, trackH, 2.5);
    this.ctx.fillStyle = 'rgba(255, 255, 255, 0.12)';
    this.ctx.fill();

    const ratio = viewH / totalH;
    const thumbH = Math.max(34, trackH * ratio);
    const thumbY = trackY + (trackH - thumbH) * (this.scrollOffset / this.maxScroll);
    this.ctx.beginPath();
    this.ctx.roundRect(trackX, thumbY, 5, thumbH, 2.5);
    this.ctx.fillStyle = 'rgba(243, 200, 130, 0.72)';
    this.ctx.fill();
    this.ctx.restore();

    // ▼ Scroll Down button (dimmed to 35% alpha at scroll bottom)
    const downY = viewY + viewH - btnSize - 2;
    const downHover = this.register(
      railX,
      downY,
      btnSize,
      btnSize,
      () => {
        this.scrollOffset = Math.min(this.maxScroll, this.scrollOffset + stepPx);
      },
      'Scroll down',
    );
    this.ctx.save();
    if (atBottom) this.ctx.globalAlpha = 0.35;
    drawPill(this.ctx, railX, downY, btnSize, btnSize, btnSize / 2, {
      hover: downHover && !atBottom,
      disabled: atBottom,
    });
    drawIcon(
      this.ctx,
      'chevronDown',
      railX + btnSize / 2,
      downY + btnSize / 2,
      15,
      atBottom ? COLORS.muted : downHover ? COLORS.accent : COLORS.text,
      1.9,
    );
    this.ctx.restore();
  }

  /** Places Sheet: 3-column rounded cover-image card grid with smooth vertical scroll. */
  private drawPlacesSheet(): void {
    const e = this.engine;
    const s = e.getState();
    const sheet = this.beginSheet(LAYOUT.sheet.h);

    this.drawSheetHeader(sheet, {
      items: [
        [
          'Scenes',
          () => {
            this.placesSubTab = 0;
            rememberPlaceTab(placeTabs[0]);
            this.scrollOffset = 0;
          },
          this.placesSubTab === 0,
        ],
        [
          'Rooms',
          () => {
            this.placesSubTab = 1;
            rememberPlaceTab(placeTabs[1]);
            this.scrollOffset = 0;
          },
          this.placesSubTab === 1,
        ],
        [
          'Views',
          () => {
            this.placesSubTab = 2;
            rememberPlaceTab(placeTabs[2]);
            this.scrollOffset = 0;
          },
          this.placesSubTab === 2,
        ],
      ],
      width: 316,
    });

    const entries: { id: string; title: string; thumbnailUrl?: string | null; saved?: boolean }[] =
      this.placesSubTab === 0
        ? this.collection.map((it) => ({
            id: it.id,
            title: it.title,
            thumbnailUrl: it.cover,
            saved: it.saved,
          }))
        : this.placesSubTab === 1
          ? this.catalog.rooms
          : this.catalog.views;

    const g = LAYOUT.placesGrid;
    const rows = Math.ceil(entries.length / g.cols);
    const rowPitch = g.cardH + g.gap;
    const totalH = rows > 0 ? rows * g.cardH + (rows - 1) * g.gap : 0;

    this.maxScroll = Math.max(0, totalH - g.h);
    this.scrollOffset = THREE.MathUtils.clamp(this.scrollOffset, 0, this.maxScroll);

    const c = this.ctx;
    c.save();
    c.beginPath();
    c.rect(g.x - 4, g.y - 4, g.w + 8, g.h + 8);
    c.clip();

    const activeSceneId = this.placesSubTab === 0 ? this.resolveActiveSceneId(s) : null;
    const activeId =
      this.placesSubTab === 0 ? activeSceneId : this.placesSubTab === 1 ? s.roomId : s.viewId;

    for (let i = 0; i < entries.length; i++) {
      const col = i % g.cols;
      const row = Math.floor(i / g.cols);
      const cx = g.x + col * (g.cardW + g.gap);
      const cy = g.y + row * rowPitch - this.scrollOffset;

      if (cy + g.cardH < g.y || cy > g.y + g.h) continue;

      const item = entries[i];
      const selected =
        activeId !== null && activeId === item.id && (this.placesSubTab === 2 || !s.vista);

      // Register clipped visible hit rect so partially scrolled cards stay accurate
      const hitTop = Math.max(g.y, cy);
      const hitBottom = Math.min(g.y + g.h, cy + g.cardH);
      const hitH = hitBottom - hitTop;
      const hover =
        hitH >= 28
          ? this.register(
              cx,
              hitTop,
              g.cardW,
              hitH,
              () => {
                this.hide(true);
                if (this.placesSubTab === 0) {
                  this.activeSceneId = item.id;
                  void e.selectScene(this.collection[i]);
                } else if (this.placesSubTab === 1) {
                  this.activeSceneId = null;
                  void e.selectRoom(item.id);
                } else {
                  this.activeSceneId = null;
                  void e.selectView(item.id);
                }
              },
              item.title,
            )
          : false;

      // Clipped full-bleed cover card
      c.save();
      c.beginPath();
      c.roundRect(cx, cy, g.cardW, g.cardH, g.cardR);
      c.fillStyle = COLORS.cardBg;
      c.fill();
      c.clip();

      const drewThumb =
        !!item.thumbnailUrl && this.thumbnails.draw(c, item.thumbnailUrl, cx, cy, g.cardW, g.cardH);
      if (!drewThumb) {
        const fallback = c.createLinearGradient(cx, cy, cx + g.cardW, cy + g.cardH);
        fallback.addColorStop(0, 'rgba(38, 48, 66, 0.85)');
        fallback.addColorStop(1, 'rgba(20, 26, 38, 0.95)');
        c.fillStyle = fallback;
        c.fillRect(cx, cy, g.cardW, g.cardH);
        drawText(c, String(i + 1).padStart(2, '0'), cx + g.cardW / 2, cy + g.cardH * 0.44, {
          size: 24,
          weight: 600,
          color: 'rgba(255, 255, 255, 0.22)',
        });
      }

      if (hover) {
        c.fillStyle = COLORS.cardHoverOverlay;
        c.fillRect(cx, cy, g.cardW, g.cardH);
      }

      // Dark bottom gradient scrim for legible white title
      const scrim = c.createLinearGradient(cx, cy + g.cardH * 0.36, cx, cy + g.cardH);
      scrim.addColorStop(0, 'rgba(5, 9, 15, 0)');
      scrim.addColorStop(0.55, 'rgba(5, 9, 15, 0.56)');
      scrim.addColorStop(1, 'rgba(5, 9, 15, 0.88)');
      c.fillStyle = scrim;
      c.fillRect(cx, cy + g.cardH * 0.36, g.cardW, g.cardH * 0.64);

      // Card title (crisp 15px, max 2 balanced lines)
      const label = item.saved ? item.title : t(item.title);
      const maxLabelW = g.cardW - 28;
      c.font = spatialFont(15, 600);
      if (c.measureText(label).width <= maxLabelW || !label.includes(' ')) {
        drawText(c, label, cx + 14, cy + g.cardH - 20, {
          size: 15,
          weight: 600,
          color: selected ? COLORS.accentBright : COLORS.text,
          align: 'left',
          maxWidth: maxLabelW,
        });
      } else {
        let split = 0;
        let best = Infinity;
        for (let k = 0; k < label.length; k++) {
          if (label[k] !== ' ') continue;
          const span = Math.max(
            c.measureText(label.slice(0, k)).width,
            c.measureText(label.slice(k + 1)).width,
          );
          if (span < best) {
            best = span;
            split = k;
          }
        }
        drawText(c, label.slice(0, split), cx + 14, cy + g.cardH - 35, {
          size: 14.5,
          weight: 600,
          color: selected ? COLORS.accentBright : COLORS.text,
          align: 'left',
          maxWidth: maxLabelW,
        });
        drawText(c, label.slice(split + 1), cx + 14, cy + g.cardH - 17, {
          size: 14.5,
          weight: 600,
          color: selected ? COLORS.accentBright : COLORS.text,
          align: 'left',
          maxWidth: maxLabelW,
        });
      }

      // Active gold checkmark badge in top-right (matching Web places.css)
      if (selected) {
        c.beginPath();
        c.arc(cx + g.cardW - 21, cy + 21, 11.5, 0, Math.PI * 2);
        c.fillStyle = COLORS.accent;
        c.fill();
        drawIcon(c, 'check', cx + g.cardW - 21, cy + 21, 14, COLORS.darkInk, 2.5);
      }
      c.restore();

      // Card border (crisp 2.5px warm-gold on active, highlight on hover)
      c.save();
      c.beginPath();
      c.roundRect(cx + 0.5, cy + 0.5, g.cardW - 1, g.cardH - 1, g.cardR);
      if (selected) {
        c.strokeStyle = COLORS.accent;
        c.lineWidth = 2.5;
      } else if (hover) {
        c.strokeStyle = 'rgba(255, 255, 255, 0.40)';
        c.lineWidth = 1.5;
      } else {
        c.strokeStyle = 'rgba(255, 255, 255, 0.14)';
        c.lineWidth = 1;
      }
      c.stroke();
      c.restore();
    }

    // Subtle 14px top/bottom soft fade masks when cards overflow the viewport
    if (this.scrollOffset > 0.5) {
      const topFade = c.createLinearGradient(g.x, g.y - 2, g.x, g.y + 14);
      topFade.addColorStop(0, 'rgba(15, 20, 29, 0.82)');
      topFade.addColorStop(1, 'rgba(15, 20, 29, 0)');
      c.fillStyle = topFade;
      c.fillRect(g.x - 4, g.y - 2, g.w + 8, 16);
    }
    if (this.scrollOffset < this.maxScroll - 0.5) {
      const botFade = c.createLinearGradient(g.x, g.y + g.h - 14, g.x, g.y + g.h + 2);
      botFade.addColorStop(0, 'rgba(11, 15, 22, 0)');
      botFade.addColorStop(1, 'rgba(11, 15, 22, 0.86)');
      c.fillStyle = botFade;
      c.fillRect(g.x - 4, g.y + g.h - 14, g.w + 8, 16);
    }

    c.restore();

    this.drawScrollRail(g.x + g.w + 12, g.y, g.h, totalH, rowPitch);
  }

  /** Seat Sheet: compact content-fitted seat pill grid + quick movement action strip. */
  private drawSeatSheet(): void {
    const e = this.engine;
    const s = e.getState();
    const room = e.getCurrentRoom();
    const seats = room?.seats ?? [];
    const currentSeat = seats.find((seat) => seat.id === s.seatId);

    const cols = 3;
    const gap = 14;
    const pillH = 56;
    const rowPitch = pillH + gap;
    const rows = Math.ceil(seats.length / cols);
    const totalGridH = rows > 0 ? rows * pillH + (rows - 1) * gap : pillH;
    const topPad = 18;
    const footerBlock = 94; // separator + 48px quick action strip + bottom pad
    const maxGridH = LAYOUT.sheet.h - LAYOUT.sheetHeaderH - topPad - footerBlock;
    const gridH = s.vista ? 132 : Math.min(maxGridH, Math.max(pillH, totalGridH));
    const sheet = this.beginSheet(LAYOUT.sheetHeaderH + topPad + gridH + footerBlock);

    this.drawSheetHeader(sheet, undefined, !s.vista && currentSeat ? t(currentSeat.title) : undefined);

    const padX = LAYOUT.sheet.padX;
    const fullW = sheet.w - padX * 2;
    const scrollable = !s.vista && totalGridH > gridH;
    const gridX = sheet.x + padX;
    const gridY = sheet.y + LAYOUT.sheetHeaderH + topPad;
    const gridW = scrollable ? fullW - 42 : fullW;
    const pillW = Math.floor((gridW - gap * (cols - 1)) / cols);

    if (s.vista) {
      this.maxScroll = 0;
      this.scrollOffset = 0;
      drawText(this.ctx, t('View only'), sheet.x + sheet.w / 2, gridY + 34, {
        size: 17,
        weight: 500,
        color: COLORS.muted,
      });
      this.pillButton(
        sheet.x + sheet.w / 2 - 110,
        gridY + 68,
        220,
        48,
        [
          'Show room',
          () => {
            this.hide(true);
            e.setVista(false);
          },
          true,
        ],
        { r: 24 },
      );
    } else {
      this.maxScroll = Math.max(0, totalGridH - gridH);
      this.scrollOffset = THREE.MathUtils.clamp(this.scrollOffset, 0, this.maxScroll);

      const c = this.ctx;
      c.save();
      c.beginPath();
      c.rect(gridX - 2, gridY - 2, gridW + 4, gridH + 4);
      c.clip();

      for (let i = 0; i < seats.length; i++) {
        const seat = seats[i];
        const col = i % cols;
        const row = Math.floor(i / cols);
        const px = gridX + col * (pillW + gap);
        const py = gridY + row * rowPitch - this.scrollOffset;
        if (py + pillH < gridY || py > gridY + gridH) continue;

        const selected = s.seatId === seat.id && !s.position;
        const hitTop = Math.max(gridY, py);
        const hitH = Math.min(gridY + gridH, py + pillH) - hitTop;
        const hover =
          hitH >= 24
            ? this.register(
                px,
                hitTop,
                pillW,
                hitH,
                () => {
                  this.hide(true);
                  e.selectSeat(seat.id);
                },
                seat.title,
              )
            : false;

        drawPill(c, px, py, pillW, pillH, 16, { active: selected, hover });
        const numColor = selected ? COLORS.accent : COLORS.muted;
        drawText(c, String(i + 1).padStart(2, '0'), px + 26, py + pillH / 2, {
          size: 13.5,
          weight: 600,
          color: numColor,
        });
        drawText(c, t(seat.title), px + 46, py + pillH / 2, {
          size: 15,
          weight: selected ? 600 : 500,
          color: selected ? COLORS.accent : COLORS.text,
          align: 'left',
          maxWidth: pillW - (selected ? 78 : 60),
        });
        if (selected) {
          drawIcon(c, 'check', px + pillW - 22, py + pillH / 2, 16, COLORS.accent, 2.2);
        }
      }
      c.restore();

      if (scrollable) {
        this.drawScrollRail(sheet.x + sheet.w - padX - 30, gridY, gridH, totalGridH, rowPitch * 2);
      }
    }

    // Bottom quick action strip aligned flush with sheet padX
    const sepY = sheet.y + sheet.h - 80;
    this.ctx.save();
    this.ctx.fillStyle = COLORS.hairline;
    this.ctx.fillRect(sheet.x + padX, sepY, fullW, 1);
    this.ctx.restore();

    const barY = sepY + 16;
    const teleportOrGlide: Action = s.vista
      ? [
          'Glide',
          () => {
            this.openTab('settings', { settings: 'glide' });
          },
        ]
      : [
          'Teleport',
          () => {
            if (!e.startLanding(this.selectingRay)) return;
            this.mode = 'landing';
            this.hovered.fill(-1);
            for (const cursor of this.cursors) cursor.visible = false;
          },
        ];

    const quickActions: Action[] = [
      [
        'Back to seat',
        () => {
          this.hide(true);
          e.resetPosition();
        },
        !s.position && !s.vista,
      ],
      teleportOrGlide,
      [
        'Move',
        () => {
          this.atLimit = false;
          this.feedback = 0;
          this.overlay = 'steps';
          this.hovered.fill(-1);
        },
      ],
      [
        s.vista ? 'Show room' : 'Hide room',
        () => {
          this.hide(true);
          e.setVista(!s.vista);
        },
      ],
    ];
    const qGap = 12;
    const qW = (fullW - qGap * (quickActions.length - 1)) / quickActions.length;
    quickActions.forEach((act, idx) => {
      this.pillButton(sheet.x + padX + idx * (qW + qGap), barY, qW, 48, act, { r: 15, fontSize: 14.5 });
    });
  }

  /** Computes the exact compact sheet height for `rowCount` setting rows + header + footer. */
  private settingSheetHeight(rowCount: number, topOffset = 20, bottomPad = 24): number {
    const contentH = rowCount > 0 ? rowCount * ROW_H + (rowCount - 1) * ROW_GAP : ROW_H;
    return LAYOUT.sheetHeaderH + topOffset + contentH + bottomPad;
  }

  /** Renders a clean setting list aligned flush with the sheet edges (only reserves scroll rail if overflowing). */
  private drawSettingRows(sheet: Rect, rows: Setting[], topOffset = 20, bottomPad = 24): void {
    const padX = LAYOUT.sheet.padX;
    const fullW = sheet.w - padX * 2;
    const viewX = sheet.x + padX;
    const viewY = sheet.y + LAYOUT.sheetHeaderH + topOffset;
    const viewH = sheet.y + sheet.h - bottomPad - viewY;
    const pitch = ROW_H + ROW_GAP;
    const totalH = rows.length > 0 ? rows.length * ROW_H + (rows.length - 1) * ROW_GAP : 0;
    const scrollable = totalH > viewH + 1;
    const viewW = scrollable ? fullW - 42 : fullW;

    this.maxScroll = scrollable ? Math.max(0, totalH - viewH) : 0;
    this.scrollOffset = THREE.MathUtils.clamp(this.scrollOffset, 0, this.maxScroll);

    const c = this.ctx;
    c.save();
    c.beginPath();
    c.rect(viewX - 2, viewY - 2, viewW + 4, viewH + 4);
    c.clip();

    const labelW = 216;
    const ctrlX = viewX + labelW + 18;
    const ctrlW = viewW - labelW - 18;

    for (let i = 0; i < rows.length; i++) {
      const [key, choices] = rows[i];
      const ry = viewY + i * pitch - this.scrollOffset;
      if (ry + ROW_H < viewY || ry > viewY + viewH) continue;

      const repeatLamp = key === 'Lamps' && i > 0 && rows[i - 1][0] === 'Lamps';
      if (!repeatLamp) {
        drawText(c, t(key), viewX, ry + ROW_H / 2, {
          size: 15,
          weight: 500,
          color: COLORS.muted,
          align: 'left',
          maxWidth: labelW,
        });
      }

      const hitVisible = Math.min(viewY + viewH, ry + ROW_H) - Math.max(viewY, ry) >= 24;
      if (!hitVisible) continue;

      if (key === 'Lamps') {
        const cGap = 10;
        const bw = (ctrlW - cGap * (choices.length - 1)) / Math.max(1, choices.length);
        choices.forEach((choice, j) => {
          this.pillButton(ctrlX + j * (bw + cGap), ry + 2, bw, ROW_H - 4, choice, { r: 14, fontSize: 14.5 });
        });
      } else {
        this.drawSegmentedControl(ctrlX, ry + 2, ctrlW, ROW_H - 4, choices, { fontSize: 14.5 });
      }
    }
    c.restore();

    if (scrollable) {
      this.drawScrollRail(sheet.x + sheet.w - padX - 30, viewY, viewH, totalH, pitch * 2);
    }
  }

  /** Light Sheet: compact content-fitted Room lights, EV exposure, interactive states, and lamps. */
  private drawLightSheet(): void {
    const s = this.engine.getState();
    const rows = roomSettings(this.engine);
    const sheet = this.beginSheet(this.settingSheetHeight(rows.length));
    this.drawSheetHeader(sheet, undefined, s.vista ? t('View only') : t(s.lightsOn ? 'Lights on' : 'Lights off'));
    this.drawSettingRows(sheet, rows);
  }

  /** Dedicated compact Ride Sheet (opened directly from the Dock's Ride pill). */
  private drawRideSheet(): void {
    const e = this.engine;
    const s = e.getState();
    const view = e.getCurrentView();
    const route = s.journey && e.getJourneyBounds();
    if (!route || !s.journey || !view) {
      this.activeTab = 'sky';
      this.drawSkySheet();
      return;
    }

    const trip = s.journey;
    const a = s.air;
    const preset = this.activeTimePreset(s);
    this.displayedSecond = Math.floor(trip.time);
    const speed = trip.paused || !s.motionEnabled ? 0 : ((3.6 * route.meters) / route.duration) * trip.speed;

    const rows: Setting[] = [
      [
        'Speed',
        [route.speedRange[0], 1, route.speedRange[1]].map(
          (n): Action => [n + '×', () => e.setJourney({ speed: n }), trip.speed === n],
        ),
      ],
      [
        'Playback',
        [
          [
            trip.paused || !s.motionEnabled ? 'Start train' : 'Stop train',
            () => e.setJourney({ paused: s.motionEnabled && !trip.paused }),
            !trip.paused && s.motionEnabled,
          ],
          ['Back 30 s', () => e.setJourney({ time: Math.max(0, (e.getState().journey?.time ?? 0) - 30) })],
          ['Skip 30 s', () => e.setJourney({ time: ((e.getState().journey?.time ?? 0) + 30) % route.duration })],
          ['Restart', () => e.setJourney({ time: 0, paused: false })],
        ],
      ],
      [
        'Time of day',
        view.environment.sunPath
          ? [
              [
                'Dawn',
                () => (view.environment.sunPath?.daySky ? e.showLowSun(false) : e.setSunHour(6.34)),
                preset === 'dawn',
              ],
              ['Day', () => e.setSunHour(12), preset === 'day'],
              [
                'Dusk',
                () => (view.environment.sunPath?.daySky ? e.showLowSun(true) : e.setSunHour(17.72)),
                preset === 'dusk',
              ],
              ['Night', () => e.setSunHour(0), preset === 'night'],
            ]
          : [
              ['Day', () => e.setSunHour(12), preset === 'day'],
              ['Night', () => e.setSunHour(0), preset === 'night'],
            ],
      ],
    ];
    if (hasWeather(view)) {
      rows.push([
        'Weather',
        [
          ['Clear', () => e.setAtmosphere({ weather: 'clear' }), a.weather === 'clear'],
          ['Rain', () => e.setAtmosphere({ weather: 'rain' }), a.weather === 'rain'],
          ['Snow', () => e.setAtmosphere({ weather: 'snow' }), a.weather === 'snow'],
        ],
      ]);
    }

    const sheet = this.beginSheet(this.settingSheetHeight(rows.length, 20, 58));
    this.drawSheetHeader(sheet, undefined, `${speed.toFixed(1)} km/h`);
    this.drawSettingRows(sheet, rows, 20, 58);
    drawText(
      this.ctx,
      `${journeyTime(trip.time)} / ${journeyTime(route.duration)}  ·  ${speed.toFixed(1)} km/h`,
      sheet.x + sheet.w / 2,
      sheet.y + sheet.h - 26,
      { size: 15, weight: 500, color: COLORS.accent },
    );
  }

  /** Compact Sky & Weather Sheet (cleanly split with zero duplicated rows and no redundant Ride tab). */
  private drawSkySheet(): void {
    const e = this.engine;
    const s = e.getState();
    const a = s.air;
    const view = e.getCurrentView();

    // Black Hole Accretion Disc special layout
    if (s.disc && view?.blackHole) {
      const settings = s.disc;
      const rows: Setting[] = [
        [
          'Flow speed',
          [0.5, 1, 2].map((flow): Action => [flow + '×', () => e.setDisc({ flow }), flow === settings.flow]),
        ],
        [
          'Doppler effect',
          [0, 0.65, 1].map((doppler): Action => [
            Math.round(100 * doppler) + '%',
            () => e.setDisc({ doppler }),
            doppler === settings.doppler,
          ]),
        ],
        [
          'Sky',
          [
            [
              'Find in sky',
              () => {
                this.hide(true);
                e.focusSky('original');
              },
            ],
            [s.motionEnabled ? 'Pause motion' : 'Resume motion', () => e.setMotionEnabled(!s.motionEnabled)],
          ],
        ],
      ];
      const sheet = this.beginSheet(this.settingSheetHeight(rows.length, 20, 54));
      this.drawSheetHeader(sheet, undefined, t('Accretion disc'));
      this.drawSettingRows(sheet, rows, 20, 54);
      drawText(
        this.ctx,
        t('Follow the arrow. The room hides if it blocks the sky.'),
        sheet.x + sheet.w / 2,
        sheet.y + sheet.h - 24,
        { size: 13.5, color: COLORS.muted, maxWidth: 900 },
      );
      return;
    }

    if (!view) {
      const sheet = this.beginSheet(220);
      this.drawSheetHeader(sheet);
      return;
    }

    const showWeatherTab = hasWeather(view) || hasSurf(view) || Boolean(view.environment.sunPath?.daySky);
    if (!showWeatherTab) this.skySubTab = 'sky';

    const tabs = showWeatherTab
      ? {
          items: [
            [
              'Sky',
              () => {
                this.skySubTab = 'sky';
                this.scrollOffset = 0;
              },
              this.skySubTab === 'sky',
            ],
            [
              'Weather',
              () => {
                this.skySubTab = 'weather';
                this.scrollOffset = 0;
              },
              this.skySubTab === 'weather',
            ],
          ] as Action[],
          width: 236,
        }
      : undefined;

    if (this.skySubTab === 'weather' && showWeatherTab) {
      const rows = outdoorSettings(e);
      const sheet = this.beginSheet(this.settingSheetHeight(rows.length));
      this.drawSheetHeader(sheet, tabs);
      this.drawSettingRows(sheet, rows);
      return;
    }

    // Main `Sky` tab: Time of day + Night sky + Eclipse (ZERO duplicated Weather row!)
    const chooseSky = (k: SkyMode) => () => {
      this.hide(true);
      e.setAtmosphere({ sky: k });
      if (k !== 'original') e.focusSky(k);
    };
    const skyAction = (label: string, k: SkyMode): Action => [label, chooseSky(k), k === a.sky];
    const preset = this.activeTimePreset(s);

    const rows: Setting[] = [];
    if (view.environment.sunPath) {
      rows.push([
        'Time of day',
        [
          [
            'Dawn',
            () => (view.environment.sunPath?.daySky ? e.showLowSun(false) : e.setSunHour(6.34)),
            preset === 'dawn',
          ],
          ['Day', () => e.setSunHour(12), preset === 'day'],
          [
            'Dusk',
            () => (view.environment.sunPath?.daySky ? e.showLowSun(true) : e.setSunHour(17.72)),
            preset === 'dusk',
          ],
          ['Night', () => e.setSunHour(0), preset === 'night'],
          [
            a.cycle ? 'Stop time' : 'Day cycle',
            () => {
              if (!s.motionEnabled) e.setMotionEnabled(true);
              e.setAtmosphere({ cycle: a.cycle ? 0 : defaultDayCycle });
            },
            !!a.cycle,
          ],
        ],
      ]);
    }
    if (hasNightSky(view)) {
      rows.push([
        'Sky',
        [
          skyAction('Original', 'original'),
          skyAction('Moon', 'moon'),
          skyAction('Milky Way', 'galaxy'),
          skyAction('Aurora', 'aurora'),
          skyAction('Fireworks', 'fireworks'),
        ],
      ]);
      const extra: Action[] = [];
      if (canShow(view, 'solar')) extra.push(skyAction('Solar eclipse', 'solar'));
      if (canShow(view, 'lunar')) extra.push(skyAction('Lunar eclipse', 'lunar'));
      if (isTimedSky(a.sky)) {
        extra.push([
          a.playing && s.motionEnabled ? 'Hold' : 'Play',
          () => {
            const live = e.getState();
            if (!live.motionEnabled) e.setMotionEnabled(true);
            e.setAtmosphere({
              progress: live.air.progress === 1 ? 0 : live.air.progress,
              playing: !live.air.playing || !live.motionEnabled,
            });
          },
          a.playing && s.motionEnabled,
        ]);
      }
      if (extra.length) rows.push(['Eclipse', extra]);
    }

    if (!rows.length) {
      rows.push([
        view.flexibleMotion?.underwater ? 'Underwater' : 'Space',
        [[s.motionEnabled ? 'Pause motion' : 'Resume motion', () => e.setMotionEnabled(!s.motionEnabled)]],
      ]);
    }

    const showHint = hasNightSky(view);
    const bottomPad = showHint ? 54 : 24;
    const sheet = this.beginSheet(this.settingSheetHeight(rows.length, 20, bottomPad));
    this.drawSheetHeader(sheet, tabs);
    this.drawSettingRows(sheet, rows, 20, bottomPad);

    if (showHint) {
      drawText(
        this.ctx,
        t('Follow the arrow. The room hides if it blocks the sky.'),
        sheet.x + sheet.w / 2,
        sheet.y + sheet.h - 24,
        { size: 13.5, color: COLORS.muted, maxWidth: 920 },
      );
    }
  }

  /** Compact content-fitted Settings Sheet: Glide | Audio | Controls. */
  private drawSettingsSheet(): void {
    const tabs = {
      items: [
        [
          'Glide',
          () => {
            this.settingsSubTab = 'glide';
            this.scrollOffset = 0;
          },
          this.settingsSubTab === 'glide',
        ],
        [
          'Audio',
          () => {
            this.settingsSubTab = 'audio';
            this.scrollOffset = 0;
          },
          this.settingsSubTab === 'audio',
        ],
        [
          'Controls',
          () => {
            this.settingsSubTab = 'controls';
            this.scrollOffset = 0;
          },
          this.settingsSubTab === 'controls',
        ],
      ] as Action[],
      width: 316,
    };

    if (this.settingsSubTab === 'glide') {
      const glide = this.engine.glide;
      const gs = glide.settings;
      const rows: Setting[] = [
        ...glideGroups.map(({ key, title, options }): Setting => [
          key === 'speed' ? paceTitle(gs) : title,
          options.map(([v, label]): Action => [
            key === 'speed' ? paceValue(gs, v, label) : label,
            () => glide.configure({ [key]: v }),
            gs[key] === v,
          ]),
        ]),
        ...glideSwitches.map(({ key, title }): Setting => [
          title,
          [
            ['On', () => glide.configure({ [key]: true }), gs[key]],
            ['Off', () => glide.configure({ [key]: false }), !gs[key]],
          ],
        ]),
      ];
      const sheet = this.beginSheet(this.settingSheetHeight(rows.length, 20, 54));
      this.drawSheetHeader(sheet, tabs);
      this.drawSettingRows(sheet, rows, 20, 54);
      drawText(this.ctx, t(steeringHint(gs)), sheet.x + sheet.w / 2, sheet.y + sheet.h - 24, {
        size: 13.5,
        color: COLORS.muted,
        maxWidth: 920,
      });
      return;
    }

    if (this.settingsSubTab === 'audio') {
      const rows = playbackSettings(this.engine);
      const sheet = this.beginSheet(this.settingSheetHeight(rows.length));
      this.drawSheetHeader(sheet, tabs);
      this.drawSettingRows(sheet, rows);
      return;
    }

    // `Controls` reference sub-tab tailored to active device
    this.maxScroll = 0;
    this.scrollOffset = 0;
    const { sticks } = this.inputs;
    const single = sticks === 'left' || sticks === 'single';
    const menuKey = this.menuButtonLabel;

    let hints: [string, string][];
    if (this.isAVPDevice) {
      const pickHint = this.inputs.hasTrackedHand ? 'Point and pinch' : 'Look and pinch';
      hints = this.inputs.pinchTravel
        ? [
            ['Open menu', 'Pinch'],
            ['Choose an item', pickHint],
            ['Glide', 'Close, then pinch and push to glide'],
            ['Turn', 'Pinch and slide sideways'],
            ['Fly up / down', 'Pinch and lift or lower'],
            ['Stop', 'Release the pinch'],
            ['Return to seat', 'Back to seat'],
          ]
        : [
            ['Open menu', 'Pinch'],
            ['Choose an item', pickHint],
            ['Glide', 'Close, then pinch and push to glide'],
            ['Travel in steps', 'Seat → Move'],
            ['Return to seat', 'Back to seat'],
          ];
    } else if (this.isQuest) {
      hints = [
        [
          'Glide',
          this.inputs.walkPad
            ? single
              ? 'Press top / bottom'
              : 'Press left pad'
            : single
              ? 'Stick forward / back'
              : 'Left stick',
        ],
        [
          'Turn',
          sticks === 'left'
            ? 'Look around'
            : this.inputs.turnPad
              ? single
                ? 'Press left / right'
                : 'Press right pad  ·  22.5°'
              : sticks === 'paired'
                ? 'Right stick  ·  22.5°'
                : 'Stick left / right  ·  22.5°',
        ],
        ['Fly up / down', single ? 'Look up / down and push forward' : 'B / A · Right stick vertically'],
        ['Open menu', menuKey],
        ['Choose an item', 'Trigger'],
        ['Return to seat', 'Back to seat'],
      ];
    } else {
      hints = [
        ['Open menu', menuKey],
        ['Choose an item', 'Look and pinch, or point and select'],
        ['Travel in steps', 'Seat → Move'],
        ['Move distance', '25 cm, 75 cm or 2 m'],
        ['Return to seat', 'Back to seat'],
      ];
    }

    const rowH = 48;
    const sheet = this.beginSheet(LAYOUT.sheetHeaderH + 18 + hints.length * rowH + 16);
    this.drawSheetHeader(sheet, tabs);

    const padX = LAYOUT.sheet.padX;
    const startY = sheet.y + LAYOUT.sheetHeaderH + 18 + rowH / 2;
    const leftX = sheet.x + padX;
    const rightX = sheet.x + sheet.w - padX;
    hints.forEach(([desc, binding], i) => {
      const y = startY + i * rowH;
      if (i > 0) {
        this.ctx.save();
        this.ctx.fillStyle = 'rgba(255, 255, 255, 0.06)';
        this.ctx.fillRect(leftX, y - rowH / 2, sheet.w - padX * 2, 1);
        this.ctx.restore();
      }
      drawText(this.ctx, t(desc), leftX, y, {
        size: 15,
        weight: 500,
        color: COLORS.muted,
        align: 'left',
        maxWidth: 340,
      });
      drawText(this.ctx, t(binding), rightX, y, {
        size: 15,
        weight: 500,
        color: COLORS.text,
        align: 'right',
        maxWidth: 540,
      });
    });
  }

  /** Compact glass step-movement bar when user selects Move in Seat sheet. */
  private drawSteps(): void {
    const b = LAYOUT.steps;
    drawGlassPanel(this.ctx, b.x, b.y, b.w, b.h, b.r, 'sheet');

    const topY = b.y + 22;
    this.pillButton(b.x + 24, topY, 152, 48, ['‹  Back', () => { this.overlay = null; }], { r: 15 });

    const strides: Action[] = [0.25, 0.75, 2].map((size): Action => [
      size < 1 ? size * 100 + ' cm' : '2 m',
      () => {
        this.stride = size;
        this.atLimit = false;
      },
      size === this.stride,
    ]);
    this.drawSegmentedControl(b.x + 204, topY, 520, 48, strides);

    this.pillButton(b.x + b.w - 176, topY, 152, 48, ['Done', () => this.hide()], { r: 15 });

    const step = (x: number, y: number, title: string, right: number, forward: number, up: number) => {
      this.pillButton(
        x,
        y,
        196,
        66,
        [
          title,
          () => {
            const d = travel(this.direction, right, forward, up, this.panel.rotation.y, this.stride);
            this.engine.stepFlight(d);
            this.atLimit = d.length() < this.stride - 0.001;
            this.stepLabel = title;
            this.feedback = 0.2;
            this.panel.position.add(d);
            this.panel.updateMatrixWorld(true);
            this.local.copy(this.panel.matrixWorld).invert();
          },
          this.feedback > 0 && this.stepLabel === title,
        ],
        { r: 16, fontSize: 15.5 },
      );
    };

    const padY = b.y + 98;
    step(b.x + 24, padY + 46, 'Left', -1, 0, 0);
    step(b.x + 236, padY, 'Forward', 0, 1, 0);
    step(b.x + 236, padY + 86, 'Backward', 0, -1, 0);
    step(b.x + 448, padY + 46, 'Right', 1, 0, 0);

    this.ctx.save();
    this.ctx.fillStyle = COLORS.divider;
    this.ctx.fillRect(b.x + 670, padY + 10, 1, 134);
    this.ctx.restore();

    step(b.x + 696, padY, 'Rise', 0, 0, 1);
    step(b.x + 696, padY + 86, 'Lower', 0, 0, -1);

    if (this.atLimit) {
      drawGlassPanel(this.ctx, (LOGICAL_W - 310) / 2, b.y - 58, 310, 44, 22, 'pill');
      drawText(this.ctx, t('Travel limit reached'), LOGICAL_W / 2, b.y - 36, {
        size: 14.5,
        weight: 500,
        color: COLORS.accent,
      });
    }
  }

  private drawLayerCursors(): void {
    if (!this.quadLayer.active || !this.pointable) return;
    const c = this.ctx;
    for (let i = 0; i < this.layerDots.length; i++) {
      const dot = this.layerDots[i];
      if (!dot.visible) continue;
      c.save();
      c.beginPath();
      c.arc(dot.x, dot.y, 7.5, 0, Math.PI * 2);
      c.strokeStyle = 'rgba(9, 19, 34, 0.92)';
      c.lineWidth = 6.5;
      c.stroke();
      c.beginPath();
      c.arc(dot.x, dot.y, 7.5, 0, Math.PI * 2);
      c.strokeStyle = dot.color;
      c.lineWidth = 3.2;
      c.stroke();
      c.restore();
    }
  }

  private draw(): void {
    const c = this.ctx;
    if (typeof c.setTransform === 'function') c.setTransform(DPR, 0, 0, DPR, 0, 0);
    c.globalAlpha = 1;
    c.clearRect(0, 0, LOGICAL_W, LOGICAL_H);
    this.actions.length = 0;
    this.dirty = false;
    this.map.needsUpdate = true;
    this.canvasChangedSinceUpload = true;
    const applyAlpha = this.quadLayer.active && this.panel.material.opacity < 0.999;
    if (applyAlpha) c.globalAlpha = Math.max(0, Math.min(1, this.panel.material.opacity));

    if (this.mode === 'transfer') {
      const w = 680,
        h = 96,
        x = (LOGICAL_W - w) / 2,
        y = 560;
      drawGlassPanel(c, x, y, w, h, 26, 'pill');
      drawText(c, this.transferLabel.split(' · ').map(t).join(' · '), LOGICAL_W / 2, y + 34, {
        size: 16.5,
        weight: 600,
        color: COLORS.text,
        maxWidth: w - 64,
      });
      if (this.percent >= 0 && this.percent < 100) {
        const barW = w - 96;
        const barX = x + 48;
        c.beginPath();
        c.roundRect(barX, y + 65, barW, 5, 2.5);
        c.fillStyle = 'rgba(255, 255, 255, 0.16)';
        c.fill();
        if (this.percent > 0) {
          c.beginPath();
          c.roundRect(barX, y + 65, (barW * this.percent) / 100, 5, 2.5);
          c.fillStyle = COLORS.accent;
          c.fill();
        }
      } else {
        drawText(c, t(this.percent < 0 ? 'Could not load' : 'Preparing…'), LOGICAL_W / 2, y + 66, {
          size: 14,
          weight: 500,
          color: this.percent < 0 ? COLORS.errorText : COLORS.accent,
        });
      }
      return;
    }

    if (this.mode === 'dismissHint') {
      this.drawDismissHint();
      return;
    }

    if (this.aiming) {
      const w = 680,
        h = 94,
        x = (LOGICAL_W - w) / 2,
        y = 54;
      drawGlassPanel(c, x, y, w, h, 24, 'pill');
      drawText(c, t(this.canLand ? 'Select to move' : 'No clear landing'), LOGICAL_W / 2, y + 33, {
        size: 18,
        weight: 600,
        color: this.canLand ? COLORS.accent : COLORS.errorText,
      });
      drawText(
        c,
        t(this.canLand ? 'Point away and select to cancel' : 'Aim at the floor or select to cancel'),
        LOGICAL_W / 2,
        y + 64,
        { size: 14, color: COLORS.muted, maxWidth: w - 48 },
      );
      return;
    }

    if (this.mode === 'guide') {
      c.save();
      c.translate(LOGICAL_W * 0.5, LOGICAL_H * 0.5);
      c.beginPath();
      c.arc(0, 0, 34, 0, 2 * Math.PI);
      c.fillStyle = 'rgba(14, 19, 28, 0.84)';
      c.fill();
      c.strokeStyle = COLORS.borderTop;
      c.lineWidth = 1.5;
      c.stroke();
      c.strokeStyle = COLORS.accent;
      c.lineWidth = 4.5;
      c.lineCap = 'round';
      c.lineJoin = 'round';
      c.beginPath();
      c.moveTo(-12, 6);
      c.lineTo(0, -8);
      c.lineTo(12, 6);
      c.stroke();
      c.restore();
      return;
    }

    if (this.mode === 'bar') {
      this.drawEntryHint();
      this.drawDock();
      this.drawLayerCursors();
      c.globalAlpha = 1;
      return;
    }

    if (this.overlay === 'steps') {
      this.drawSteps();
      this.drawLayerCursors();
      c.globalAlpha = 1;
      return;
    }

    // `mode === 'menu'`: Content-fitted Floating Glass Sheet above + Floating Pill Dock below
    if (this.activeTab === 'places') this.drawPlacesSheet();
    else if (this.activeTab === 'seat') this.drawSeatSheet();
    else if (this.activeTab === 'light') this.drawLightSheet();
    else if (this.activeTab === 'ride') this.drawRideSheet();
    else if (this.activeTab === 'sky') this.drawSkySheet();
    else if (this.activeTab === 'help') this.drawOnboarding(true);
    else this.drawSettingsSheet();

    this.drawDock();
    this.drawLayerCursors();
    c.globalAlpha = 1;
  }

  dispose(): void {
    this.detachQuadLayer();
    this.hide(true);
    this.panel.geometry.dispose();
    this.panel.material.dispose();
    this.map.dispose();
    this.thumbnails.clear();
    this.target.dispose();
    for (const cursor of [...this.cursors, this.gazeCursor]) {
      cursor.traverse((mesh) => {
        if (mesh instanceof THREE.Mesh) {
          mesh.geometry.dispose();
          mesh.material.dispose();
        }
      });
    }
  }
}
