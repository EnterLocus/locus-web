import { clamp } from './coordinates';
import type { CatalogData, ViewManifest } from '../types/catalog';

export interface JourneyClock {
  time: number;
  speed: number;
  paused: boolean;
}
export interface JourneyBounds {
  duration: number;
  meters: number;
  speedRange: [number,number];
}

export function readJourney(view: ViewManifest, params?: URLSearchParams): JourneyClock | undefined {
  const spec = view.ambientAnimations?.find(a => view.midground?.animationNames?.includes(a.id));
  if (!spec) return;
  const [min,max] = spec.speedRange ?? [.5,1.5];
  const speed = Number(params?.get('speed') || spec.defaultSpeed || 1);
  const time = Number(params?.get('at') ?? 0);
  return {
    time: Number.isFinite(time) ? clamp(time,0,86400) : 0,
    speed: clamp(Number.isFinite(speed) ? speed : 1,min,max),
    paused: params?.has('hold') ? params.get('hold') === '1' : spec.isEnabledByDefault === false,
  };
}

export function journeyTime(t: number): string {
  const seconds = Math.floor(t);
  return Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');
}

// Resolve editorial pairings only when both releases and a moving track are
// actually present. The individual Room and View pickers remain independent.
export function availableJourney(catalog: CatalogData) {
  for (const pair of catalog.journeys ?? []) {
    const room = catalog.rooms.find(r=>r.id === pair.roomId);
    const view = catalog.views.find(v=>v.id === pair.viewId);
    if (room && view && readJourney(view)) return { room, view };
  }
}
