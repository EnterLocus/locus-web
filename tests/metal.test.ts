import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import type { RoomManifest } from '../src/types/catalog';
import { captureInterior } from '../src/engine/MetalProbe';

describe('local metal reflections', () => {
  it('captures the walls once and recaptures lamps only when emitting groups change, including XR draw failure', () => {
    const root = new THREE.Group();
    const gold = new THREE.MeshStandardMaterial({metalness: .9, roughness: .2});
    const geometry = new THREE.BoxGeometry();
    const lights = ['overhead', 'counter'].map(id => {
      const material = new THREE.MeshStandardMaterial();
      root.add(new THREE.Mesh(geometry, material));
      return {
        group:{ id, displayName:id, entities:[] }, proxies:[],
        emissives:[{ material, baseEmissive:new THREE.Color(1, .6, .3),
          baseIntensity:1, hasEmissiveMap:false, targetIntensity:1 }],
      };
    });
    const room = {
      seats:[{id:'chair', title:'Chair', anchorXZ:[.3, .5], eyeHeight:1.2, sourceFloorOffset:0, yawRadians:0}],
      bounds:{ min:[-2,0,-3], max:[3,3,3] },
    } as RoomManifest;
    const target = new THREE.WebGLRenderTarget(2,2);
    let active = target, draws = 0, interrupt = false;
    let face = 2, level = 1, alpha = .6;
    const bg = new THREE.Color(0x112233);
    const gpu = {
      coordinateSystem:THREE.WebGLCoordinateSystem,
      getRenderTarget:() => active, getActiveCubeFace:() => face, getActiveMipmapLevel:() => level,
      setRenderTarget:(next:THREE.WebGLRenderTarget, f:number, m:number) => { active=next;face=f;level=m; },
      getClearColor:(dest:THREE.Color) => dest.copy(bg),
      setClearColor:(v:THREE.ColorRepresentation, a:number) => { bg.set(v); alpha=a; },
      getClearAlpha:() => alpha, autoClear:false, xr:{enabled:true},
      render(scene:THREE.Scene) {
        expect(active).not.toBe(target);
        expect(this.xr.enabled).toBe(false);
        expect(this.autoClear).toBe(true);
        expect(scene.children).toHaveLength(2);
        expect(alpha).toBe(0);
        if (interrupt) throw new Error('interrupted');
        draws++;
      }
    };
    const capture = () => captureInterior(root, room, gpu as unknown as THREE.WebGLRenderer, lights);
    expect(capture()).toBeUndefined();
    const trim = new THREE.Mesh(geometry, gold);
    root.add(trim);
    const probe = capture()!;
    expect(draws).toBe(6);
    const all = new Set<string>();
    const solo = new Set(['overhead']);
    probe.setLights(false,all,1);
    expect(draws).toBe(6);
    probe.setLights(true,all,1);
    probe.setLights(true,all,2);
    probe.setLights(false,all,1);
    probe.setLights(true,all,1);
    expect(draws).toBe(12);
    interrupt = true;
    expect(() => probe.setLights(true,solo,1)).toThrow('interrupted');
    expect(gpu.xr.enabled).toBe(true);
    expect(active).toBe(target);
    expect([face,level,alpha,bg.getHex(),gpu.autoClear]).toEqual([2,1,.6,0x112233,false]);
    interrupt = false;
    probe.setLights(true,solo,1);
    expect(draws).toBe(18);
    probe.dispose();
    root.remove(trim);
    gold.dispose();
    const pane=new THREE.MeshPhysicalMaterial({transparent:true,opacity:0});
    pane.userData.locusArchitecturalGlass=true;
    root.add(new THREE.Mesh(geometry,pane));
    expect(capture()).toBeUndefined(); // Invisible rain film needs no capture.
    pane.opacity=.048;
    const reflected=capture()!;
    expect(draws).toBe(24);
    expect(reflected.uniforms.uLampPower.value).toBe(0);
    reflected.setLights(true,solo,1);
    expect(reflected.uniforms.uLampPower.value).toBeCloseTo(.5);
    expect(draws).toBe(30);
    reflected.dispose();
    root.traverse(o => { if (o instanceof THREE.Mesh) o.material.dispose(); });
    geometry.dispose();
    target.dispose();
  });
});
