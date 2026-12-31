import * as THREE from 'three';

/** Check the renderable format, including a nonzero volume layer. Some WebGL
 * implementations advertise a float extension but reject layered attachments.
 * Probe once, before the first environment or XR session is created. */
function renderable(renderer: THREE.WebGLRenderer, volume: boolean): boolean {
  const prior = renderer.getRenderTarget();
  const face = renderer.getActiveCubeFace(), mip = renderer.getActiveMipmapLevel();
  const target = volume
    ? new THREE.WebGL3DRenderTarget(4, 4, 2, { depthBuffer: false })
    : new THREE.WebGLRenderTarget(4, 4, { depthBuffer: false });
  target.texture.type = THREE.HalfFloatType;
  target.texture.minFilter = target.texture.magFilter = THREE.LinearFilter;
  target.texture.generateMipmaps = false;
  try {
    renderer.setRenderTarget(target, volume ? 1 : 0);
    const gl = renderer.getContext();
    return gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
  } finally {
    renderer.setRenderTarget(prior, face, mip);
    target.dispose();
  }
}

/** Three's PMREMGenerator always allocates half-float CubeUV targets, even
 * for SDR inputs. Give just this generator an adapter to allocate both its
 * output and its blur scratch buffer in linear RGBA8 at first bind. The
 * original renderer and any other render targets keep their own formats. */
function byteFilter(renderer: THREE.WebGLRenderer) {
  const bind: THREE.WebGLRenderer['setRenderTarget'] = (target, face, mip) => {
    const texture = target?.texture;
    if (texture && !Array.isArray(texture) && texture.mapping === THREE.CubeUVReflectionMapping &&
        texture.type === THREE.HalfFloatType) {
      texture.type = THREE.UnsignedByteType;
    }
    renderer.setRenderTarget(target, face, mip);
  };
  return new Proxy(renderer, {
    get: (obj, key) => key === 'setRenderTarget' ? bind : Reflect.get(obj, key),
  });
}

export class EnvironmentMap extends THREE.PMREMGenerator {
  readonly halfFloat: boolean;
  readonly volume: boolean;

  constructor(renderer: THREE.WebGLRenderer) {
    const halfFloat = (renderer.extensions.has('EXT_color_buffer_float') ||
      renderer.extensions.has('EXT_color_buffer_half_float')) && renderable(renderer, false);
    super(halfFloat ? renderer : byteFilter(renderer));
    this.halfFloat = halfFloat;
    this.volume = halfFloat && renderable(renderer, true);
  }
}

/** An optional lighting image may fail to download or decode independently
 * of its panorama. Resample the already decoded preview into an independent
 * texture so the room doesn't go dark or inherit the previous sky. */
export function lightingFromPanorama(plate: THREE.Texture): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 256;
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error('Unable to prepare room lighting');
  ctx.drawImage(plate.image, 0, 0, canvas.width, canvas.height);
  const texture = new THREE.CanvasTexture(canvas);
  texture.flipY = plate.flipY;
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.generateMipmaps = false;
  texture.minFilter = THREE.LinearFilter;
  return texture;
}
