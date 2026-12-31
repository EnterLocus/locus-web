import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { grassDensity, GrassFootprint } from '../src/engine/Grass';
import { RoomField } from '../src/engine/RoomField';
import { plantSward } from '../src/engine/Sward';
import { TurfSurvey } from '../src/engine/Subsoil';
import { terrainRange } from '../src/engine/TerrainRange';

function eye(x:number) {
  const cam=new THREE.PerspectiveCamera(23,1,.1,25);
  cam.position.x=x;
  cam.updateMatrixWorld();
  return cam;
}

describe('Turf in Room coordinates',()=>{
  it('only trims whole invisible blocks outside both eyes and restores them after camera changes',()=>{
    // Three spatial blocks of indexed triangles. One per eye and one behind both.
    const g=new THREE.BufferGeometry();
    const pos=new THREE.Float32BufferAttribute([-2,-.1,-4, -2,.1,-4, -1.9,0,-4,
      2,-.1,-4, 2,.1,-4, 1.9,0,-4, 0,-.1,2, 0,.1,2, .1,0,2],3);
    g.setAttribute('position',pos);
    const ids:number[]=[];
    for (const j of [0,3,6]) for(let i=0;i<192;i++) ids.push(j,j+1,j+2);
    g.setIndex(ids);
    const m=new THREE.Mesh(g);
    const trim=terrainRange(m,[m],[]);
    const a=eye(-2), b=eye(2), centre=eye(0);
    trim(centre,null);
    expect(m.visible).toBe(false);
    trim(b,null);
    expect(m.visible).toBe(true);
    expect(g.drawRange).toEqual({start:576,count:576});
    trim(centre,new THREE.ArrayCamera([a,b]));
    expect(g.drawRange).toEqual({start:0,count:1152});
    trim(centre,new THREE.ArrayCamera());
    expect(g.drawRange.count).toBe(ids.length);
    // GroundFit swaps the backing array on a change to View only.
    pos.array=new Float32Array(pos.array);
    for(let i=0;i<3;i++)pos.setY(i,20);
    trim(a,null);
    expect(m.visible).toBe(false);
  });

  it('only hides boxes behind the interior of the whole surveyed footprint in both eyes',()=>{
    const survey=new TurfSurvey(), stage=new THREE.Group();
    stage.position.y=2;
    const a=new THREE.Vector3(-11,2,11), b=new THREE.Vector3(11,2,11);
    const c=new THREE.Vector3(11,2,-11), d=new THREE.Vector3(-11,2,-11);
    survey.include(a,b,c,0,0,-.18);
    // A slope with a gap or open water must not acquire a floor.
    expect(survey.seal(stage)).toBeUndefined();
    survey.include(d,a,c,0,0,-.18);
    const soil=survey.seal(stage)!;
    expect(stage.children[0].position.y).toBeCloseTo(-.24);
    const left=eye(0), right=eye(7);
    for(const cam of [left,right]) {
      cam.position.y=3;
      cam.updateMatrixWorld();
    }
    const box=new THREE.Box3(new THREE.Vector3(12,-16,-11),new THREE.Vector3(14,0,-8));
    soil.update(left,null);
    expect(soil.covers(box)).toBe(true);
    soil.update(left,new THREE.ArrayCamera([left,right]));
    expect(soil.covers(box)).toBe(false); // Right eye can see beyond the rim.
    box.max.y=-10;
    expect(soil.covers(box)).toBe(true);
    soil.update(left,new THREE.ArrayCamera());
    expect(soil.covers(box)).toBe(false);
    soil.update(left,null);
    box.max.y=1.8;
    expect(soil.covers(box)).toBe(false); // Above the soil.
    left.position.y=1.97;
    left.updateMatrixWorld();
    box.max.y=-10;
    soil.update(left,null);
    expect(soil.covers(box)).toBe(false); // Flying under the turf.
    expect(stage.children[0].visible).toBe(false);
  });

  it('includes raised snow in the frustum and restores the dry range on thaw',()=>{
    const g=new THREE.PlaneGeometry(.5,.02);
    g.translate(0,-.99,-4);
    const mat=new THREE.MeshStandardMaterial();
    mat.defines={...mat.defines,ALPINE_TURF:1};
    const m=new THREE.Mesh(g,mat);
    const trim=terrainRange(m,[m],[]);
    const c=eye(0);
    trim(c,null);
    expect(m.visible).toBe(false);
    trim(c,null,true);
    expect(m.visible).toBe(true);
    trim(c,null,false);
    expect(m.visible).toBe(false);
  });

  it('preserves instanced geometry and meshes used by two nodes',()=>{
    const g=new THREE.BoxGeometry();
    const a=new THREE.Mesh(g), b=new THREE.Mesh(g);
    const group=new THREE.Group();
    group.add(a,b);
    terrainRange(group,[a,b],[])(eye(80),null);
    expect(a.frustumCulled && b.frustumCulled).toBe(true);
    expect(a.visible && b.visible).toBe(true);
    expect(g.drawRange.count).toBe(Infinity);
  });

  it('surveys roots only, follows the stage transform and does not shade a neutral vertex',()=>{
    const g=new THREE.BufferGeometry();
    g.setAttribute('position',new THREE.Float32BufferAttribute([0,0,0,2,0,0,4,0,0],3));
    g.setAttribute('color',new THREE.Float32BufferAttribute([.81,.5,.82,.81,1,.82,1,1,1],3));
    const mesh=new THREE.Mesh(g);
    mesh.position.set(-1,0,1);
    mesh.updateMatrixWorld();
    for(const small of [true,false]) {
      const tex=grassDensity([mesh],small);
      const {data,width:n}=tex.image;
      const read=(x:number)=>(data as Uint8Array)[(n/2+n/48)*n+n/2+x*n/48];
      expect(read(-1)).toBeGreaterThan(0);
      expect(read(1)+read(3)).toBe(0);
      tex.dispose();
    }
  });

  it('keeps a raised bridge open for grass but clips the actual near-ground floor',()=>{
    const scene=new THREE.Group();
    for(const [x,y] of [[-1,0],[1,2]]) {
      const m=new THREE.Mesh(new THREE.BoxGeometry(1,.1,1));
      m.position.set(x,y,0);
      scene.add(m);
    }
    const field=new RoomField({min:[-2,-1,-1],max:[2,3,1]},scene);
    const base=new GrassFootprint();
    base.fit(field,0);
    const {data,width}=base.uniforms.support.value!.image;
    const mask=(x:number,channel=0)=>(data as Uint8Array)[
      2*(Math.round(1/field.spacing)*width+Math.round((x+2)/field.spacing))+channel];
    expect(mask(0,1)).toBe(0);
    expect(mask(-1,1)).toBe(0); // ground slab, no shelter
    expect(mask(1,1)).toBeGreaterThan(40); // tall open canopy
    expect(mask(1,1)).toBeLessThan(72);
    expect(mask(1.4,1)).toBeLessThan(mask(1,1));
    expect(mask(.6,1)).toBeLessThan(mask(1,1));
    expect(mask(-1)).toBeGreaterThan(127);
    expect(mask(-1.4)).toBeLessThan(mask(-1));
    expect(mask(-1.8)).toBeLessThan(128);
    expect(mask(0)).toBeLessThan(128);
    expect(mask(1)).toBeLessThan(128);
    base.uniforms.support.value!.dispose();
  });

  it('plants repeatable near shoots with both terrain heights and adjusted UVs',()=>{
    const map=new THREE.Texture();
    map.repeat.set(5,4);
    map.offset.set(.67,.34);
    const g=new THREE.PlaneGeometry(2,2).rotateX(-Math.PI/2);
    const mesh=new THREE.Mesh(g,new THREE.MeshStandardMaterial({map}));
    const before=g.getAttribute('position').clone();
    g.translate(0,-.21,0);
    mesh.position.z=-4;
    mesh.updateMatrixWorld(true);
    const stage=new THREE.Group();
    const mask=new GrassFootprint();
    const sward=plantSward(stage,new Map([[mesh,before]]),new THREE.ShaderMaterial(),false,mask)!;
    expect(stage.children.length).toBeGreaterThan(0);
    const tile=stage.children[0] as THREE.Mesh<THREE.InstancedBufferGeometry>;
    const stem=tile.geometry.getAttribute('seed'), uv=tile.geometry.getAttribute('colourUV');
    expect(stem.getY(0)).toBeCloseTo(0);
    expect(stem.getW(0)).toBeCloseTo(-.21);
    expect(uv.getX(0)).toBeCloseTo(.67+5*(stem.getX(0)+1)/2);
    sward.setVista(true);
    expect(mask.uniforms.roomOn.value).toBe(0);
    sward.update(new THREE.Vector3(0,60,0),eye(0),null);
    expect(tile.visible).toBe(false);
    sward.update(new THREE.Vector3(),eye(0),null);
    expect(tile.visible).toBe(true);
    sward.setVista(false);
    expect(mask.uniforms.roomOn.value).toBe(1);
  });
});
