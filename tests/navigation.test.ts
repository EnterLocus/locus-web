import { landing } from "../src/xr/LandingTarget";
import { describe, expect, it } from 'vitest';
import { AdditiveBlending, BoxGeometry, Group, Mesh, MeshBasicMaterial, PlaneGeometry, Vector2, Vector3 } from 'three';
import { boundFlight, parsePosition, stick, travel } from '../src/core/navigation';
import { RoomField } from '../src/engine/RoomField';
import type { Bounds3 } from '../src/types/catalog';

const bounds: Bounds3 = { min: [-3,0,-3], max:[3,4,3] };
function floor(width=6, length=6, y=0): Mesh {
  const plate=new Mesh(new PlaneGeometry(width,length));
  plate.rotation.x=-Math.PI/2;
  plate.position.y=y;
  return plate;
}

describe('vertical clearance in the room survey', () => {
  it('distinguishes a thin projecting edge from a clear column or ceiling above it', () => {
    const room = new Group();
    const edge = floor(.42,.54,.74);
    edge.position.x=.33;
    room.add(floor(), edge, floor(6,6,2.6));
    const field = new RoomField(bounds,room);
    expect(field.clearAbove(0,0,.4,1,.19)).toBe(false);
    expect(field.clearAbove(0,0,.4,1,.04)).toBe(true);
    expect(field.clearAbove(.33,0,.94,1.6,.22)).toBe(true);
    expect(field.clearAbove(.33,0,1.5,2.9,.22)).toBe(false);
    expect(field.clearAbove(3,0,.4,1,.19)).toBe(false);
  });
});

describe('Input in Room space', () => {
  it('uses a radial dead zone and constant peak speed for mixed input', () => {
    const axis = new Vector2();
    expect(stick(axis,.1,-.1).length()).toBe(0);
    expect(stick(axis,NaN,1).length()).toBe(0);
    expect(stick(axis,.5,0,.25).x).toBeCloseTo(1/3);
    expect(stick(axis,1,1).length()).toBeCloseTo(1);
    const d = new Vector3();
    expect(travel(d,1,1,1,Math.PI/3,2).length()).toBeCloseTo(2);
    expect(travel(d,0,1,0,-Math.PI/2,1).x).toBeCloseTo(1);
    expect(travel(d,1,0,0,Math.PI/2,1).z).toBeCloseTo(-1);
    expect(travel(d,0,.2,0,0,.1).z).toBeCloseTo(-.02);
  });
  it('limits shared feet in exactly the same volume as a flight', () => {
    const f = new Vector3(500,100,-200);
    boundFlight(f,bounds);
    expect(parsePosition('500,100,-200',bounds)).toEqual(f.toArray());
    expect(f.toArray()).toEqual([19,16,-19]);
    for(const malformed of [null,'4,3','abc,0,1','1, ,2','0,4,Infinity','1,2,3,0']) {
      expect(parsePosition(malformed,bounds)).toBeNull();
    }
  });
});

describe('Walkable surfaces and precipitation mask', () => {
  it('keeps additive shafts out of collision, rain and the occlusion field',()=>{
    const root=new Group(), shaft=new Mesh(new BoxGeometry(3,2,2),new MeshBasicMaterial({blending:AdditiveBlending}));
    root.add(floor());
    const bare=new RoomField(bounds,root);
    shaft.position.y=1.4;
    root.add(shaft);
    const lit=new RoomField(bounds,root);
    expect(lit.roof).toEqual(bare.roof);
    const bareData=bare.occluders().data;
    expect(lit.occluders().data.every((v,i)=>v===bareData[i])).toBe(true);
    const feet=new Vector3(0,0,1.5);
    lit.followStairs(feet,0,-1.5);
    expect(feet.z).toBeCloseTo(0);
  });
  it('keeps the same occupied cell centres through four shadow levels', () => {
    const root=new Group();
    root.add(floor());
    const {width,height,depth,data}=new RoomField(bounds,root).occluders();
    expect([width,height,depth].map(n=>n%16)).toEqual([0,0,0]);
    expect(data.length).toBe(width*height*depth);
    // Padding belongs at the far edge. The origin remains two empty cells
    // beyond the lower corner of the surveyed floor on each axis.
    const corner=2+width*(2+height*2);
    expect(data[corner]).toBe(255);
    expect([1,width,width*height].map(step=>data[corner-step])).toEqual([0,0,0]);
  });
  it('crosses glass without climbing it or changing the intended line', () => {
    const root=new Group();
    const wall = new Mesh(new PlaneGeometry(6,3));
    wall.position.set(0,1.5,0);
    root.add(floor(),wall);
    const field=new RoomField(bounds,root);
    const feet=new Vector3(0,0,1);
    field.followStairs(feet,.75,-2);
    expect(feet.x).toBeCloseTo(.75);
    expect(feet.z).toBeCloseTo(-1);
    expect(feet.y).toBe(0);
    expect(field.landingFloor(0,0,0,1.42)).toBeNull();
    expect(field.floorAt(0,0,1.6)).toBeNull();
  });
  it('prefers the floor under a chair, finds a different storey, and keeps the roof for rain', () => {
    const root=new Group(), cushion=new Mesh(new BoxGeometry(.78,.21,.65));
    cushion.position.y=.30;
    root.add(floor(),cushion,floor(2,2,2.3),floor(3,3,3.89));
    const field = new RoomField(bounds,root);
    expect(field.floorAt(0,0,0)).toBe(0);
    expect(field.floorAt(0,0,2.4)).toBeCloseTo(2.3);
    expect(field.floorAt(0,0,.4)).toBeCloseTo(.4);
    expect(Math.max(...field.roof)).toBeCloseTo(3.89);
    const feet=new Vector3();
    field.followStairs(feet,0,1.23);
    expect(feet.z).toBeCloseTo(1.23);
    expect(feet.y).toBe(0);
  });
  it('takes a flight of treads in both directions off centre, even in one long step',()=>{
    const root=new Group();
    root.add(floor());
    for(let i=1;i<=7;i++){
      const tread=new Mesh(new BoxGeometry(.26,.05,1.2));
      tread.position.set(i*.26,i*.175-.025,0);
      root.add(tread);
    }
    const field=new RoomField(bounds,root);
    for(const z of [-.45,0,.45]){
      const feet=new Vector3(0,0,z);
      field.followStairs(feet,1.82,0);
      expect(Math.abs(feet.y-1.225)).toBeLessThan(.03);
      field.followStairs(feet,-1.82,0);
      expect(feet.y).toBeCloseTo(0);
      expect(feet.x).toBeCloseTo(0);
    }
  });
  it('climbs a tread and continues at that height past an edge', () => {
    const root=new Group();
    const tread=floor(2,2,.15);
    tread.position.x=2;
    root.add(floor(2,2),tread);
    const field=new RoomField(bounds,root);
    const feet=new Vector3();
    field.followStairs(feet,1.7,0);
    expect(feet.y).toBeCloseTo(.15);
    field.followStairs(feet,0,-1.6);
    expect(feet.z).toBeCloseTo(-1.6);
    expect(feet.y).toBeCloseTo(.15);
  });
});

describe('Point and move',()=>{
  const eye=new Vector3(0,1.55,2), origin=new Vector3(.1,1.22,1.74);
  const aim=new Vector3(0,0,-1);
  it('lands on support without changing the supplied head, hand or direction',()=>{
    const root=new Group();
    root.add(floor());
    const hit=new Vector3();
    expect(landing(new RoomField(bounds,root),eye,origin,aim,0,hit)).toBeGreaterThan(3);
    expect(hit.x).toBeCloseTo(.1);
    expect(hit.y).toBe(0);
    expect(hit.z).toBeCloseTo(-1.46,1);
    expect(aim.toArray()).toEqual([0,0,-1]);
  });
  it('stops the arc at a pane and rejects a hand past the pane',()=>{
    const root=new Group(), glass=new Mesh(new PlaneGeometry(5,3),new MeshBasicMaterial({transparent:true,opacity:.02}));
    glass.position.set(0,1.5,1);
    root.add(floor(),glass);
    const field=new RoomField(bounds,root),hit=new Vector3();
    expect(landing(field,eye,origin,aim,0,hit)).toBeLessThan(0);
    expect(hit.z).toBeCloseTo(1,1);
    expect(landing(field,eye,new Vector3(0,1,.9),aim,0,hit)).toBeLessThan(0);
    expect(hit.z).toBeCloseTo(1,1);
  });
  it('requires clear headroom, level support under the footprint and no furniture',()=>{
    const root=new Group(), chair=new Mesh(new BoxGeometry(.4,.12,.4));
    chair.position.set(-1,.32,0);
    const beam=floor(.6,2,1.5);
    beam.position.x=1;
    root.add(floor(4,4),chair,beam);
    const field=new RoomField(bounds,root);
    expect(field.landingFloor(-1,0,0,1.55)).toBeNull();
    expect(field.landingFloor(1,0,0,1.55)).toBeNull();
    expect(field.landingFloor(1.98,0,0,1.55)).toBeNull();
    expect(field.landingFloor(0,0,0,1.55)).toBe(0);
  });
});
