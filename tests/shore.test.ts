import { describe, expect, it, vi } from 'vitest';
import { Vector3, type InstancedBufferGeometry, type Mesh, type ShaderMaterial } from 'three';
import { createShore } from '../src/engine/ShoreRenderer';
import type { ShoreSpec } from '../src/types/catalog';

const spec: ShoreSpec = {
  version: 1,
  swell: { height: 1, period: 1, windChop: 1, curl: 1 },
  light: { azimuthDegrees: 0, elevationDegrees: 30, color: [1, 1, 1], night: 0 },
  water: { deep: [0, 0, 0], shallowScatter: [0, 0, 0], crestScatter: [0, 0, 0], absorption: [1, 1, 1], clarity: 1 },
  sky: { zenith: [0, 0, 0], horizon: [1, 1, 1] },
  sand: { dry: [1, 1, 1], wet: [0.5, 0.5, 0.5] },
  foam: 1, sparkle: 1, exposure: 1,
};

describe('Shore surface', () => {
  it('centres the breaker strip near the water line and releases its own resources', async () => {
    const surf = await createShore(spec, 0, null);
    expect(surf.mesh.position.toArray()).toEqual([0, -0.62, 0]);
    expect(surf.mesh.children).toHaveLength(0);
    expect(surf.material.defines.SURVEYED_SHORE).toBeUndefined();
    const geometry = surf.mesh.geometry;
    geometry.computeBoundingBox();
    expect(geometry.boundingBox?.min.toArray()).toEqual([-550, 0, -650]);
    expect(geometry.boundingBox?.max.toArray()).toEqual([550, 0, 6]);
    const disposed = vi.fn();
    for (const part of [geometry, surf.material, surf.material.uniforms.uBed.value]) {
      part.addEventListener('dispose', disposed);
    }
    surf.dispose();
    expect(disposed).toHaveBeenCalledTimes(3);
  });

  it('rotates the sea and its fixed light with the authored frame', async () => {
    const frame = { translationMeters: [1, -8, -10] as [number, number, number], yawDegrees: 90 };
    const surf = await createShore({ ...spec, frame }, 0, null);
    const seaward = new Vector3(0, 0, -1).applyQuaternion(surf.mesh.quaternion);
    expect(seaward.x).toBeCloseTo(1);
    expect(surf.material.uniforms.uSunDir.value.x).toBeCloseTo(Math.cos(Math.PI / 6));
    expect(surf.mesh.position.toArray()).toEqual(frame.translationMeters);
    surf.dispose();
  });

  it('rejects truncated height data instead of sampling a flat beach', async () => {
    const bed: ShoreSpec['bed'] = {
      url: 'assets/bed.bin', width: 2, height: 1, centerMeters: [0, 0],
      sizeMeters: [2, 1], heightRangeMeters: [-4, 4],
    };
    vi.stubGlobal('fetch', async () => new Response(new Uint8Array(2)));
    try {
      await expect(createShore({ ...spec, bed }, 0, null)).rejects.toThrow('Invalid shore bed size');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('places one deterministic burst field on surveyed breakers and reuses the water clock', async () => {
    const bed: ShoreSpec['bed'] = {
      url:'assets/bed.bin', width:4, height:1, centerMeters:[0,0],
      sizeMeters:[4,1], heightRangeMeters:[-3,3],
    };
    const levels = new Uint8Array([0,0, 85,85, 170,170, 255,255]); // -3, -1, +1, +3 m
    vi.stubGlobal('fetch',async () => new Response(levels.slice()));
    try {
      const sea=await createShore({...spec,bed},0,null);
      expect(sea.material.defines.SURVEYED_SHORE).toBe(1);
      expect(sea.mesh.children).toHaveLength(1);
      const spray = sea.mesh.children[0] as Mesh<InstancedBufferGeometry,ShaderMaterial>;
      expect(spray.material.uniforms.uTime).toBe(sea.material.uniforms.uTime);
      expect(spray.material.uniforms.uSwellScale).toBe(sea.material.uniforms.uSwellScale);
      const sites = spray.geometry.getAttribute('site');
      for(let i=0; i<sites.count; i++) {
        expect(sites.getX(i)).toBeGreaterThanOrEqual(-1);
        expect(sites.getX(i)).toBeLessThanOrEqual(0);
        expect(sites.getZ(i)).toBeCloseTo(-1);
      }
      const disposed=vi.fn();
      spray.material.addEventListener('dispose', disposed);
      spray.geometry.addEventListener('dispose', disposed);
      sea.dispose();
      expect(disposed).toHaveBeenCalledTimes(2);
      levels.fill(0);
      const deep=await createShore({...spec,bed},0,null);
      expect(deep.mesh.children).toHaveLength(0);
      deep.dispose();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
