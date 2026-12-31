import { describe, expect, it } from 'vitest';
import { BoxGeometry, Group, Mesh, PlaneGeometry, Quaternion, Vector3 } from 'three';
import { RoomField } from '../src/engine/RoomField';
import { RoomPoseRig } from '../src/engine/RoomPoseRig';
import type { InteractiveStateControl, RoomPose } from '../src/types/catalog';

const slide: RoomPose = {
  entityName:'leaf', translationMeters:[2,0,0], timing:'linear', durationSeconds:1,
  keyframes:[{ at:.2, fromStateIDs:['closed'], translationMeters:[0,0,0] }],
};
const turn: RoomPose = {
  entityName:'handle', rotation:{axis:[0,0,1],angleDegrees:90}, timing:'easeOut', durationSeconds:.2,
};
function setup() {
  const root=new Group(), leaf=new Group(), handle=new Group();
  leaf.name='leaf'; handle.name='handle';
  const floor=new Mesh(new PlaneGeometry(6,6));
  floor.rotation.x=-Math.PI/2;
  const door=new Mesh(new BoxGeometry(1.6,2.2,.015));
  door.position.y=1.1;
  leaf.add(door,handle);
  root.add(floor,leaf);
  const controls:InteractiveStateControl[]=[{
    id:'gate', displayName:'Gate', defaultStateID:'closed', states:[
      {id:'closed',displayName:'Closed',poses:[
        {entityName:'leaf',durationSeconds:1,timing:'linear'},
        {entityName:'handle',delaySeconds:.8,durationSeconds:.2},
      ]},
      {id:'open',displayName:'Open',poses:[turn,slide]},
      {id:'ajar',displayName:'Ajar',poses:[{...slide,translationMeters:[1,0,0]},turn]},
    ],
  }];
  const rig=new RoomPoseRig(root,controls);
  rig.apply({},true);
  return { root,leaf,handle,rig };
}

describe('Authored openings',()=>{
  it('moves the handle before the slider and holds it until the slider closes',()=>{
    const {rig,leaf,handle}=setup();
    rig.apply({gate:'open'},false);
    rig.advance(.1);
    expect(leaf.position.x).toBe(0);
    expect(handle.rotation.z).toBeGreaterThan(.78);
    rig.advance(.1);
    expect(handle.rotation.z).toBeCloseTo(Math.PI/2);
    rig.advance(.4);
    expect(leaf.position.x).toBeCloseTo(1);
    // Applying another control in the same Room must not rewind the slider.
    rig.apply({gate:'open',other:'on'},false);
    rig.advance(.4);
    expect(leaf.position.x).toBeCloseTo(2);
    rig.apply({},false);
    rig.advance(.75);
    expect(leaf.position.x).toBeCloseTo(.5);
    expect(handle.rotation.z).toBeCloseTo(Math.PI/2);
    rig.advance(.25);
    expect(handle.rotation.z).toBeCloseTo(0);
  });

  it('enters at the selected pose, filters waypoints and reverses a running stroke continuously',()=>{
    const {rig,leaf}=setup();
    rig.apply({gate:'ajar'},true);
    expect(leaf.position.x).toBe(1);
    rig.apply({gate:'open'},false);
    rig.advance(.1);
    expect(leaf.position.x).toBeCloseTo(1.1);
    rig.apply({},false);
    rig.advance(.5);
    expect(leaf.position.x).toBeCloseTo(.55);
    rig.apply({gate:'open'},false);
    rig.advance(.06);
    expect(leaf.position.x).toBeGreaterThan(.55);
    expect(leaf.position.x).toBeLessThan(.7);
    rig.advance(Infinity);
    expect(leaf.position.x).toBe(2);
    expect(rig.advance(.02)).toBe(false);
  });

  it('resolves an offset and rotation in Room coordinates under a rotated, scaled parent',()=>{
    const root = new Group(), parent = new Group(), blade = new Group();
    root.rotation.y = .32;
    root.add(parent);
    parent.rotation.y=Math.PI/2;
    parent.scale.setScalar(2);
    parent.add(blade);
    blade.name='blade';
    blade.position.x=.5;
    const rig=new RoomPoseRig(root,[{
      id:'roof',displayName:'Roof',defaultStateID:'tilt',states:[{
        id:'tilt',displayName:'Tilt',poses:[{entityName:'blade',rotation:{axis:[1,0,0],angleDegrees:45},translationMeters:[1,0,0]}],
      }],
    }]);
    rig.apply({},true);
    const p=root.worldToLocal(blade.getWorldPosition(new Vector3()));
    expect(p.distanceTo(new Vector3(1,0,-1))).toBeLessThan(1e-6);
    const q=blade.getWorldQuaternion(new Quaternion()).premultiply(root.quaternion.clone().invert());
    const n=new Vector3(0,1,0).applyQuaternion(q);
    expect(n.distanceTo(new Vector3(0,1,1).normalize())).toBeLessThan(1e-6);
  });

  it('holds a complete stroke at an occupied threshold, then resumes without a jump',()=>{
    const {rig,leaf,handle}=setup();
    rig.advance(0);
    rig.apply({gate:'open'},false);
    const eye=new Vector3(1,1.6,.05);
    expect(rig.advance(.1,eye)).toBe(false);
    expect(rig.blocked).toBe('gate');
    expect(rig.advance(Infinity,eye)).toBe(false);
    expect(handle.rotation.z).toBeCloseTo(0);
    expect(leaf.position.x).toBe(0);
    eye.z=.7;
    expect(rig.advance(.1,eye)).toBe(true);
    expect(rig.blocked).toBeUndefined();
    expect(handle.rotation.z).toBeGreaterThan(.78);
    expect(leaf.position.x).toBe(0);
    rig.advance(.3,eye);
    expect(leaf.position.x).toBeCloseTo(.5);
    eye.set(2,1.6,.15);
    expect(rig.advance(.6,eye)).toBe(false);
    expect(leaf.position.x).toBeCloseTo(.5);
    rig.apply({},false);
    expect(rig.advance(Infinity,eye)).toBe(true);
    expect(leaf.position.x).toBe(0);
    expect(rig.animating).toBe(false);
  });

  it('protects the eye halfway through a swing even if both endpoints are clear',()=>{
    const root=new Group(), hinge=new Group(), leaf=new Mesh(new BoxGeometry(1,2,.05));
    hinge.name='hinge';
    leaf.position.set(.5,1,0);
    root.add(hinge);
    hinge.add(leaf);
    const rig=new RoomPoseRig(root,[{
      id:'swing',displayName:'Door',defaultStateID:'open',states:[{
        id:'open',displayName:'Open',poses:[{entityName:'hinge',rotation:{axis:[0,1,0],angleDegrees:90}}],
      }],
    }]);
    rig.apply({},false);
    const eye=new Vector3(.55,1.5,-.55);
    expect(rig.advance(1,eye)).toBe(false);
    expect(hinge.rotation.y).toBe(0);
    expect(leaf.getWorldPosition(new Vector3()).x).toBe(.5);
    // The opposite corner is inside a broad bounding box yet outside the arc.
    expect(rig.advance(1,eye.set(.98,1.5,-.98))).toBe(true);
    expect(hinge.rotation.y).toBeCloseTo(Math.PI/2);
  });

  it('moves ray and landing barriers with glass but permits flying through it',()=>{
    const {rig,root}=setup();
    const field=new RoomField({min:[-3,0,-3],max:[3,3,3]},root,rig.moving);
    const feet=new Vector3(0,0,1);
    expect(field.blocksRay(0,1,0)).toBe(true);
    expect(field.landingFloor(0,0,0,1.6)).toBeNull();
    field.followStairs(feet,0,-2);
    expect(feet.z).toBeCloseTo(-1);
    rig.apply({gate:'open'},false);
    rig.advance(1);
    field.updateMoving(true);
    expect(field.blocksRay(0,1,0)).toBe(false);
    expect(field.blocksRay(2,1,0)).toBe(true);
    expect(field.landingFloor(0,0,0,1.6)).toBe(0);
    field.followStairs(feet,0,2);
    expect(feet.z).toBeCloseTo(1);
    rig.apply({},true);
    field.updateMoving(true);
    expect(field.blocksRay(0,1,0)).toBe(true);
    expect(field.blocksRay(2,1,0)).toBe(false);
    expect(field.floorAt(0,0,0)).toBe(0);
  });
});
