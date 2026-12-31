import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { EnvironmentMap } from '../src/engine/EnvironmentMap';

describe('room environment lighting', () => {
  it.each([
    { extensions: false, complete2D: false, complete3D: false, probes: 0 },
    { extensions: true, complete2D: false, complete3D: false, probes: 1 },
    { extensions: true, complete2D: true, complete3D: false, probes: 2 },
    { extensions: true, complete2D: true, complete3D: true, probes: 2 },
  ])('filters both PMREM buffers with usable targets for %j', ({ extensions, complete2D, complete3D, probes }) => {
    const previous = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType });
    const disposed = new Set<THREE.WebGLRenderTarget>();
    const filtered = new Set<THREE.WebGLRenderTarget>();
    let target = previous, face = 3, level = 1;
    const gl = {
      FRAMEBUFFER_COMPLETE: 0x8cd5, FRAMEBUFFER: 0x8d40,
      checkFramebufferStatus() {
        expect(target.texture.type).toBe(THREE.HalfFloatType);
        const layered = target instanceof THREE.WebGL3DRenderTarget;
        expect(face).toBe(layered ? 1 : 0);
        const probe = target;
        probe.addEventListener('dispose', () => disposed.add(probe));
        return (layered ? complete3D : complete2D) ? gl.FRAMEBUFFER_COMPLETE : 0;
      },
    };
    const gpu = {
      autoClear: true, xr: { enabled: true }, extensions: { has: () => extensions },
      getRenderTarget: () => target, getActiveCubeFace: () => face, getActiveMipmapLevel: () => level,
      getContext: () => gl,
      setRenderTarget(next: THREE.WebGLRenderTarget, f = 0, m = 0) {
        target = next; face = f; level = m;
      },
      compile() {},
      render() {
        expect(gpu.xr.enabled).toBe(false);
        expect(target.texture.type).toBe(complete2D ? THREE.HalfFloatType : THREE.UnsignedByteType);
        filtered.add(target);
      },
    };
    const originalBind = gpu.setRenderTarget;
    const map = new EnvironmentMap(gpu as unknown as THREE.WebGLRenderer);
    expect(disposed.size).toBe(probes);
    expect(map.halfFloat).toBe(complete2D);
    expect(map.volume).toBe(complete3D);
    const light = new THREE.DataTexture(new Uint8Array(128 * 64 * 4), 128, 64);
    light.mapping = THREE.EquirectangularReflectionMapping;
    const output = map.fromEquirectangular(light);
    expect(filtered.size).toBe(2);
    expect(filtered.has(output)).toBe(true);
    expect(gpu.setRenderTarget).toBe(originalBind);
    expect(target).toBe(previous);
    expect([face, level]).toEqual([3, 1]);
    expect(previous.texture.type).toBe(THREE.HalfFloatType);
    expect(gpu.autoClear && gpu.xr.enabled).toBe(true);
    output.dispose(); map.dispose(); light.dispose(); previous.dispose();
  });
});
