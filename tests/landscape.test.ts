import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { shadeCanopy } from '../src/engine/CanopyLight';
import { radialSurvey } from '../src/engine/Meadow';
import { anchorToSky, landscapeMotion } from '../src/engine/LandscapeMotion';

function prop(root: THREE.Group, name: string, material: THREE.MeshStandardMaterial) {
  const pivot = new THREE.Group();
  pivot.name = name;
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(),material);
  mesh.name = name+'.001';
  pivot.add(mesh);
  root.add(pivot);
  return {pivot,mesh};
}

describe('Independent landscape movement',()=>{
  it('retains source transforms and keeps different scroll rates on one image independent',()=>{
    const root = new THREE.Group();
    const mat = new THREE.MeshStandardMaterial();
    const map = mat.map = new THREE.Texture();
    map.offset.set(.05,.04);
    mat.alphaMap = map;
    const a = prop(root,'falls_01',mat);
    const b = prop(root,'falls_02',mat);
    const c = prop(root,'pool',mat);
    const move = landscapeMotion(root,{textureFlow:[
      {entities:['falls_01'],uvVelocity:[0,-.6]},
      {entities:['falls_02'],uvVelocity:[0,-.45]},
    ]},0)!;
    move(.5);
    expect(a.mesh.material.map!.offset.y).toBeCloseTo(-.26);
    expect(a.mesh.material.map).toBe(a.mesh.material.alphaMap);
    expect(b.mesh.material.map!.offset.y).toBeCloseTo(-.185);
    expect(b.mesh.material.map!.source).toBe(map.source);
    expect(c.mesh.material.map!.offset.y).toBe(.04);
    move(.5);
    expect(a.mesh.material.map!.offset.y).toBeCloseTo(-.26);
  });
  it('tilts once at the root and moves the gust downwind independently of prop and room yaw',()=>{
    const root = new THREE.Group();
    const mat = new THREE.MeshStandardMaterial();
    root.rotation.y=Math.PI/2;
    const a=prop(root,'grass_a',mat);
    const b=prop(root,'grass_b',mat);
    const terrain=prop(root,'grass_floor',mat);
    b.pivot.rotation.y=-1.57;
    b.pivot.position.z=2;
    root.updateMatrixWorld();
    const move=landscapeMotion(root,{
      terrainEntities:['grass_floor'],
      windSway:{entities:['grass_'],directionDegrees:0,periodSeconds:4,amplitudeDegrees:10,wavelengthMeters:8}
    },Math.PI/2)!;
    const up = (mesh:THREE.Mesh) => new THREE.Vector3(0,1,0).applyQuaternion(
      mesh.getWorldQuaternion(new THREE.Quaternion()));
    move(1);
    const atA=up(a.mesh);
    expect(atA.x).toBeCloseTo(Math.sin(Math.PI/18));
    expect(up(b.mesh).x).toBeLessThan(atA.x);
    expect(up(terrain.mesh).x).toBeCloseTo(0);
    expect(a.mesh.quaternion.angleTo(new THREE.Quaternion())).toBeCloseTo(0);
    move(2);
    expect(up(b.mesh).distanceTo(atA)).toBeLessThan(1e-5);
    expect(b.pivot.position.toArray()).toEqual([0,0,2]);
  });
});


it('anchors the shared crown penumbra above the ground and excludes the terrain',()=>{
  const root=new THREE.Group();
  root.position.y=-5;
  root.rotation.y=Math.PI/2;
  const canopy=prop(root,'crown',new THREE.MeshStandardMaterial());
  canopy.pivot.position.set(2,6,1);
  canopy.mesh.rotation.x=Math.PI/2;
  const ground=prop(root,'ground',new THREE.MeshStandardMaterial());
  ground.mesh.rotation.x=Math.PI/2;
  ground.mesh.scale.setScalar(40);
  root.updateMatrixWorld();
  const map=shadeCanopy(root,new Set(['ground']),new THREE.Vector3(0,1,0),{value:0},-5,true);
  const size=map.image.width;
  // The zenith camera looks down +Y with screen right pointing towards -X.
  const at=(x:number,z:number)=>4*(size*Math.floor((z/70+.5)*size)+Math.floor((.5-x/70)*size));
  const rgba=map.image.data as Uint8Array;
  const mid=at(1,-2);
  expect(rgba[mid]).toBe(134);
  expect(rgba[mid+1]).toBe(0);
  expect(rgba[mid+2]).toBe(159);
  expect(rgba[mid+3]).toBe(255);
  expect(Array.from(rgba.slice(at(0,0),at(0,0)+4))).toEqual([0,0,0,0]);
  map.dispose();
});

it('clusters dense grass in View space, preserves hidden props and keeps wind after relighting',()=>{
  const stage=new THREE.Group();
  stage.rotation.y=.7;
  stage.position.y=-2.5;
  const root=new THREE.Group();
  stage.add(root);
  const mat=new THREE.MeshStandardMaterial();
  const keep:THREE.Object3D[]=[];
  for(let i=0;i<40;i++){
    const {mesh,pivot}=prop(root,'grass_'+i,mat);
    pivot.position.set(1,.03,.04*i);
    mesh.position.set(.15,.5,0);
    mesh.visible=i>=4;
  }
  const stone=prop(root,'rock',mat);
  stage.updateMatrixWorld(true);
  const move=landscapeMotion(root,{
    windSway:{entities:['grass_'],directionDegrees:0,periodSeconds:4,amplitudeDegrees:6,wavelengthMeters:3}
  },.7)!;
  move.batch(stage,{conceal(obj){obj.visible=false;keep.push(obj);}});
  expect(stage.children).toHaveLength(3);
  expect(stone.mesh.parent).toBe(stone.pivot);
  expect(keep).toHaveLength(1);
  const patch=stage.children.find(n=>n.visible && n instanceof THREE.Mesh) as THREE.Mesh<
    THREE.BufferGeometry,THREE.MeshStandardMaterial>;
  const roots=patch.geometry.getAttribute('rootPhase');
  expect(roots.count).toBe(4*36);
  expect(roots.getX(0)).toBeCloseTo(1);
  expect(roots.getY(0)).toBeCloseTo(.03);
  expect(roots.getZ(0)).toBeCloseTo(.16);
  expect(roots.getW(0)).toBeCloseTo(-2*Math.PI*.16/3);
  expect(patch.geometry.getAttribute('position').getY(0)).toBeCloseTo(1.03);
  expect(patch.material).not.toBe(mat);
  mat.onBeforeCompile=()=>{throw new Error('A later wrapper applied to a sibling material');};
  const compile=()=>{
    const shader={uniforms:{},vertexShader:''} as unknown as THREE.WebGLProgramParametersWithUniforms;
    patch.material.onBeforeCompile(shader,{} as THREE.WebGLRenderer);
    return shader.uniforms;
  };
  const first=compile();
  expect(first.gust.value).toBeLessThan(0);  // loaded with motion paused
  move(.5);
  expect(first.gust.value).toBeCloseTo(Math.PI*.25);
  const next=compile();
  expect(next.bendCoefficients.value.y).toBeCloseTo(.6*Math.PI/30);
  expect(first.bendCoefficients.value.y).toBeCloseTo(.6*Math.PI/30);
  expect(next.hinge.value.x).toBeCloseTo(1);
});

it('keeps the near plants and opposite headlands in separate coastal batches', () => {
  const stage = new THREE.Group(), root = new THREE.Group();
  stage.add(root);
  const material = new THREE.MeshStandardMaterial();
  for (let i = 0; i < 36; i++) {
    const {mesh,pivot} = prop(root,'grass_'+i,material);
    pivot.position.set([3,36,-36][i % 3],0,1+i*.025);
    mesh.scale.setScalar(7);
  }
  stage.updateMatrixWorld(true);
  const move = landscapeMotion(root,{
    windSway:{entities:['grass_'],directionDegrees:0,periodSeconds:4,amplitudeDegrees:4},
  },0)!;
  const ground = {conceal() { throw new Error('A visible grove was hidden'); }};
  move.batch(stage,ground);
  expect(stage.children).toHaveLength(1);
  move.batch(stage,ground,true);
  const groves = stage.children.filter(n=>n instanceof THREE.Mesh);
  expect(groves).toHaveLength(3);
  for (const patch of groves) {
    expect(patch.geometry.getAttribute('rootPhase').count).toBe(4*12);
    expect(patch.geometry.boundingSphere.radius).toBeLessThan(7);
  }
});

it('keeps a distant waterfall and its stationary silhouette registered with the panorama',()=>{
  const stage=new THREE.Group(),root=new THREE.Group(),sky=new THREE.Group();
  stage.add(root);
  stage.rotation.y=Math.PI;
  stage.position.y=-2.75;
  root.position.x=3.5;
  const mat=new THREE.MeshStandardMaterial({transparent:true});
  mat.emissiveMap=new THREE.Texture();
  mat.alphaMap=new THREE.Texture();
  mat.alphaMap.channel=1;
  const {pivot,mesh}=prop(root,'falls_0',mat);
  pivot.position.set(4,12,-45);
  pivot.rotation.x=.17;
  stage.updateMatrixWorld();
  const move=landscapeMotion(root,{textureFlow:[
    {entities:['falls_'],uvVelocity:[0,-.2]}
  ]},Math.PI)!;
  anchorToSky([pivot],stage,sky);
  sky.rotation.y=Math.PI;
  sky.position.set(1,2,3);
  const ray=mesh.getWorldPosition(new THREE.Vector3()).sub(sky.position);
  expect(ray.x).toBeCloseTo(-7.5);
  expect(ray.y).toBeCloseTo(12);
  expect(ray.z).toBeCloseTo(45);
  expect(pivot.rotation.x).toBeCloseTo(.17);
  move(2);
  expect(mesh.material.emissiveMap!.offset.y).toBeCloseTo(-.4);
  expect(mesh.material.alphaMap).toBe(mat.alphaMap);
  expect(mesh.material.alphaMap!.offset.y).toBe(0);
  expect(mesh.material.alphaMap!.wrapT).toBe(THREE.ClampToEdgeWrapping);
});

it('keeps the meadow rim in its authored frame and leaves partial terrain alone',()=>{
  const stage=new THREE.Group();
  stage.position.y=-.31;
  stage.rotation.y=1.15;
  const fan=new THREE.Mesh(new THREE.CircleGeometry(20,256));
  fan.rotation.x=-Math.PI/2;
  stage.add(fan);
  stage.updateMatrixWorld(true);
  const band=radialSurvey(fan,stage)!;
  expect(band.getZ(0)).toBeCloseTo(0);
  expect(band.getX(1)).toBeCloseTo(20);
  for(let i=1;i<band.count;i++) expect(band.getZ(i)).toBeCloseTo(1);
  fan.position.x=40;
  stage.updateMatrixWorld(true);
  expect(radialSurvey(fan,stage)).toBeUndefined();
});
