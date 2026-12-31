import { showSeconds } from './fireworks';
import type { ViewManifest } from '../types/catalog';
import { clamp, smoothstep, sunArcs, type SunArc } from './coordinates';

export const skies = ['original', 'moon', 'galaxy', 'aurora', 'solar', 'lunar', 'fireworks'] as const;
export type SkyMode = typeof skies[number];
export type Weather = 'clear' | 'rain' | 'snow';
export type Cycle = 0 | 120 | 600 | 86400;

export const defaultDayCycle: Cycle = 600;

export interface Atmosphere {
  /** Optional west-southwest sightline in the View, independent of the camera. */
  sunsetAzimuth?: number;
  weather: Weather;
  amount: number;
  cycle: Cycle;
  sky: SkyMode;
  /** Optional noon altitude for a staged solar transit, in degrees. */
  solarElevation?: number;
  arc: SunArc;
  illumination: number;
  progress: number;
  playing: boolean;
  swell: number;
  surf: boolean;
}

export const originalAir: Readonly<Atmosphere> = {
  arc: 'summer', weather: 'clear', amount: .55, cycle: 0, sky: 'original', illumination: 1,
  progress: 0, playing: true, swell: 1, surf: false,
};

export function hasWeather(view: ViewManifest): boolean {
  return !view.celestial && !view.nearOrbit && !view.blackHole && !view.flexibleMotion?.underwater;
}

export function hasNightSky(view: ViewManifest): boolean {
  return Boolean((view.sky?.maskUrl || view.sky?.paintedHorizon) && hasWeather(view));
}

export function hasSurf(view: ViewManifest): boolean {
  return !!view.water?.regions?.some(r => r.contactCalibration?.waterCoverageUrl && r.blend?.horizonSkirt);
}

export function canShow(view: ViewManifest, mode: SkyMode): boolean {
  if (mode === 'original') return true;
  if (!hasNightSky(view)) return false;
  return mode !== 'solar' || !!view.environment.sunPath?.daySky;
}

export function isEclipse(mode: SkyMode): boolean { return mode === 'solar' || mode === 'lunar'; }

export function isTimedSky(mode: SkyMode) { return isEclipse(mode) || mode==='fireworks'; }

function bounded(value: unknown, fallback: number, min: number, max: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? clamp(value, min, max) : fallback;
}

export function normalizeAir(raw: Partial<Atmosphere> | undefined, view: ViewManifest): Atmosphere {
  const a = raw ?? {};
  const sky = a.sky && skies.includes(a.sky) && canShow(view, a.sky) ? a.sky : 'original';
  const timed = isTimedSky(sky);
  return {
    sky,
    solarElevation: sky === 'solar' && Number.isFinite(a.solarElevation)
      ? clamp(a.solarElevation!, 10, 85) : undefined,
    arc: view.environment.sunPath?.daySky && a.arc && sunArcs.includes(a.arc) ? a.arc : originalAir.arc,
    weather: hasWeather(view) && !timed && (a.weather === 'rain' || a.weather === 'snow') ? a.weather : 'clear',
    amount: bounded(a.amount, originalAir.amount, .1, 1),
    cycle: timed || !view.environment.sunPath ? 0 :
      a.cycle === 0 || a.cycle === 120 || a.cycle === 86400 ? a.cycle : defaultDayCycle,
    sunsetAzimuth: view.environment.sunPath?.daySky && Number.isFinite(a.sunsetAzimuth)
      ? clamp(a.sunsetAzimuth!, -180, 180) : undefined,
    illumination: bounded(a.illumination, originalAir.illumination, 0, 1),
    swell: bounded(a.swell, 1, .25, 2),
    surf: a.surf === true && hasSurf(view),
    progress: timed ? bounded(a.progress, 0, 0, 1) : 0,
    playing: !timed || (a.playing !== false && a.progress !== 1),
  };
}

export function airParams(p: URLSearchParams): Partial<Atmosphere> {
  const value = (k: string) => p.get(k)?.trim() ? Number(p.get(k)) : undefined;
  return {
    arc: p.get('arc') as SunArc, sky: p.get('sky') as SkyMode, weather: p.get('weather') as Weather,
    cycle: value('cycle') as Cycle, amount: value('amount'), swell: value('swell'),
    illumination: value('phase'), progress: value('progress'), playing: p.get('play') !== '0',
    solarElevation: value('solarElevation'), sunsetAzimuth: value('sunsetAzimuth'),
    surf: p.get('surf') === '1',
  };
}

export function writeAir(p: URLSearchParams, a: Atmosphere, hasClock = true): void {
  if (a.weather !== 'clear') {
    p.set('weather', a.weather);
    p.set('amount', String(a.amount));
  }
  if (a.sky !== 'original') p.set('sky', a.sky);
  if (a.arc !== originalAir.arc) p.set('arc',a.arc);
  // A deliberate Still must round-trip now that an omitted cycle means 10 min.
  if (hasClock && !isTimedSky(a.sky)) p.set('cycle', String(a.cycle));
  if (a.sunsetAzimuth !== undefined) p.set('sunsetAzimuth', String(a.sunsetAzimuth));
  if (a.sky === 'moon') p.set('phase', String(a.illumination));
  if (a.sky === 'solar' && a.solarElevation !== undefined) p.set('solarElevation', String(a.solarElevation));
  if (a.surf) p.set('surf', '1');
  if (a.swell !== 1) p.set('swell', String(a.swell));
  if (isTimedSky(a.sky)) {
    p.set('progress', a.progress.toFixed(5));
    if (!a.playing) p.set('play', '0');
  }
}

/**
 * Scale-free transit in apparent solar/lunar radii. Compress the long partial
 * phases and linger near the centre. No frame counters or wall-clock jumps.
 */
export function eclipseOffset(progress: number): number {
  const t = clamp(progress * 2 - 1, -1, 1);
  return t * (.29 + 2.16 * t * t);
}

export function solarDimming(progress: number): number {
  const d = Math.abs(eclipseOffset(progress));
  const partial = 1 - smoothstep(0, 2.04, d);
  return .64 * partial + .36 * (1 - smoothstep(.038, .36, d));
}

export const eclipseSeconds = 72;

export function advanceAtmosphere(a: Atmosphere, hour: number | null, dt: number): number | null {
  if (a.sky==='fireworks') {
    if (a.playing) a.progress=(a.progress+dt/showSeconds)%1;
  } else if (isEclipse(a.sky)) {
    if (a.playing) {
      a.progress = Math.min(1, a.progress + dt / eclipseSeconds);
      if (a.progress >= 1) a.playing = false;
    }
  } else if (a.cycle && hour !== null) {
    return (hour + dt * (24 / a.cycle)) % 24;
  }
  return hour;
}
