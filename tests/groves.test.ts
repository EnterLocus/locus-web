import { describe, expect, it } from 'vitest';
import { Group, Mesh, MeshStandardMaterial, PlaneGeometry, Texture } from 'three';
import { distantGroves } from '../src/engine/DistantGroves';
import { disposeObject3D } from '../src/core/assets';

function stand() {
  const stage = new Group(), root = new Group();
  stage.rotation.y = Math.PI*.71;
  stage.position.y = 5;
  stage.add(root);
  const leaves = new MeshStandardMaterial({alphaTest:.5, map:new Texture()});
  const bark = new MeshStandardMaterial({map:new Texture()});
  // Dense enough for a cache, sharing the same buffers near and far.
  const canopy = new PlaneGeometry(8,15,160,110);
  const trunk = new PlaneGeometry(.3,10);
  function plant(x:number,z:number) {
    const group=new Group();
    const crown=new Mesh(canopy,leaves), stem=new Mesh(trunk,bark);
    crown.position.y=7.5;
    stem.position.y=5;
    group.add(stem,crown);
    group.position.set(x,0,z);
    root.add(group);
    return {group,crown,stem};
  }
  return {stage,root,plant};
}

describe('Distant coastal vegetation', () => {
  it('keeps trunks paired with the crowns and leaves motion and near detail intact', () => {
    const {stage,root,plant}=stand();
    const wind=plant(4,70), close=plant(-2,35), distant=plant(7,67), ridge=plant(-5,102);
    wind.group.name='breeze';
    stage.updateMatrixWorld();
    const cached=distantGroves(root,stage,['breeze']);
    expect(cached).toBeDefined();
    expect(close.crown.parent).toBe(close.group);
    expect(wind.crown.parent).toBe(wind.group);
    for(const {crown,stem} of [distant,ridge]) {
      expect(crown.parent).toBe(stem.parent);
      expect(crown.parent!.visible).toBe(false);
    }
    const layers=stage.children.filter(n=>n instanceof Mesh);
    expect(layers).toHaveLength(2);
    cached!.dispose();
    disposeObject3D(stage);
  });

  it('retains all the geometry when the horizon crosses the back seam or a tree exceeds the projection', () => {
    const {stage,root,plant}=stand();
    const a=plant(0,100), b=plant(0,-100);
    stage.updateMatrixWorld();
    expect(distantGroves(root,stage,[])).toBeUndefined();
    b.group.position.z=50;
    b.stem.position.z=-25;
    stage.updateMatrixWorld();
    expect(distantGroves(root,stage,[])).toBeUndefined();
    expect(a.crown.parent).toBe(a.group);
    expect(b.stem.parent).toBe(b.group);
    disposeObject3D(stage);
  });
});
