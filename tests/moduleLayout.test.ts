import { describe, expect, it } from 'vitest';
import { Vector3 } from 'three';
import type { RoomManifest, RoomModule } from '../src/types/catalog';
import { castsModuleShadow, flightBounds, mistLimit, mistScale, moduleTransform, shadowBounds } from '../src/core/moduleLayout';
import { parsePosition } from '../src/core/navigation';

const tier:RoomModule = {
  id:'arch',sceneUrl:'arch.glb',luminaireBindings:[],
  bounds:{min:[0,0,0],max:[2,5,1]},
  shadowCutoffMeters:18,
  poses:[{position:[13,0,0],yawDegrees:90}, {position:[50,3,0],scale:[2,.5,1]}],
};
const room={bounds:{min:[-4,-3,-1],max:[4,3,1]},repeatableModules:[tier]} as RoomManifest;

describe('repeated architectural models',()=>{
  it('scales then rotates XYZ in radians converted from package degrees, before translation',()=>{
    const m=moduleTransform({position:[4,5,6],rotationDegrees:[90,90,90],scale:[2,3,4]});
    const v=new Vector3(1,2,3).applyMatrix4(m);
    expect(v.distanceTo(new Vector3(16,11,4))).toBeLessThan(1e-6);
  });

  it('keeps poses reachable across sharing without displacing the Room or enlarging the shadow map to the horizon',()=>{
    expect(flightBounds(room)).toEqual({min:[-4,-3,-2],max:[54,5.5,1]});
    expect(shadowBounds(room)).toEqual({min:[-4,-3,-2],max:[14,5,1]});
    expect(parsePosition('52,3,1',flightBounds(room))).toEqual([52,3,1]);
    expect(room.bounds.max).toEqual([4,3,1]);
    expect(flightBounds(room)).toBe(flightBounds(room));
    expect(flightBounds({bounds:room.bounds} as RoomManifest)).toBe(room.bounds);
  });

  it('honours explicit caster flags and measures the cutoff from the centre, including height',()=>{
    expect(castsModuleShadow(room,tier,tier.poses[0])).toBe(true);
    expect(castsModuleShadow(room,tier,{...tier.poses[0],castShadow:false})).toBe(false);
    expect(castsModuleShadow(room,tier,{...tier.poses[1],castShadow:true})).toBe(true);
    expect(castsModuleShadow(room,tier,{position:[0,19,0]})).toBe(false);
  });

  it('finishes the fade inside a headset clip plane and restores the full desktop range on exit',()=>{
    const mist={startDistanceMeters:240,endDistanceMeters:1210,curveExponent:1.95,maxOpacity:.995};
    const scale=mistScale(mist.endDistanceMeters,1000);
    expect(mist.endDistanceMeters*scale).toBeCloseTo(970);
    expect(mistLimit(mist)*scale).toBeLessThan(970);
    expect(mistScale(mist.endDistanceMeters,3600)).toBe(1);
    expect(mistScale(mist.endDistanceMeters,Infinity)).toBe(1);
  });

  it('keeps a visible tail under thin mist and trims only fully faded geometry under thick mist',()=>{
    const mist={startDistanceMeters:240,endDistanceMeters:1210,curveExponent:1.95,maxOpacity:.995};
    const u=(mistLimit(mist)-240)/970;
    expect(.995*(u*u*(3-2*u))**1.95).toBeCloseTo(.984,6);
    expect(mistLimit({...mist,maxOpacity:.9})).toBe(Infinity);
    expect(mistLimit(undefined)).toBe(Infinity);
  });
});
