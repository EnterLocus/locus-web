import { expect, it } from 'vitest';
import * as THREE from 'three';
import { poolMirrors } from '../src/engine/PoolMirror';
import type { StagedRoom } from '../src/engine/RoomRenderer';

it('updates only visible pool images, including both eyes, without losing a pending sun pass',()=>{
  const sceneRoot=new THREE.Group();
  const bowl=new THREE.Mesh(new THREE.BoxGeometry(1,1,1),new THREE.MeshStandardMaterial());
  sceneRoot.add(bowl);
  const material=new THREE.ShaderMaterial({
    defines:{POOL_RIPPLES:1},uniforms:{uSkyTint:{value:new THREE.Vector3(1,1,1)}},
  });
  const mesh=new THREE.Mesh(new THREE.PlaneGeometry(2,2).rotateX(-Math.PI/2),material);
  const room={
    sceneRoot, waterInstances:[{mesh,material}],luminaires:[],
    bakedMapUniform:{value:null}, bakedScaleUniform:{value:0},
  } as unknown as StagedRoom;
  const study=poolMirrors(room,false)!;
  function eye(dx:number) {
    const camera=new THREE.PerspectiveCamera(65,1,.01,100);
    camera.position.set(dx,1.2,3);
    camera.lookAt(0,0,0);
    camera.updateMatrixWorld(true);
    return camera;
  }
  const cameras=[eye(-.032),eye(.032)];
  const poses: number[]=[];
  const target=new THREE.WebGLRenderTarget(1,1);
  let active=target;
  const original=new THREE.Color(.25,.7,.03);
  const bg=original.clone();
  let fail=false;
  const boundary={
    xr:{enabled:true,isPresenting:true,getCamera:()=>({cameras})},
    shadowMap:{needsUpdate:true},autoClear:true,
    getActiveCubeFace:()=>0,getActiveMipmapLevel:()=>0,
    getRenderTarget:()=>active, setRenderTarget:(rt:typeof target)=>{active=rt;},
    getClearAlpha:()=>1, getClearColor:(c:THREE.Color)=>c.copy(bg),
    setClearColor:(c:THREE.Color)=>bg.set(c),clear:()=>{},
    render:(scene:THREE.Scene)=>{
      if(fail) throw Error('interrupted');
      expect(active).not.toBe(target);
      expect(boundary.shadowMap.needsUpdate).toBe(false);
      expect(boundary.xr.enabled).toBe(false);
      const item=scene.children[0] as THREE.Mesh<THREE.BufferGeometry,THREE.ShaderMaterial>;
      poses.push(item.material.uniforms.eye.value.x);
    },
  };
  const update=()=>study.update(boundary as unknown as THREE.WebGLRenderer,cameras[0]);
  update();
  expect(poses).toEqual([-.032,.032]);
  expect(material.uniforms.uPoolEye.value.w).toBe(1);
  for(const c of cameras){c.rotateY(.03);c.updateMatrixWorld(true);}
  update();
  expect(poses).toHaveLength(2);
  cameras[0]=eye(-.12);
  update();
  expect(poses.slice(2)).toEqual([-.12,.032]);
  study.invalidate();
  fail=true;
  expect(update).toThrow('interrupted');
  expect(active).toBe(target);
  expect(bg.equals(original)).toBe(true);
  expect(boundary.autoClear && boundary.shadowMap.needsUpdate && boundary.xr.enabled).toBe(true);
  fail=false;
  boundary.xr.isPresenting=false;
  update();
  expect(material.uniforms.uPoolEye.value.w).toBe(0);
  expect(poses).toHaveLength(5);
  study.invalidate();
  cameras[0].rotateY(Math.PI);
  cameras[0].updateMatrixWorld(true);
  update();
  expect(poses).toHaveLength(5);
  study.dispose();
  mesh.geometry.dispose();
  material.dispose();
  bowl.geometry.dispose();
  bowl.material.dispose();
  target.dispose();
});
