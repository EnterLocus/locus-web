import * as THREE from 'three';
import { PANEL_HEIGHT, PANEL_WIDTH } from './SpatialTheme';

export interface XRQuadLayerInitLike {
  space: XRSpace;
  viewPixelWidth: number;
  viewPixelHeight: number;
  width: number;
  height: number;
  layout?: 'mono';
  isStatic?: boolean;
  colorFormat?: number;
  mipLevels?: number;
}

export interface XRQuadLayerLike {
  space: XRSpace;
  transform: XRRigidTransform;
  width: number;
  height: number;
  blendTextureSourceAlpha: boolean;
  needsRedraw: boolean;
  destroy?: () => void;
}

export interface XRWebGLBindingLike {
  createQuadLayer?: (init: XRQuadLayerInitLike) => XRQuadLayerLike;
  getSubImage?: (layer: never, frame: XRFrame) => { colorTexture?: WebGLTexture | null } | null;
}

export interface XRRendererForLayer {
  getContext: () => WebGLRenderingContext | WebGL2RenderingContext;
  xr: {
    getSession: () => XRSession | null;
    getReferenceSpace?: () => XRReferenceSpace | null;
    getBinding?: () => XRWebGLBinding | XRWebGLBindingLike | null;
    getFrame?: () => XRFrame | null;
  };
}

/**
 * Hardware-composited WebXR `XRQuadLayer` backing for `SpatialMenu`.
 *
 * On headsets supporting the WebXR Layers API (e.g. Meta Quest 3), this hands
 * the high-DPI 2160×1480 UI canvas directly to the XR compositor so text is
 * sampled in a single pass at native display crispness instead of being
 * rasterized into the scaled/foveated eye buffer and resampled by lens warp.
 *
 * On browsers without `XRQuadLayer` (Apple Vision Pro Safari, desktop mocks),
 * `attach()` returns `false` and `SpatialMenu` stays on its WebGL mesh cleanly.
 */
export class SpatialQuadLayer {
  private session: XRSession | null = null;
  private binding: XRWebGLBinding | XRWebGLBindingLike | null = null;
  private gl: WebGLRenderingContext | WebGL2RenderingContext | null = null;
  private baseLayers: XRLayer[] = [];
  private layer: XRQuadLayerLike | null = null;
  private mounted = false;
  private forceUpload = false;

  private readonly rigInv = new THREE.Matrix4();
  private readonly relMat = new THREE.Matrix4();
  private readonly pos = new THREE.Vector3();
  private readonly quat = new THREE.Quaternion();
  private readonly scale = new THREE.Vector3();

  get active(): boolean {
    return this.layer !== null;
  }

  attach(renderer: XRRendererForLayer, canvas: HTMLCanvasElement): boolean {
    this.detach();
    const session = renderer.xr.getSession();
    const binding = renderer.xr.getBinding?.() ?? null;
    const space = renderer.xr.getReferenceSpace?.() ?? null;
    const baseLayers = (session?.renderState as (XRRenderState & { layers?: readonly XRLayer[] }) | undefined)?.layers;
    if (
      !session ||
      !binding ||
      !space ||
      !baseLayers?.length ||
      typeof binding.createQuadLayer !== 'function' ||
      typeof binding.getSubImage !== 'function' ||
      typeof XRRigidTransform === 'undefined'
    ) {
      return false;
    }

    const gl = renderer.getContext();
    const gl2 = gl as WebGL2RenderingContext;
    const baseInit: XRQuadLayerInitLike = {
      space,
      viewPixelWidth: canvas.width,
      viewPixelHeight: canvas.height,
      // W3C WebXR Layers spec: `width` and `height` are half-extents in meters.
      width: PANEL_WIDTH * 0.5,
      height: PANEL_HEIGHT * 0.5,
      layout: 'mono',
      isStatic: false,
    };

    let quad: XRQuadLayerLike | null = null;
    const formats: number[] = ([gl2.SRGB8_ALPHA8, gl2.RGBA8, gl.RGBA] as Array<number | undefined>).filter(
      (f): f is number => typeof f === 'number' && f > 0,
    );
    for (const colorFormat of formats) {
      try {
        quad = binding.createQuadLayer({ ...baseInit, colorFormat });
        if (quad) break;
      } catch {
        // Try next supported texture format.
      }
    }
    if (!quad) {
      try {
        quad = binding.createQuadLayer(baseInit);
      } catch {
        return false;
      }
    }
    if (!quad) return false;

    quad.blendTextureSourceAlpha = true;
    this.session = session;
    this.binding = binding;
    this.gl = gl;
    this.baseLayers = Array.from(baseLayers);
    this.layer = quad;
    this.mounted = false;
    this.forceUpload = true;
    return true;
  }

  sync(
    panel: THREE.Object3D,
    xrRig: THREE.Group,
    frame: XRFrame | null | undefined,
    canvas: HTMLCanvasElement,
    canvasChanged: boolean,
  ): boolean {
    if (!this.layer || !this.session || !this.binding || !this.gl) return false;

    if (!panel.visible) {
      this.setMounted(false);
      return true;
    }

    if (!this.setMounted(true)) return false;

    // Convert world-space panel pose into XR referenceSpace (`xrRig` local space).
    xrRig.updateMatrixWorld(true);
    panel.updateMatrixWorld(true);
    this.rigInv.copy(xrRig.matrixWorld).invert();
    this.relMat.multiplyMatrices(this.rigInv, panel.matrixWorld);
    this.relMat.decompose(this.pos, this.quat, this.scale);
    if (
      Number.isFinite(this.pos.x + this.pos.y + this.pos.z) &&
      Number.isFinite(this.quat.x + this.quat.y + this.quat.z + this.quat.w)
    ) {
      try {
        this.layer.transform = new XRRigidTransform(
          { x: this.pos.x, y: this.pos.y, z: this.pos.z, w: 1 },
          { x: this.quat.x, y: this.quat.y, z: this.quat.z, w: this.quat.w },
        );
      } catch {
        // Ignore transient invalid quaternion before pose settles.
      }
    }

    if (!frame || (!canvasChanged && !this.forceUpload && !this.layer.needsRedraw)) {
      return true;
    }

    try {
      const subImage = (
        this.binding.getSubImage as (layer: XRQuadLayerLike, frame: XRFrame) => { colorTexture?: WebGLTexture | null } | null
      )(this.layer, frame);
      const texture = subImage?.colorTexture;
      if (!texture) return true;

      const gl = this.gl;
      const prevTex = gl.getParameter(gl.TEXTURE_BINDING_2D);
      const prevFlipY = gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL);
      const prevPremul = gl.getParameter(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL);
      const prevAlign = gl.getParameter(gl.UNPACK_ALIGNMENT);

      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, canvas);

      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, prevFlipY);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, prevPremul);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, prevAlign);
      gl.bindTexture(gl.TEXTURE_2D, prevTex);

      this.forceUpload = false;
      return true;
    } catch {
      // If the runtime rejects texture upload, gracefully fall back to the WebGL mesh.
      this.detach();
      return false;
    }
  }

  detach(): void {
    this.setMounted(false);
    try {
      this.layer?.destroy?.();
    } catch {
      // Ignore already-destroyed layer on session end.
    }
    this.layer = null;
    this.session = null;
    this.binding = null;
    this.gl = null;
    this.baseLayers = [];
    this.mounted = false;
    this.forceUpload = false;
  }

  private setMounted(wantMounted: boolean): boolean {
    if (!this.session || !this.layer) return false;
    if (this.mounted === wantMounted) return true;
    try {
      const nextLayers = wantMounted ? [...this.baseLayers, this.layer as unknown as XRLayer] : [...this.baseLayers];
      this.session.updateRenderState({ layers: nextLayers } as XRRenderStateInit);
      this.mounted = wantMounted;
      if (wantMounted) this.forceUpload = true;
      return true;
    } catch {
      return false;
    }
  }
}
