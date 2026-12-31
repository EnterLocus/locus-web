import type {CatalogData} from '../types/catalog';
import {resolveInitialState, serializeShareUrl, type ViewerSessionState} from './state';
import presets from './scenes.json';

export interface Scene {
  id: string;
  title: string;
  search: string;
  cover: string;
  saved?: boolean;
}

const storageKey='locus-web.scenes.v1';
export const sceneLimit=24;

/** Scene presets are compositions of already admitted content. A smaller
 * catalog must not quietly substitute its default Room or View. */
export function scenes(catalog: CatalogData): Scene[] {
  return presets.flatMap(p=>{
    const room = catalog.rooms.find(r=>r.id==='space.'+p.room);
    const view = catalog.views.find(v=>v.id==='destination.'+p.view);
    if (!room || !view) return [];
    const params=new URLSearchParams(p.params);
    params.set('room',room.id);
    params.set('view',view.id);
    return [{id:p.id,title:p.title,search:params.toString(),cover:'./places/'+p.id+'.webp'}];
  });
}

export function sceneState(catalog: CatalogData, scene: Scene): ViewerSessionState {
  return resolveInitialState(catalog,scene.search);
}

// Preserve old short links when multiple featured scenes become one.
// These aliases do not add duplicate cards to Places.
const sceneAliases = new Map([
  ['hilltop-starmine', 'fireworks'],
  ['lighthouse-hanabi', 'fireworks'],
  ['winter-fireworks', 'fireworks'],
  ['snowy-alpine-ridge', 'winter'],
  ['cafe-rain', 'rainy-crescent'],
  ['crescent-lighthouse', 'shallow-bay-lighthouse'],
]);

// Bookmarks to retired cards retain their original public pair. They never
// reappear as featured cards or replace explicit Room and View links.
const retired = new Map([
  ['alpine-scriptorium','room=space.alpine-scriptorium&view=destination.alpine-ridge&seat=seat.fireside&hour=16.88&arc=equinox&lights=1&ev=.8&yaw=-10&pitch=14&fov=67&sunsetAzimuth=-51'],
  ['coastal-loggia','room=space.mediterranean-loggia&view=destination.sunlit-bay&seat=seat.center&hour=17.2&lights=1'],
]);

// Only use a curated cover for its own short link. A custom Room and
// View share may use a very different time, seat or sky.
export function arrivalCover(roomId:string, viewId:string, search:string):string|undefined {
  if (roomId==='space.ocean-line-car' && viewId==='destination.ocean-line') return './places/ocean-line-full.webp';
  const args=new URLSearchParams(search);
  if (args.has('room') || args.has('view')) return;
  const raw=args.get('scene') ?? '';
  const id=sceneAliases.get(raw) ?? raw;
  const p=presets.find(s=>s.id===id);
  if (p && 'space.'+p.room===roomId && 'destination.'+p.view===viewId) return './places/'+p.id+'.webp';
}

// Short scene links always reopen a curated composition. Full Share links
// include a Room/View pair and retain their own coordinates and controls.
export function arrivalState(catalog: CatalogData, search: string): ViewerSessionState {
  const args = new URLSearchParams(search);
  const explicitPair = args.has('room') || args.has('view');
  const home = [...args.keys()].every(k => k.startsWith('utm_') ||
    ['lang','sound','scene','quality','gclid','fbclid'].includes(k));
  const featured = explicitPair ? [] : scenes(catalog);
  const id = args.get('scene') ?? '';
  const slug = sceneAliases.get(id) ?? id;
  const bookmark = explicitPair ? undefined : retired.get(slug);
  const old = bookmark && new URLSearchParams(bookmark);
  const available = old && catalog.rooms.some(r=>r.id===old.get('room')) &&
    catalog.views.some(v=>v.id===old.get('view'));
  const composition = featured.find(s => s.id === slug)?.search ??
    (available ? bookmark : undefined) ??
    (home ? featured.find(s => s.id === 'ocean-line')?.search : undefined);
  if (!composition) return resolveInitialState(catalog, search);
  const params = new URLSearchParams(composition);
  for (const key of new Set(args.keys())) {
    params.delete(key);
    for (const value of args.getAll(key)) params.append(key,value);
  }
  return resolveInitialState(catalog, params.toString());
}

export function savedScenes(catalog: CatalogData): Scene[] {
  try {
    const raw: unknown=JSON.parse(localStorage.getItem(storageKey) ?? '[]');
    if (!Array.isArray(raw)) return [];
    return raw.slice(0,sceneLimit).flatMap(item=>{
      if (!item || typeof item.title!=='string' || !/^saved-[\da-f-]{8,40}$/.test(item.id) ||
        typeof item.search!=='string' || item.search.length>4096) return [];
      const params=new URLSearchParams(item.search);
      if (!catalog.rooms.some(r=>r.id===params.get('room')) ||
          !catalog.views.some(v=>v.id===params.get('view'))) return [];
      const cover=typeof item.cover==='string' && /^data:image\/(?:jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(item.cover)
        ? item.cover : '';
      return [{id:item.id,title:item.title.slice(0,64),search:item.search,cover,saved:true}];
    });
  } catch {return [];}
}

export function addScene(catalog: CatalogData, title:string, s:ViewerSessionState, cover:string) {
  const list=savedScenes(catalog);
  if (list.length>=sceneLimit || !title.trim()) return false;
  const params=new URL(serializeShareUrl(s,'https://web.enterlocus.com/')).searchParams;
  // Personal sound preferences belong to the device, not to a place.
  params.delete('sound');
  const id='saved-'+Date.now().toString(16);
  try {
    localStorage.setItem(storageKey,JSON.stringify([{id,title:title.trim().slice(0,64),search:params.toString(),cover},...list]));
    return true;
  } catch {return false;}
}

export function removeScene(catalog:CatalogData,id:string) {
  try {
    localStorage.setItem(storageKey,JSON.stringify(savedScenes(catalog).filter(s=>s.id!==id)));
    return true;
  } catch {return false;}
}
