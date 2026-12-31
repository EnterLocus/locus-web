import { RouteLight } from '../src/engine/RouteLight';
import { describe,expect,it } from 'vitest';
import * as THREE from 'three';
import { reflectedGeometry,RouteReflection } from '../src/engine/RouteReflection';

function blocks() {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position',new THREE.Float32BufferAttribute([
    0,0,0, 1,0,0, 0,1,0, .005,0,0, 0,.005,0,
  ],3));
  const indices = new Uint16Array(16_000*3);
  for (let i=0;i<indices.length;i+=6) indices.set([0,1,2,0,3,4],i);
  geometry.setIndex(new THREE.BufferAttribute(indices,1));
  return geometry;
}

describe('Ocean Line reflection',()=>{
  it('filters only trim in the independent index, measuring area after scaling',()=>{
    const full=blocks();
    const before=full.index!.array.slice();
    const proxy=reflectedGeometry(full,new THREE.Vector3(1,1,1),true);
    expect(proxy).not.toBe(full);
    expect(proxy.index?.count).toBe(8000*3);
    expect(proxy.getAttribute('position')).toBe(full.getAttribute('position'));
    expect(proxy.hasAttribute('uv')).toBe(false);
    expect(proxy.index!.array.slice(0,6)).toEqual(new Uint16Array([0,1,2,0,1,2]));
    expect(full.index!.array).toEqual(before);
    // All-small contiguous tessellations and large elements stay intact.
    expect(reflectedGeometry(full,new THREE.Vector3(.01,.01,.01),true)).toBe(full);
    expect(reflectedGeometry(full,new THREE.Vector3(10,500,1),true)).toBe(full);
  });

  it('projects a reflected eye, invalidates a moved root, and restores XR state on an interrupted pass',()=>{
    const root = new THREE.Matrix4();
    const sea = new THREE.Vector3(0,1,0);
    const air = new RouteLight();
    const mirror = new RouteReflection(sea,root,true,air);
    const eye = new THREE.Vector3(0,3,0);
    const camera = new THREE.PerspectiveCamera();
    const target = new THREE.WebGLRenderTarget(1,1);
    let calls = 0;
    let active = target, clear = new THREE.Color(0xabcdef), alpha = .8;
    let interrupted = false;
    const boundary = {
      getRenderTarget:()=>active,
      setRenderTarget:(next:THREE.WebGLRenderTarget)=>{ active=next; },
      getClearColor:(color:THREE.Color)=>color.copy(clear),
      setClearColor:(color:THREE.ColorRepresentation,a:number)=>{ clear.set(color); alpha=a; },
      getClearAlpha:()=>alpha,
      autoClear:true, shadowMap:{autoUpdate:true}, xr:{enabled:true},
      render(_scene:THREE.Scene,cam:THREE.Camera) {
        expect(active).toBe(mirror.strip);
        expect(this.xr.enabled).toBe(false);
        expect(cam.position.y).toBe(-1);
        calls++;
        if (interrupted) throw new Error('interrupted');
      },
    };
    const render=()=>mirror.update(boundary as unknown as THREE.WebGLRenderer,eye,camera,root,eye);
    render();render();
    expect(calls).toBe(1);
    expect(mirror.enabled.value).toBe(1);
    root.makeRotationY(.07);
    interrupted=true;
    expect(render).toThrow('interrupted');
    expect(active).toBe(target);
    expect(boundary.xr.enabled).toBe(true);
    expect(boundary.shadowMap.autoUpdate).toBe(true);
    expect(clear.getHex()).toBe(0xabcdef);
    expect(alpha).toBe(.8);
    interrupted=false;
    render();
    expect(calls).toBe(3);
    air.grade.value.set(.024,.04,.083);
    render();render();
    expect(calls).toBe(4);
    eye.y=.5;render();
    expect(mirror.enabled.value).toBe(0);
    expect(calls).toBe(4);
    mirror.dispose();
    target.dispose();
  });
});
