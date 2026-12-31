import { readJourney, type JourneyClock } from './journey';
import { airParams, normalizeAir, writeAir, type Atmosphere } from './atmosphere';
import { flightBounds } from './moduleLayout';
import { clampFov, parsePosition } from './navigation';
import type { CatalogData, RoomManifest, Vec3, ViewManifest } from '../types/catalog';
import { clamp, evaluateSunPath } from './coordinates';

export type LightMode = 'auto' | 'on' | 'off';

export interface DiscSettings { flow: number; doppler: number }

export function readDisc(view: ViewManifest, params?: URLSearchParams): DiscSettings | undefined {
  if (!view.blackHole) return;
  const flow = Number(params?.get('flow') || 1);
  const doppler = Number(params?.get('doppler') || view.blackHole.doppler);
  return {
    flow: Number.isFinite(flow) ? clamp(flow,.25,3) : 1,
    doppler: Number.isFinite(doppler) ? clamp(doppler,0,1) : view.blackHole.doppler,
  };
}

export interface ViewerSessionState {
  roomId: string;
  viewId: string;
  seatId: string;
  position: Vec3 | null; // feet in Room coordinates; only restored by explicit links
  flying: boolean;
  air: Atmosphere;
  journey?: JourneyClock;
  disc?: DiscSettings;
  fov?: number;
  vista: boolean;
  yawDeg: number; // offset relative to seat facing
  pitchDeg: number;
  lightsOn: boolean;
  lightMode: LightMode;
  roomEV: number; // -4..+4
  sunHour: number | null; // 0..24 when view has sunPath
  soundEnabled: boolean;
  musicVolume: number;
  soundVolume: number; // 0..1
  motionEnabled: boolean;
  interactiveStates: Record<string, string>; // controlId -> stateId
  disabledLuminaires: string[];
}

const STORAGE_KEY = 'locus-web.session.v1';

// Match the day/night switch on Vision Pro. Keep the last phase between
// sunset and the first two degrees of daylight so scrubbing doesn't flicker.
export function roomLights(mode: LightMode, elevation: number, previous = false): boolean {
  if (mode !== 'auto') return mode === 'on';
  if (!Number.isFinite(elevation)) return previous;
  return previous ? elevation < 2 : elevation <= 0;
}

export function defaultLightsForView(view: ViewManifest, sunHour: number | null, air = normalizeAir(undefined, view)): boolean {
  if (view.flexibleMotion?.underwater) return true;
  const {condition, sunPath} = view.environment;
  if (!sunPath) return condition === 'night' || condition === 'dusk';
  const sun = evaluateSunPath(sunPath, sunHour ?? sunPath.startHour ?? 9,
    air.sky === 'solar' || !sunPath.daySky ? 'authored' : air.arc, undefined, air.solarElevation);
  return roomLights('auto', sun.elevationDegrees);
}

export function defaultStateForPair(room: RoomManifest, view: ViewManifest): ViewerSessionState {
  const defaultHour = view.environment.sunPath ? (view.environment.sunPath.startHour ?? 9) : null;
  const interactiveStates: Record<string, string> = {};
  for (const ctrl of room.interactiveStates) {
    interactiveStates[ctrl.id] = ctrl.defaultStateID;
  }
  return {
    roomId: room.id,
    viewId: view.id,
    seatId: room.seats[0]?.id ?? '',
    position: null,
    flying: false,
    air: normalizeAir(undefined, view),
    journey: readJourney(view),
    disc: readDisc(view),
    vista: false,
    yawDeg: 0,
    pitchDeg: room.seats[0]?.initialPitchDegrees ?? 0,
    lightMode: 'auto',
    lightsOn: defaultLightsForView(view, defaultHour),
    roomEV: 0,
    sunHour: defaultHour,
    soundEnabled: true,
    musicVolume: .55,
    soundVolume: 0.75,
    motionEnabled: true,
    interactiveStates,
    disabledLuminaires: [],
  };
}

export function serializeShareUrl(state: ViewerSessionState, baseHref: string): string {
  const url = new URL(baseHref);
  const p = new URLSearchParams();
  p.set('room', state.roomId);
  writeAir(p, state.air, state.sunHour !== null);
  if (state.disc) {
    p.set('flow', String(state.disc.flow));
    p.set('doppler', String(state.disc.doppler));
  }
  if (state.fov && Math.abs(state.fov - 62) > .1) p.set('fov',state.fov.toFixed(1));
  if (state.journey) {
    p.set('at', state.journey.time.toFixed(3));
    p.set('speed', String(state.journey.speed));
    if (state.journey.paused) p.set('hold','1');
  }
  if (state.vista) p.set('vista', '1');
  p.set('view', state.viewId);
  if (state.position) p.set('pos', state.position.map(n => n.toFixed(3)).join(','));
  if (state.flying) p.set('fly', '1');
  if (state.seatId) p.set('seat', state.seatId);
  if (Math.abs(state.yawDeg) >= 0.5) p.set('yaw', state.yawDeg.toFixed(1));
  // Level is a deliberate angle even if the destination looks down by default.
  p.set('pitch', state.pitchDeg.toFixed(1));
  if (state.lightMode !== 'auto') p.set('lights', state.lightMode === 'on' ? '1' : '0');
  if (Math.abs(state.roomEV) >= 0.05) p.set('ev', state.roomEV.toFixed(2));
  if (state.sunHour !== null) p.set('hour', state.sunHour.toFixed(2));
  for (const [id,value] of Object.entries(state.interactiveStates)) p.set('control.'+id,value);
  for (const id of state.disabledLuminaires) p.append('disabledLamp',id);
  if (!state.soundEnabled) p.set('sound', '0');
  if (!state.motionEnabled) p.set('motion', '0');
  url.search = p.toString();
  url.hash = '';
  return url.toString();
}

export function parseShareParams(search: string, catalog: CatalogData): Partial<ViewerSessionState> | null {
  const p = new URLSearchParams(search);
  if (![...p.keys()].some((k) => ['sky','arc','weather','fov','cycle','vista','surf','swell','pos', 'fly', 'room', 'view', 'seat', 'yaw', 'pitch', 'lights', 'ev', 'hour', 'sound', 'motion'].includes(k))) {
    return null;
  }

  const out: Partial<ViewerSessionState> = {};
  const roomParam = p.get('room');
  if (roomParam && catalog.rooms.some((r) => r.id === roomParam)) {
    out.roomId = roomParam;
  }
  const viewParam = p.get('view');
  if (viewParam && catalog.views.some((v) => v.id === viewParam)) {
    out.viewId = viewParam;
  }
  const view = catalog.views.find(v => v.id === (out.viewId ?? catalog.defaultViewId)) ?? catalog.views[0];
  out.air = normalizeAir(airParams(p), view);
  out.journey = readJourney(view,p);
  out.disc = readDisc(view,p);
  const fov = Number(p.get('fov'));
  if (p.get('fov') && Number.isFinite(fov)) out.fov = clampFov(fov, !!out.disc || out.air.sky==='fireworks');
  out.vista = p.get('vista') === '1';
  const room = catalog.rooms.find(r => r.id === out.roomId);
  if (room) {
    out.interactiveStates = {};
    for (const c of room.interactiveStates) {
      const id=p.get('control.'+c.id);
      if (id && c.states.some(s=>s.id===id)) out.interactiveStates[c.id]=id;
    }
    const disabled=new Set(p.getAll('disabledLamp'));
    out.disabledLuminaires=room.lighting.luminaireGroups.map(l=>l.id).filter(id=>disabled.has(id));
  }
  if (room && p.has('pos')) out.position = parsePosition(p.get('pos'), flightBounds(room));
  if (p.has('fly')) out.flying = p.get('fly') === '1';
  const seatParam = p.get('seat');
  if (seatParam) out.seatId = seatParam;

  const yaw = Number(p.get('yaw'));
  if (p.has('yaw') && Number.isFinite(yaw)) out.yawDeg = clamp(yaw, -180, 180);

  const pitch = Number(p.get('pitch'));
  if (p.has('pitch') && Number.isFinite(pitch)) out.pitchDeg = clamp(pitch, -80, 80);

  if (p.has('lights')) {
    const lv = p.get('lights');
    if (lv === '1' || lv === 'true') out.lightsOn = true;
    if (lv === '0' || lv === 'false') out.lightsOn = false;
    if (out.lightsOn !== undefined) out.lightMode = out.lightsOn ? 'on' : 'off';
    if (lv === 'auto') out.lightMode = 'auto';
  }

  const ev = Number(p.get('ev'));
  if (p.has('ev') && Number.isFinite(ev)) out.roomEV = clamp(ev, -4, 4);

  const hour = Number(p.get('hour'));
  if (p.has('hour') && Number.isFinite(hour)) out.sunHour = ((hour % 24) + 24) % 24;

  if (p.has('sound')) {
    out.soundEnabled = p.get('sound') !== '0' && p.get('sound') !== 'false';
  }
  if (p.has('motion')) {
    out.motionEnabled = p.get('motion') !== '0' && p.get('motion') !== 'false';
  }
  return out;
}

export function loadPersistedState(catalog: CatalogData): Partial<ViewerSessionState> | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<ViewerSessionState>;
    const out: Partial<ViewerSessionState> = {};
    if (parsed.roomId && catalog.rooms.some((r) => r.id === parsed.roomId)) out.roomId = parsed.roomId;
    if (parsed.viewId && catalog.views.some((v) => v.id === parsed.viewId)) out.viewId = parsed.viewId;
    if (typeof parsed.seatId === 'string') out.seatId = parsed.seatId;
    if (parsed.lightMode === 'on' || parsed.lightMode === 'off' || parsed.lightMode === 'auto') {
      out.lightMode = parsed.lightMode;
    }
    if (typeof parsed.lightsOn === 'boolean') out.lightsOn = parsed.lightsOn;
    if (typeof parsed.roomEV === 'number' && Number.isFinite(parsed.roomEV)) out.roomEV = clamp(parsed.roomEV, -4, 4);
    if (typeof parsed.sunHour === 'number' && Number.isFinite(parsed.sunHour)) out.sunHour = ((parsed.sunHour % 24) + 24) % 24;
    if (typeof parsed.soundEnabled === 'boolean') out.soundEnabled = parsed.soundEnabled;
    if (typeof parsed.musicVolume==='number' && Number.isFinite(parsed.musicVolume)) {
      out.musicVolume=clamp(parsed.musicVolume,0,1);
    }
    if (typeof parsed.soundVolume === 'number' && Number.isFinite(parsed.soundVolume)) {
      out.soundVolume = clamp(parsed.soundVolume, 0, 1);
    }
    if (typeof parsed.motionEnabled === 'boolean') out.motionEnabled = parsed.motionEnabled;
    const view = catalog.views.find(v => v.id === out.viewId);
    if (view) out.air = normalizeAir(parsed.air, view);
    return out;
  } catch {
    return null;
  }
}

export function savePersistedState(state: ViewerSessionState): void {
  try {
    window.localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        roomId: state.roomId,
        viewId: state.viewId,
        seatId: state.seatId,
        air: state.air,
        lightMode: state.lightMode,
        lightsOn: state.lightsOn,
        roomEV: state.roomEV,
        sunHour: state.sunHour,
        soundEnabled: state.soundEnabled,
        musicVolume: state.musicVolume,
        soundVolume: state.soundVolume,
        motionEnabled: state.motionEnabled,
      }),
    );
  } catch {
    // Ignore storage quota or private browsing restrictions
  }
}

export function resolveInitialState(catalog: CatalogData, search: string): ViewerSessionState {
  const urlOverride = parseShareParams(search, catalog);
  const stored = loadPersistedState(catalog);
  const source = urlOverride ?? stored ?? {};

  const room =
    catalog.rooms.find((r) => r.id === source.roomId) ??
    catalog.rooms.find((r) => r.id === catalog.defaultRoomId) ??
    catalog.rooms[0];
  const view =
    catalog.views.find((v) => v.id === source.viewId) ??
    catalog.views.find((v) => v.id === catalog.defaultViewId) ??
    catalog.views[0];

  const base = defaultStateForPair(room, view);
  const validSeat = room.seats.find((s) => s.id === source.seatId) ?? room.seats[0];

  const air = source.air ?? base.air;
  const night = air.sky !== 'original' && air.sky !== 'solar';
  const sunHour = view.environment.sunPath
    ? (air.sky === 'solar' ? 12 : air.sky === 'lunar' ? 0 : air.sky === 'fireworks' ? (source.sunHour!=null && (source.sunHour>=21 || source.sunHour<3) ? source.sunHour : 22.5) : source.sunHour ?? (night ? 0 : base.sunHour))
    : null;

  return {
    ...base,
    interactiveStates: {...base.interactiveStates,...source.interactiveStates},
    disabledLuminaires: source.disabledLuminaires ?? [],
    seatId: validSeat?.id ?? base.seatId,
    fov: source.fov ?? 62,
    journey: source.journey ?? base.journey,
    disc: source.disc ?? base.disc,
    position: source.position ?? null,
    flying: source.flying ?? false,
    vista: source.vista ?? false,
    air,
    yawDeg: source.yawDeg ?? 0,
    pitchDeg: source.pitchDeg ?? (source.vista || source.position ? 0 : validSeat?.initialPitchDegrees ?? 0),
    lightMode: source.lightMode ?? 'auto',
    lightsOn: !source.lightMode || source.lightMode === 'auto'
      ? defaultLightsForView(view, sunHour, air) : source.lightMode === 'on',
    roomEV: source.roomEV ?? base.roomEV,
    sunHour,
    soundEnabled: source.soundEnabled ?? stored?.soundEnabled ?? base.soundEnabled,
    musicVolume: stored?.musicVolume ?? base.musicVolume,
    soundVolume: stored?.soundVolume ?? base.soundVolume,
    motionEnabled: source.motionEnabled ?? base.motionEnabled,
  };
}
