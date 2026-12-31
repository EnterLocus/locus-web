import { cdnUrl } from '../core/assets';
import type { SoundSourceSpec } from '../types/catalog';
import index from './roomTracks.json';

export const roomTracks = index.tracks;
// WebKit's ephemeral IndexedDB supports byte buffers but can abort Blob writes.
type Entry = {room:string,clip:ArrayBuffer};
type PCM = {sampleRate:number,out:Float32Array<ArrayBuffer>[]};

type ResolvedTrack =
  | { key: string; kind: 'cdn'; title: string; gain: number; clip: string; fadeIn: number }
  | { key: string; kind: 'local'; title: string; gain: number; sha256: string; fadeIn: number };

async function storage<T>(op:(store:IDBObjectStore)=>IDBRequest<T>, write=false):Promise<T> {
  return new Promise((resolve,reject)=>{
    const request=indexedDB.open('locus-room-music',1);
    request.onupgradeneeded=()=>request.result.createObjectStore('clips');
    request.onerror=()=>reject(request.error);
    request.onsuccess=()=>{
      const db=request.result;
      const tx=db.transaction('clips',write?'readwrite':'readonly');
      db.close();
      tx.onabort=()=>reject(tx.error);
      try {
        const result=op(tx.objectStore('clips'));
        tx.oncomplete=()=>resolve(result.result);
      } catch (error) {
        tx.abort();
        reject(error);
      }
    };
  });
}

function processFile<T>(message:{file:File}|{clip:ArrayBuffer}):Promise<T> {
  return new Promise((resolve,reject)=>{
    const worker=new Worker(new URL('./music.worker.ts',import.meta.url),{type:'module'});
    worker.onerror=()=>{worker.terminate();reject(new Error('Decoder unavailable'));};
    worker.onmessage=({data})=>{
      worker.terminate();
      if(data) resolve(data as T);
      else reject(new Error('Unsupported audio file'));
    };
    worker.postMessage(message,'clip' in message ? [message.clip] : []);
  });
}

/** Room background music. Prefers CDN music tracks bundled with the Room, with
 * optional device-only local imports as a fallback, and otherwise selects a
 * random track from the shared free-room music pool. View changes and Hide Room
 * never alter the active playhead. */
export class RoomMusic extends EventTarget {
  readonly stored=new Set<string>();
  readonly ready:Promise<void>;
  private generation=0;
  private current='';
  private source?: AudioBufferSourceNode;
  private level?: GainNode;
  private volume=.55;
  private enabled=true;
  private ctx?:AudioContext;
  private room='';
  private cdnSource: SoundSourceSpec | null = null;
  private pool: SoundSourceSpec[] = [];
  private poolPick: SoundSourceSpec | null = null;
  private lastPoolClip = '';
  private rng: () => number = Math.random;
  private transfer = new AbortController();
  private cachedClip = '';
  private cachedBuffer: AudioBuffer | null = null;
  error=false;

  constructor(rng?: () => number) {
    super();
    if (rng) this.rng = rng;
    this.ready=this.readIndex();
  }

  get activeTrack(): { title: string; kind: 'cdn' | 'local'; pooled?: boolean } | null {
    const track = this.resolveTrack();
    return track ? { title: track.title, kind: track.kind, ...(track.pooled ? { pooled: true } : {}) } : null;
  }

  get hasTrack(): boolean {
    return this.resolveTrack() !== null;
  }

  get poolSize(): number {
    return this.pool.length;
  }

  setPool(sources: SoundSourceSpec[]): void {
    const seen = new Set<string>();
    const next: SoundSourceSpec[] = [];
    for (const s of sources) {
      if (s.role !== 'music' || !s.clips?.length) continue;
      const clip = s.clips[0];
      if (seen.has(clip)) continue;
      seen.add(clip);
      next.push(s);
    }
    this.pool = next;
    const prevTitle = this.activeTrack?.title ?? '';
    if (this.room && !this.cdnSource && !this.stored.has(this.room) && !this.poolPick && this.pool.length > 0) {
      this.poolPick = this.pickFromPool();
    }
    this.sync();
    if ((this.activeTrack?.title ?? '') !== prevTitle) this.dispatchEvent(new Event('change'));
  }

  private pickFromPool(): SoundSourceSpec | null {
    if (!this.pool.length) return null;
    const candidates =
      this.pool.length > 1 && this.lastPoolClip
        ? this.pool.filter((s) => s.clips[0] !== this.lastPoolClip)
        : this.pool;
    const list = candidates.length ? candidates : this.pool;
    const idx = Math.min(list.length - 1, Math.max(0, Math.floor(this.rng() * list.length)));
    const picked = list[idx];
    this.lastPoolClip = picked.clips[0];
    return picked;
  }

  private resolveTrack(): (ResolvedTrack & { pooled?: boolean }) | null {
    if (!this.room) return null;
    if (this.cdnSource && this.cdnSource.clips.length > 0) {
      const clip = this.cdnSource.clips[0];
      return {
        key: `cdn:${clip}`,
        kind: 'cdn',
        title: this.cdnSource.title || this.cdnSource.id,
        gain: this.cdnSource.gain,
        clip,
        fadeIn: this.cdnSource.playback.fadeInSeconds ?? 1,
      };
    }
    if (this.stored.has(this.room)) {
      const local = roomTracks.find(t => t.room === this.room);
      if (local) {
        return {
          key: `local:${local.room}`,
          kind: 'local',
          title: local.title,
          gain: local.gain,
          sha256: local.sha256,
          fadeIn: 1,
        };
      }
    }
    if (this.poolPick && this.poolPick.clips.length > 0) {
      const clip = this.poolPick.clips[0];
      return {
        key: `cdn:${clip}`,
        kind: 'cdn',
        title: this.poolPick.title || this.poolPick.id,
        gain: this.poolPick.gain,
        clip,
        fadeIn: this.poolPick.playback.fadeInSeconds ?? 1,
        pooled: true,
      };
    }
    return null;
  }

  private async readIndex() {
    try {
      const keys=await storage(s=>s.getAllKeys());
      this.stored.clear();
      for(const t of roomTracks) if(keys.includes(t.sha256)) this.stored.add(t.room);
      this.sync();
      this.dispatchEvent(new Event('change'));
    } catch { /* Playback is opt-in. Browser storage may be restricted. */ }
  }

  async add(files:File[]): Promise<{added:number, rejected:number}> {
    const imported=new Set<string>();
    let rejected=0;
    for (const file of files) {
      let entries:Entry[];
      try {entries=await processFile<Entry[]>({file});}
      catch {rejected++;continue;}
      await storage(store=>{
        for(const {room,clip} of entries){
          const key=roomTracks.find(t=>t.room===room)!.sha256;
          store.put(clip,key);
          imported.add(room);
        }
        return store.count();
      },true);
    }
    await this.readIndex();
    return {added:imported.size,rejected};
  }

  async clear() {
    await storage(s=>s.clear(),true);
    await this.readIndex();
  }

  setRoomTrack(room: string, source: SoundSourceSpec | null) {
    const prevKey = this.cdnSource?.clips[0] ?? '';
    const nextKey = source?.clips[0] ?? '';
    if (
      this.room === room &&
      prevKey === nextKey &&
      this.cdnSource?.gain === source?.gain &&
      this.cdnSource?.title === source?.title
    ) {
      return;
    }
    const prevTitle = this.activeTrack?.title ?? '';
    const roomChanged = this.room !== room;
    this.room = room;
    this.cdnSource = room ? source : null;
    if (!room || this.cdnSource || this.stored.has(room)) {
      this.poolPick = null;
    } else if (roomChanged || !this.poolPick) {
      this.poolPick = this.pickFromPool();
    }
    this.sync();
    if ((this.activeTrack?.title ?? '') !== prevTitle) this.dispatchEvent(new Event('change'));
  }

  setRoom(room:string) {
    if (this.room === room) return;
    const prevTitle = this.activeTrack?.title ?? '';
    this.room=room;
    if (!room) {
      this.cdnSource = null;
      this.poolPick = null;
    } else if (!this.cdnSource && !this.stored.has(room)) {
      this.poolPick = this.pickFromPool();
    } else {
      this.poolPick = null;
    }
    this.sync();
    if ((this.activeTrack?.title ?? '') !== prevTitle) this.dispatchEvent(new Event('change'));
  }

  setSource(source: SoundSourceSpec | null) {
    const prevKey = this.cdnSource?.clips[0] ?? '';
    const nextKey = source?.clips[0] ?? '';
    if (prevKey === nextKey && this.cdnSource?.gain === source?.gain && this.cdnSource?.title === source?.title) return;
    const prevTitle = this.activeTrack?.title ?? '';
    this.cdnSource = source;
    if (source) {
      this.poolPick = null;
    } else if (this.room && !this.stored.has(this.room) && !this.poolPick) {
      this.poolPick = this.pickFromPool();
    }
    this.sync();
    if ((this.activeTrack?.title ?? '') !== prevTitle) this.dispatchEvent(new Event('change'));
  }

  connect(ctx:AudioContext) { this.ctx=ctx; this.sync(); }

  mix(enabled:boolean, volume:number) {
    this.enabled=enabled;
    this.volume=volume;
    this.sync();
  }

  private sync() {
    const ctx=this.ctx;
    if(!ctx) return;
    const track=this.resolveTrack();
    const id=track?.key??'';
    const audible=this.enabled && this.volume>0;
    if (this.current===id && (this.source || (audible && !this.error))) {
      if (this.level && track) {
        const now=ctx.currentTime;
        this.level.gain.cancelScheduledValues(now);
        this.level.gain.setValueAtTime(this.level.gain.value, now);
        this.level.gain.setTargetAtTime(audible?this.volume*track.gain:0,now,.065);
      }
      return;
    }
    this.fadeOut();
    this.error=false;
    if (!track || !audible) return;
    this.current=id;
    const generation=this.generation;
    void this.play(ctx,track,generation).catch((err)=>{
      if (generation!==this.generation) return;
      if (err instanceof DOMException && err.name === 'AbortError') return;
      this.error=true;
      this.current='';
      this.dispatchEvent(new Event('change'));
    });
  }

  private async decodeTrack(ctx: AudioContext, track: ResolvedTrack, signal: AbortSignal): Promise<AudioBuffer> {
    if (track.kind === 'cdn') {
      if (this.cachedClip === track.clip && this.cachedBuffer) return this.cachedBuffer;
      const res = await fetch(cdnUrl(track.clip), { signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const arr = await res.arrayBuffer();
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
      const buffer = await ctx.decodeAudioData(arr);
      if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
      this.cachedClip = track.clip;
      this.cachedBuffer = buffer;
      return buffer;
    }
    const clip:ArrayBuffer=await storage(s=>s.get(track.sha256));
    const {sampleRate,out}=await processFile<PCM>({clip});
    const buffer=ctx.createBuffer(2,out[0].length,sampleRate);
    buffer.copyToChannel(out[0],0);
    buffer.copyToChannel(out[1],1);
    return buffer;
  }

  private async play(ctx:AudioContext, track:ResolvedTrack, generation:number) {
    this.transfer.abort();
    this.transfer = new AbortController();
    const buffer = await this.decodeTrack(ctx, track, this.transfer.signal);
    if (generation!==this.generation || this.ctx !== ctx) return;
    const voice=this.source=ctx.createBufferSource();
    const level=this.level=ctx.createGain();
    const target = this.enabled ? this.volume * track.gain : 0;
    const now = ctx.currentTime;
    level.gain.value=0;
    level.gain.setValueAtTime(0,now);
    level.gain.linearRampToValueAtTime(target,now+Math.max(.05,track.fadeIn));
    voice.buffer=buffer;
    voice.loop=true;
    voice.connect(level).connect(ctx.destination);
    voice.start();
    this.dispatchEvent(new Event('change'));
  }

  private fadeOut() {
    this.generation++;
    this.transfer.abort();
    this.current='';
    const {source,level,ctx}=this;
    if(!source || !level || !ctx) return;
    const now=ctx.currentTime;
    level.gain.cancelScheduledValues(now);
    level.gain.setValueAtTime(level.gain.value,now);
    level.gain.setTargetAtTime(0,now,.076);
    source.stop(now+.5);
    source.onended=()=>{source.disconnect();level.disconnect();};
    this.source=undefined;
    this.level=undefined;
  }

  dispose() {
    this.fadeOut();
    this.cachedClip='';
    this.cachedBuffer=null;
    this.ctx=undefined;
  }
}
