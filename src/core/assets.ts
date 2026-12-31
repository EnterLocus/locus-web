import * as THREE from 'three';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import type { AttributionsData, CatalogData } from '../types/catalog';

const rawCdnBase = (import.meta.env.VITE_CDN_BASE_URL as string | undefined)?.trim() || './cdn';
export const CDN_BASE_URL = rawCdnBase.replace(/\/+$/, '');

export function cdnUrl(relativePath: string): string {
  const clean = relativePath.replace(/^\/+/, '');
  return `${CDN_BASE_URL}/${clean}`;
}

export async function loadCatalog(): Promise<CatalogData> {
  const res = await fetch(cdnUrl('catalog.json'), { cache: 'no-cache' });
  if (!res.ok) {
    throw new Error(`Failed to load catalog.json (${res.status})`);
  }
  return (await res.json()) as CatalogData;
}

export async function loadAttributions(): Promise<AttributionsData | null> {
  try {
    const res = await fetch(cdnUrl('attributions.json'), { cache: 'no-cache' });
    if (!res.ok) return null;
    return (await res.json()) as AttributionsData;
  } catch {
    return null;
  }
}

export const sharedGltfLoader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
sharedGltfLoader.setCrossOrigin('anonymous');

export const sharedTextureLoader = new THREE.TextureLoader();
sharedTextureLoader.setCrossOrigin('anonymous');

type SkyPixels = { width: number; height: number; bytes: Uint8Array<ArrayBuffer> };
type SkyPlate = 'preview' | 'panorama' | 'survey' | 'monochrome';

function decodeSkyPixels(blob: Blob, mono: boolean) {
  return new Promise<SkyPixels | null>(resolve => {
    const worker = new Worker(new URL('./skyPixels.worker.ts', import.meta.url), { type: 'module' });
    // Some implementations never settle decode() on resource exhaustion.
    // Fall back to the same blob rather than holding the queue indefinitely.
    const deadline = globalThis.setTimeout(() => finish(null), 3000);
    function finish(data: SkyPixels | null) {
      globalThis.clearTimeout(deadline);
      worker.terminate();
      resolve(data);
    }
    worker.onmessage = ({ data }) => finish(data);
    worker.onmessageerror = () => finish(null);
    worker.onerror = event => {
      event.preventDefault();
      finish(null);
    };
    try {
      worker.postMessage({ blob, mono });
    } catch {
      finish(null);
    }
  });
}

// Fetch in parallel. Limit native image decoders to one large plate at a
// time. Concurrent WebCodecs workers can stall one another at cold start
// and multiply temporary RGBA storage on a headset.
let decoderReady = Promise.resolve();
function queueSkyPixels(blob: Blob, mono: boolean) {
  const task = decoderReady.then(() => decodeSkyPixels(blob, mono)).catch(() => null);
  decoderReady = task.then(() => {});
  return task;
}

/**
 * The first panorama is part of the loading screen. For upgrades and
 * astronomical maps delivered while exploring, decode off-thread and
 * transfer the final texels. Keep them around for WebGL context restore.
 */
export async function loadSkyPlate(path: string, kind: SkyPlate): Promise<THREE.Texture> {
  const mono = kind === 'monochrome';
  const mipmaps = mono || kind === 'survey';
  if (typeof createImageBitmap !== 'function') return loadTexture(path, { srgb: false, mipmaps, flipY: true });
  const response = await fetch(cdnUrl(path));
  if (!response.ok) throw new Error(`Sky download failed (${response.status})`);
  const blob = await response.blob();
  if (kind !== 'preview' && typeof Worker === 'function' && typeof OffscreenCanvas === 'function') {
    const pixels = await queueSkyPixels(blob, mono);
    if (pixels) {
      const plate = new THREE.DataTexture(pixels.bytes, pixels.width, pixels.height,
        mono ? THREE.RedFormat : THREE.RGBAFormat);
      plate.magFilter = THREE.LinearFilter;
      plate.minFilter = mipmaps ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
      plate.generateMipmaps = mipmaps;
      plate.needsUpdate = true;
      return plate;
    }
  }
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(blob, {
      imageOrientation: 'flipY', colorSpaceConversion: 'none', premultiplyAlpha: 'none',
    });
  } catch {
    // Some WebKit versions can display a type that their bitmap decoder
    // does not support. Reuse the same download.
    const url = URL.createObjectURL(blob);
    try {
      const image = await sharedTextureLoader.loadAsync(url);
      image.generateMipmaps = mipmaps;
      if (!mipmaps) image.minFilter = THREE.LinearFilter;
      return image;
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  const texture = new THREE.Texture(bitmap);
  texture.flipY = false;
  texture.generateMipmaps = mipmaps;
  if (!mipmaps) texture.minFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  texture.addEventListener('dispose', () => bitmap.close());
  return texture;
}

export function loadTexture(
  relativePath: string,
  options: {
    srgb?: boolean;
    repeat?: boolean;
    mipmaps?: boolean;
    anisotropy?: number;
    flipY?: boolean;
  } = {},
): Promise<THREE.Texture> {
  return new Promise((resolve, reject) => {
    sharedTextureLoader.load(
      cdnUrl(relativePath),
      (tex) => {
        tex.colorSpace = options.srgb === false ? THREE.NoColorSpace : THREE.SRGBColorSpace;
        tex.wrapS = options.repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
        tex.wrapT = options.repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
        if (options.flipY !== undefined) tex.flipY = options.flipY;
        if (options.mipmaps === false) {
          tex.generateMipmaps = false;
          tex.minFilter = THREE.LinearFilter;
          tex.magFilter = THREE.LinearFilter;
        } else {
          tex.generateMipmaps = true;
          tex.minFilter = THREE.LinearMipmapLinearFilter;
          tex.magFilter = THREE.LinearFilter;
        }
        if (options.anisotropy) tex.anisotropy = options.anisotropy;
        tex.needsUpdate = true;
        resolve(tex);
      },
      undefined,
      (err) => reject(err instanceof Error ? err : new Error(`Texture load failed: ${relativePath}`)),
    );
  });
}

export function loadImageElement(relativePath: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Image load failed: ${relativePath}`));
    img.src = cdnUrl(relativePath);
  });
}

export function disposeObject3D(root: THREE.Object3D, retained?: ReadonlySet<THREE.Texture>): void {
  const geometries = new Set<THREE.BufferGeometry>();
  const materials = new Set<THREE.Material>();
  const textures = new Set<THREE.Texture>();

  root.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry) geometries.add(mesh.geometry);
    const mat = mesh.material;
    if (Array.isArray(mat)) {
      mat.forEach((m) => m && materials.add(m));
    } else if (mat) {
      materials.add(mat);
    }
  });

  for (const mat of materials) {
    for (const val of Object.values(mat)) {
      if (val instanceof THREE.Texture) {
        textures.add(val);
      }
    }
    if (mat instanceof THREE.ShaderMaterial) {
      for (const u of Object.values(mat.uniforms)) {
        if (u?.value instanceof THREE.Texture) {
          textures.add(u.value);
        }
      }
    }
    mat.dispose();
  }
  for (const tex of textures) {
    if (!retained?.has(tex)) tex.dispose();
  }
  for (const geo of geometries) {
    geo.dispose();
  }
}
