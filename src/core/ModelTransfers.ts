import { LoaderUtils } from 'three';
import type { GLTF } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { RoomManifest, ViewManifest, ModelFile } from '../types/catalog';
import { cdnUrl, sharedGltfLoader } from './assets';

export type FieldTransfer = { triangles: number; buffers: Promise<ArrayBuffer[]> };
export type OpenModel = () => Promise<GLTF>;
export type TransferStatus = { loaded: number; total: number; assembling: boolean };

type Source = { url: string; bytes: number; received: number };

/** Start the independent network jobs together. Delay parsing until each
 * off-scene stage needs its model, leaving GPU ownership with that stage. */
export class ModelTransfers {
  readonly room?: OpenModel;
  readonly modules?: OpenModel[];
  readonly view?: OpenModel;
  readonly field?: FieldTransfer;
  private readonly abort = new AbortController();
  private readonly sources: Source[] = [];
  private last = -1;

  constructor(room: RoomManifest | null, view: ViewManifest,
              private readonly notify: (status: TransferStatus) => void, compact = false) {
    if (room) {
      this.room = this.start(room.sceneUrl, room);
      this.modules = room.repeatableModules?.map(module => this.start(module.sceneUrl, module));
    }
    const mg = view.midground;
    if (mg?.glbUrl) this.view = this.start(mg.glbUrl, mg);
    const field = view.flexibleMotion;
    if (field) {
      const profile = compact && field.compact ? field.compact : field;
      const buffers = this.transfer(profile, profile.urls.map((url, i) => ({
        url, bytes: profile.byteCounts?.[i] ?? 0, received: 0,
      })));
      // As for the GLB transfers, staging can be cancelled before the await.
      void buffers.catch(() => {});
      this.field = { triangles: profile.triangles, buffers };
    }
    this.update();
  }

  private update(): void {
    if (this.abort.signal.aborted || !this.sources.length) return;
    let loaded = 0, total = 0;
    for (const s of this.sources) {
      loaded += s.received;
      total += s.bytes;
    }
    const percent = Math.floor(100 * loaded / Math.max(total, 1));
    if (this.last === percent) return;
    this.last = percent;
    this.notify({ loaded, total, assembling: loaded >= total });
  }

  private async request(src: Source, packed: boolean): Promise<ArrayBuffer> {
    const response = await fetch(cdnUrl(src.url), { signal: this.abort.signal });
    if (!response.ok) throw new Error(`Model download failed (${response.status})`);
    // Catalog sizes can predate instrument binding. Use the actual length for
    // legacy, unencoded responses. Backpressure keeps temporary storage small.
    const size = Number(response.headers.get('content-length'));
    if (!packed && size && !response.headers.get('content-encoding')) src.bytes = size;
    const stream = typeof TransformStream === 'undefined' ? null : response.body?.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform: (chunk, controller) => {
        src.received += chunk.byteLength;
        if (packed && src.received > src.bytes) throw new Error('Model part too large');
        src.bytes = Math.max(src.bytes, src.received);
        this.update();
        controller.enqueue(chunk);
      },
    }));
    const bytes = await (stream ? new Response(stream) : response).arrayBuffer();
    if (packed && bytes.byteLength !== src.bytes) throw new Error('Incomplete model part');
    src.received = src.bytes = bytes.byteLength;
    this.update();
    return bytes;
  }

  private async transfer(file: ModelFile, raw: Source[]): Promise<ArrayBuffer[]> {
    if (file.gzipParts?.length && raw.length && raw.every(r => r.bytes > 0) && typeof DecompressionStream !== 'undefined') {
      const parts = file.gzipParts.map(p => ({ ...p, received: 0 }));
      this.sources.push(...parts);
      try {
        // Limit concurrency per model. Even over HTTP/1.1 that leaves two
        // connections free for the poster and small environment resources.
        const data: ArrayBuffer[] = [];
        const lane = async (i: number) => {
          for (; i < parts.length && this.sources.includes(parts[i]); i += 2) {
            data[i] = await this.request(parts[i], true);
          }
        };
        await Promise.all([lane(0), lane(1)]);
        const stream = new Blob(data).stream().pipeThrough(new DecompressionStream('gzip'));
        const reader = stream.getReader();
        const buffer = new Uint8Array(raw.reduce((size, part) => size + part.bytes, 0));
        let offset = 0;
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          if (offset + value.length > buffer.length || this.abort.signal.aborted) {
            await reader.cancel();
            throw new Error('Unexpected model length');
          }
          buffer.set(value, offset);
          offset += value.length;
        }
        if (offset !== buffer.length) throw new Error('Incomplete model');
        // The field format ends each batch at a 4-byte boundary. A
        // single buffer holds all the original batches without a copy.
        return [buffer.buffer];
      } catch (error) {
        if (this.abort.signal.aborted) throw error;
        // An older cache or a partial deployment may only have canonical files.
        this.sources.splice(this.sources.indexOf(parts[0]), parts.length);
        this.last = -1;
        this.sources.push(...raw);
        this.update();
      }
    } else {
      this.sources.push(...raw);
    }
    return Promise.all(raw.map(part => this.request(part, false)));
  }

  private start(url: string, file: ModelFile): OpenModel {
    const bytes = this.transfer(file, [{ url, bytes: file.stats?.glbByteCount ?? 0, received: 0 }]);
    // The other stage can fail before this promise is consumed.
    void bytes.catch(() => {});
    return async () => {
      const [buffer] = await bytes;
      if (this.abort.signal.aborted) throw new Error('Cancelled');
      return sharedGltfLoader.parseAsync(buffer, LoaderUtils.extractUrlBase(cdnUrl(url)));
    };
  }

  cancel(): void {
    this.abort.abort();
  }
}
