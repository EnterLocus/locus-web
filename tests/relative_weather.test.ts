import * as THREE from 'three';
import {describe,expect,it} from 'vitest';
import {Weather} from '../src/engine/Weather';
import {RouteScenery} from '../src/engine/RouteScenery';

describe('Precipitation on a moving route',()=>{
  it('follows the transformed track, retaining flake positions across stops and route resets',()=>{
    const group=new THREE.Group(), train=new THREE.Group();
    train.name='Journey';
    group.add(train);
    const track=new THREE.VectorKeyframeTrack('Journey.position',[0,240],[0,0,0,-2160,0,0]);
    const route=RouteScenery.from(group,[new THREE.AnimationClip('route',240,[track])],
      [{id:'route',entityName:'Journey',displayName:'Journey',animationName:'Journey'}],false)!;
    group.rotation.y=Math.PI/2;
    const eye = new THREE.Vector3();
    route.update(eye,.8,1,1);
    expect(route.velocity.x).toBeCloseTo(0);
    expect(route.velocity.z).toBeCloseTo(9);
    const weather=new Weather();
    weather.mesh.visible=true;
    const wind=weather.mesh.material.uniforms.uRelativeAir.value;
    weather.update(1,eye,.1,route.velocity,1);
    expect(wind.y).toBeCloseTo(.9);
    expect(wind.w).toBeCloseTo(9);
    train.position.set(-2160,0,0);
    route.update(eye,.8,1,1.1);
    weather.update(1.1,eye,.1,route.velocity,0);
    expect(wind.y).toBeCloseTo(.9);
    expect(wind.w).toBe(0);
    train.position.set(0,0,0);
    route.update(eye,.8,1,1.2);
    weather.update(1.2,eye,.1,route.velocity,1.5);
    expect(wind.y).toBeCloseTo(2.25);
    expect(wind.w).toBeCloseTo(13.5);
    weather.update(1.2,eye,0,route.velocity,.5);
    expect(wind.y).toBeCloseTo(2.25);
    expect(wind.w).toBeCloseTo(13.5);
    weather.dispose();
  });
});
