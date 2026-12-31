import { afterEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import {
  SpatialQuadLayer,
  type XRQuadLayerInitLike,
  type XRQuadLayerLike,
  type XRRendererForLayer,
} from '../src/xr/SpatialQuadLayer';
import { CANVAS_H, CANVAS_W, PANEL_HEIGHT, PANEL_WIDTH } from '../src/xr/SpatialTheme';

class MockRigidTransform {
  position: { x: number; y: number; z: number; w: number };
  orientation: { x: number; y: number; z: number; w: number };
  constructor(
    pos: { x?: number; y?: number; z?: number; w?: number } = {},
    ori: { x?: number; y?: number; z?: number; w?: number } = {},
  ) {
    this.position = { x: pos.x ?? 0, y: pos.y ?? 0, z: pos.z ?? 0, w: pos.w ?? 1 };
    this.orientation = { x: ori.x ?? 0, y: ori.y ?? 0, z: ori.z ?? 0, w: ori.w ?? 1 };
  }
}

function makeHarness() {
  vi.stubGlobal('XRRigidTransform', MockRigidTransform);
  const projLayer = { kind: 'proj' } as unknown as XRLayer;
  const renderState: { layers: XRLayer[] } = { layers: [projLayer] };
  const updateRenderState = vi.fn((init: { layers?: XRLayer[] }) => {
    if (init.layers) renderState.layers = init.layers;
  });
  const session = { renderState, updateRenderState } as unknown as XRSession;
  const space = {} as XRReferenceSpace;
  const colorTexture = { id: 'quad-tex' } as unknown as WebGLTexture;
  const prevTex = { id: 'prev-tex' } as unknown as WebGLTexture;

  let createdInit: XRQuadLayerInitLike | null = null;
  let createdLayer: XRQuadLayerLike | null = null;
  const destroy = vi.fn();

  const binding = {
    createQuadLayer: vi.fn((init: XRQuadLayerInitLike) => {
      createdInit = init;
      createdLayer = {
        space: init.space,
        transform: new MockRigidTransform() as unknown as XRRigidTransform,
        width: init.width,
        height: init.height,
        blendTextureSourceAlpha: false,
        needsRedraw: true,
        destroy,
      };
      return createdLayer;
    }),
    getSubImage: vi.fn(() => ({ colorTexture })),
  };

  const params = new Map<number, unknown>([
    [0x8069, prevTex], // TEXTURE_BINDING_2D
    [0x9240, false], // UNPACK_FLIP_Y_WEBGL
    [0x9241, false], // UNPACK_PREMULTIPLY_ALPHA_WEBGL
    [0x0cf5, 4], // UNPACK_ALIGNMENT
  ]);
  const pixelStoreCalls: Array<[number, unknown]> = [];
  const bindCalls: unknown[] = [];
  const texSubImage2D = vi.fn();

  const gl = {
    TEXTURE_2D: 0x0de1,
    RGBA: 0x1908,
    RGBA8: 0x8058,
    SRGB8_ALPHA8: 0x8c43,
    UNSIGNED_BYTE: 0x1401,
    TEXTURE_BINDING_2D: 0x8069,
    UNPACK_FLIP_Y_WEBGL: 0x9240,
    UNPACK_PREMULTIPLY_ALPHA_WEBGL: 0x9241,
    UNPACK_ALIGNMENT: 0x0cf5,
    getParameter: (p: number) => params.get(p),
    bindTexture: (_target: number, tex: unknown) => bindCalls.push(tex),
    pixelStorei: (p: number, v: unknown) => pixelStoreCalls.push([p, v]),
    texSubImage2D,
  } as unknown as WebGL2RenderingContext;

  const renderer: XRRendererForLayer = {
    getContext: () => gl,
    xr: {
      getSession: () => session,
      getReferenceSpace: () => space,
      getBinding: () => binding,
      getFrame: () => ({}) as XRFrame,
    },
  };
  const canvas = { width: CANVAS_W, height: CANVAS_H } as unknown as HTMLCanvasElement;
  return {
    renderer,
    canvas,
    projLayer,
    renderState,
    updateRenderState,
    binding,
    destroy,
    colorTexture,
    prevTex,
    pixelStoreCalls,
    bindCalls,
    texSubImage2D,
    getCreatedInit: () => createdInit,
    getCreatedLayer: () => createdLayer,
  };
}

describe('SpatialQuadLayer (WebXR native compositor UI layer)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('creates a half-extent sRGB quad layer with source alpha blending, mounts/unmounts cleanly, and converts world pose to rig space', () => {
    const h = makeHarness();
    const quad = new SpatialQuadLayer();
    expect(quad.attach(h.renderer, h.canvas)).toBe(true);
    expect(quad.active).toBe(true);

    // W3C WebXR Layers spec: width and height are half-extents in meters
    expect(h.getCreatedInit()).toMatchObject({
      viewPixelWidth: CANVAS_W,
      viewPixelHeight: CANVAS_H,
      width: PANEL_WIDTH * 0.5,
      height: PANEL_HEIGHT * 0.5,
      layout: 'mono',
      isStatic: false,
      colorFormat: 0x8c43, // SRGB8_ALPHA8
    });
    expect(h.getCreatedLayer()!.blendTextureSourceAlpha).toBe(true);
    // Not mounted until panel becomes visible
    expect(h.updateRenderState).not.toHaveBeenCalled();

    const rig = new THREE.Group();
    rig.position.set(10, 0, -4);
    rig.rotation.y = Math.PI / 2; // rotated +90° around Y
    const panel = new THREE.Object3D();
    // Place panel 1.5m along rig's local -Z (= world -X from rig at +90° yaw)
    panel.position.set(8.5, 1.5, -4);
    panel.rotation.y = Math.PI / 2;
    panel.visible = true;

    const frame = {} as XRFrame;
    expect(quad.sync(panel, rig, frame, h.canvas, true)).toBe(true);
    expect(h.renderState.layers).toEqual([h.projLayer, h.getCreatedLayer()]);

    // Verify world-to-rig transform: panel should be at (0, 1.5, -1.5) in referenceSpace!
    const tf = h.getCreatedLayer()!.transform as unknown as MockRigidTransform;
    expect(tf.position.x).toBeCloseTo(0, 4);
    expect(tf.position.y).toBeCloseTo(1.5, 4);
    expect(tf.position.z).toBeCloseTo(-1.5, 4);

    // Verify Y-flip + premultiplied alpha upload + clean WebGL state restoration
    expect(h.texSubImage2D).toHaveBeenCalledTimes(1);
    expect(h.bindCalls).toEqual([h.colorTexture, h.prevTex]);
    expect(h.pixelStoreCalls).toContainEqual([0x9240, true]); // flipY = true
    expect(h.pixelStoreCalls).toContainEqual([0x9241, true]); // premul = true
    expect(h.pixelStoreCalls.slice(-3)).toEqual([
      [0x9240, false],
      [0x9241, false],
      [0x0cf5, 4],
    ]);

    // Subsequent idle frame with needsRedraw=false skips redundant GPU upload
    h.getCreatedLayer()!.needsRedraw = false;
    expect(quad.sync(panel, rig, frame, h.canvas, false)).toBe(true);
    expect(h.texSubImage2D).toHaveBeenCalledTimes(1);

    // Hiding panel unmounts quad layer cleanly while keeping base projection layer
    panel.visible = false;
    expect(quad.sync(panel, rig, frame, h.canvas, false)).toBe(true);
    expect(h.renderState.layers).toEqual([h.projLayer]);

    quad.detach();
    expect(h.destroy).toHaveBeenCalledTimes(1);
    expect(quad.active).toBe(false);
  });

  it('falls back cleanly when XRWebGLBinding lacks createQuadLayer or throws', () => {
    const h = makeHarness();
    h.binding.createQuadLayer = vi.fn(() => {
      throw new Error('layers unsupported');
    });
    const quad = new SpatialQuadLayer();
    expect(quad.attach(h.renderer, h.canvas)).toBe(false);
    expect(quad.active).toBe(false);
  });
});
