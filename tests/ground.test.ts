import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { coastParallax, gradeCoast } from '../src/engine/Coast';
import { GroundFit } from '../src/engine/GroundFit';
import type { RoomManifest } from '../src/types/catalog';

const cabin = {
  bounds: {min:[-3,-1,-3],max:[3,4,3]},
  viewGroundFootprint: {
    polygons:[
      [[-2,-2],[2,-2],[2,0],[0,0],[0,2],[-2,2]],
      [[-1,-1],[-1,-.75],[1,-.75],[1,-1]],
    ],
    bottomHeightsMeters:[-.1,-.7],
  },
} as RoomManifest;

describe('Room contact with terrain and water',()=>{
  it('keeps a sheltered inlet open and samples the lowest of intersecting footprints',()=>{
    const ground = new GroundFit(cabin,0);
    const {texture,box} = ground.water!;
    const {data,width,height} = texture.image;
    const bottom = (x:number,z:number) => (data as Float32Array)[Math.floor((z+2)/4*height)*width+Math.floor((x+2)/4*width)];
    expect(box.toArray()).toEqual([-2,-2,2,2]);
    expect(bottom(1,1)).toBeGreaterThan(100);
    expect(bottom(1,-1.4)).toBeCloseTo(-.1);
    expect(bottom(.25,-.82)).toBeCloseTo(-.7);
    expect(ground.lower(1,1,1)).toBe(1);
    expect(ground.lower(1,0,-1.4)).toBeLessThan(-.1);
    expect(ground.lower(1,-.9,-1.4)).toBe(-.9);
    expect(ground.water!.texture).toBe(texture);
    const released=vi.fn();
    texture.addEventListener('dispose',released);
    ground.dispose();
    expect(released).toHaveBeenCalledTimes(1);
  });

  it('clears the lowest walkable tread without cutting a trench to the base of tall walls',()=>{
    const fit=new GroundFit(cabin,0);
    const deck=fit.lower(.25,-.09,-.82);
    expect(deck).toBeLessThan(-.3);
    expect(deck).toBeGreaterThan(-.45);
    expect(fit.lower(.25,-.09,-1.97)).toBeCloseTo(-.135);
    expect(fit.lower(.25,-.5,-.82)).toBe(-.5);
  });

  it('handles rotated and scaled local terrain, instancing by reference, and View only',()=>{
    const fit = new GroundFit(cabin,0);
    const g = new THREE.PlaneGeometry(.3,.3);
    const mesh = new THREE.Mesh(g);
    mesh.rotation.set(-Math.PI/2,0,.34);
    mesh.scale.setScalar(2);
    mesh.position.set(-1,0,-1);
    mesh.updateMatrixWorld();
    fit.fit(mesh);
    const prop = new THREE.Object3D();
    fit.conceal(prop);
    const height = ()=>new THREE.Vector3().fromBufferAttribute(mesh.geometry.getAttribute('position'),0)
      .applyMatrix4(mesh.matrixWorld).y;
    expect(g.getAttribute('position').getZ(0)).toBe(0);
    expect(height()).toBeLessThan(-.1);
    expect(prop.visible).toBe(false);
    fit.setVista(true);
    expect(height()).toBeCloseTo(0);
    expect(prop.visible).toBe(true);
    fit.setVista(false);
    expect(height()).toBeLessThan(-.1);
    expect(prop.visible).toBe(false);
  });

  it('observes opt-out for elevated rooms and falls back to bounds only for older rooms',()=>{
    const lifted = new GroundFit({...cabin,viewGroundKeepOut:false},0);
    expect(lifted.water).toBeNull();
    expect(lifted.lower(0,1,0)).toBe(1);
    const legacy = new GroundFit({...cabin,viewGroundFootprint:null},0);
    expect(legacy.water!.box.toArray()).toEqual([-3,-3,3,3]);
    expect(legacy.lower(0,1,0)).toBeLessThan(0);
    legacy.dispose();
  });
});

describe('Shore contact from elevated viewpoints',()=>{
  it('smooths a ragged toe across the yaw seam without moving raised detail or isolated rocks',()=>{
    const xyz = [];
    for(let i=-5;i<=5;i++) {
      const angle = i*Math.PI/512;
      const r=i===0 ? 31.5 : 30;
      xyz.push(Math.sin(angle)*r,0,Math.cos(angle)*r);
    }
    xyz.push(0,1.4,28, 0,0,16, 0,0,-8);
    const g=new THREE.BufferGeometry();
    const p=new THREE.Float32BufferAttribute(xyz,3);
    g.setAttribute('position',p);
    gradeCoast(g);
    expect(p.getZ(5)).toBeGreaterThan(30);
    expect(p.getZ(5)).toBeLessThan(30.4);
    expect(p.getZ(11)).toBe(28);
    expect(p.getZ(12)).toBe(16);
    expect(p.getZ(13)).toBe(-8);
  });

  it('keeps the crown upright on the original rays from the survey eye',()=>{
    const g = new THREE.BufferGeometry();
    const p = new THREE.Float32BufferAttribute([0,0,30, 0,2,40, 0,8,55],3);
    g.setAttribute('position', p);
    gradeCoast(g,1.5);
    expect(p.getZ(1)).toBeCloseTo(p.getZ(2),4);
    expect((p.getY(1)-1.5)/p.getZ(1)).toBeCloseTo(.5/40,5);
    expect((p.getY(2)-1.5)/p.getZ(2)).toBeCloseTo(6.5/55,5);
    expect(p.getY(0)).toBeCloseTo(0);
  });

  it('keeps near head motion, easing distant parallax in the local frame without moving the sea',()=>{
    const g = new THREE.BufferGeometry();
    g.setAttribute('position',new THREE.Float32BufferAttribute([0,0,30],3));
    const land=new THREE.Mesh(g);
    land.position.set(0,-.35,0);
    const track=coastParallax(land,Math.PI/2);
    track(new THREE.Vector3(2,10,0));
    expect(land.position.toArray()).toEqual([0,-.35,0]);
    track(new THREE.Vector3(25,10,0));
    expect(land.position.x).toBeCloseTo(0);
    expect(land.position.y).toBe(-.35);
    expect(land.position.z).toBeGreaterThan(12);
    expect(land.position.z).toBeLessThan(13);
    track(new THREE.Vector3());
    expect(land.position.toArray()).toEqual([0,-.35,0]);
  });
});
