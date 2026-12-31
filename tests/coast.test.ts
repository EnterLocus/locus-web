import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { bankSections, buildBackshore, shoalField } from '../src/engine/Cay';
import { islandColumns } from '../src/engine/IslandLight';
import { gradeCoast } from '../src/engine/Coast';

function capture() {
  // A bank crossing longitude zero. Its left end has an implausibly
  // distant calibration, and a separate shoal has only small rocks.
  const xyz: number[]=[];
  function point(i: number, y: number, r: number) {
    const a=2*Math.PI*i/1024;
    xyz.push(Math.sin(a)*r, y, -Math.cos(a)*r);
  }
  for(let i=-70;i<70;i++) {
    point(i,0,i < -51 ? 77 : 30);
    point(i,3,45);
    point(i,7,53);
  }
  for(let i=140;i<178;i++) {
    point(i,0,32);
    point(i,.56,32);
  }
  const geo=new THREE.BufferGeometry();
  geo.setAttribute('position',new THREE.Float32BufferAttribute(xyz,3));
  return gradeCoast(geo,1.5)!;
}

describe('Elevated island profile',()=>{
  it('fairs the far spit across the yaw seam and retains the gap at the rocks',()=>{
    const {toe,heights}=capture();
    expect(toe[1024-62]).toBeLessThan(34);
    expect(toe[1023]).toBeCloseTo(toe[0],4);
    expect(heights[0]).toBeGreaterThan(4);
    const sections=bankSections({toe,heights});
    expect(sections[0].size).toBeGreaterThan(8);
    expect(sections[105].d).toBe(0);
    expect(sections[151].d).toBeGreaterThan(20);
    expect(sections[151].size).toBe(0);
    expect(sections[151].rock).toBe(true);
    expect(sections[0].rock).toBe(false);
    expect(sections[60].size).toBeLessThan(.3*sections[0].size);
  });

  it('keeps the waterline and the crown in the same atlas column across the wrap',()=>{
    const toe = new Float32Array(1024);
    const xyz:number[]=[], uv:number[]=[];
    for(const i of [-1,0,1,3]) {
      const a=i*2*Math.PI/toe.length;
      for(const y of [0,1,3.2,6]) {
        const r=27+.75*y;
        xyz.push(r*Math.sin(a), y, -r*Math.cos(a));
        uv.push(.4+.002*i+.004*y,.83-.053*y);
      }
      if (i!==3) toe[(i+toe.length)%toe.length]=27;
    }
    const g=new THREE.BufferGeometry();
    g.setAttribute('position',new THREE.Float32BufferAttribute(xyz,3));
    expect(islandColumns(g,toe)).toBeUndefined();
    g.setAttribute('uv',new THREE.Float32BufferAttribute(uv,2));
    const {columns,radius}=islandColumns(g,toe)!;
    expect(radius).toBe(27);
    expect(columns.wrapS).toBe(THREE.RepeatWrapping);
    const packed=columns.image.data as Uint16Array;
    const at=(i:number)=>THREE.DataUtils.fromHalfFloat(packed[i]);
    for(const [k,u] of [[0,.4],[1023,.398]]) {
      expect(at(4*k)).toBe(27);
      expect(at(4*k+1)).toBe(6);
      expect(at(4*k+2)).toBeCloseTo(u,3);
      expect(at(4*k+3)).toBeCloseTo(.83,3);
      expect(at(4*toe.length+4*k)).toBeCloseTo(.004,4);
      expect(at(4*toe.length+4*k+1)).toBeCloseTo(-.053,4);
    }
    // A missing neighbour tapers in height without pulling the
    // reflected waterline halfway towards the viewer.
    expect(at(8)).toBe(27);
    expect(at(9)).toBe(0);
    expect(at(10)).toBeCloseTo(.402,3);
    expect(at(3*4+1)).toBe(0);
    // Search across the gap for a hit from an off-axis seat. The first
    // cylinder alone may miss an island visible on the second one.
    const guide=(k:number)=>at(4*(toe.length+k)+2);
    const weight=(k:number)=>at(4*(toe.length+k)+3);
    expect(guide(2)).toBeCloseTo(30.6,1);
    expect(guide(1022)).toBe(guide(2));
    expect(guide(100)).toBe(0);
    expect(weight(1023)).toBe(weight(1));
    expect(weight(0)).toBeGreaterThan(weight(1));
    expect(weight(1)).toBeGreaterThan(weight(3));
    expect(weight(20)).toBe(0);
    columns.dispose();
    expect(islandColumns(g,new Float32Array(toe.length))).toBeUndefined();
  });

  it('reconstructs shallows in the coast frame, leaving the border at full depth',()=>{
    const {map,uv}=shoalField(bankSections(capture()),true);
    const {width}=map.image;
    const data=map.image.data as Uint8Array;
    expect(map.format).toBe(THREE.RGFormat);
    const depth=(x:number,z:number,channel=0)=>{
      const a=Math.floor(((x-uv.x)*uv.z+.5)*width);
      const b=Math.floor(((z-uv.y)*uv.w+.5)*width);
      return data[2*(b*width+a)+channel];
    };
    expect(depth(0,-33)).toBe(0);
    expect(depth(0,-24)).toBeGreaterThan(40);
    expect(depth(0,-24)).toBeLessThan(140);
    expect(depth(0,-33,1)).toBeGreaterThan(200);
    const shoal=151*2*Math.PI/1024;
    expect(depth(32*Math.sin(shoal),-32*Math.cos(shoal),1)).toBe(0);
    for(let i=0;i<width;i++) {
      expect(data[2*(i)]).toBe(255);
      expect(data[2*((width-1)*width+i)]).toBe(255);
      expect(data[2*(i*width)]).toBe(255);
      expect(data[2*(i*width+width-1)]).toBe(255);
    }
    map.dispose();
  });

  it('keeps both budgets watertight across the yaw seam without bridging separate contours',()=>{
    const material=new THREE.ShaderMaterial();
    const survey=capture();
    for(const small of [true,false]) {
      const bank=buildBackshore(survey,material,small)!;
      const g=bank.mesh.geometry;
      const p=g.getAttribute('position');
      const indices=g.getIndex()!;
      const a=new THREE.Vector3(), b=new THREE.Vector3();
      let crosses=false, longest=0;
      for(let j=0;j<indices.count;j++) {
        a.fromBufferAttribute(p,indices.getX(j));
        b.fromBufferAttribute(p,indices.getX(j%3===2 ? j-2 : j+1));
        if(a.x<0 && b.x===0) crosses=true;
        longest=Math.max(longest,a.distanceTo(b));
      }
      expect(crosses).toBe(true);
      expect(longest).toBeLessThan(6);
      g.dispose();
      bank.mesh.material.dispose();
      bank.crown.dispose();
      bank.shelf.map.dispose();
    }
    material.dispose();
  });
});
