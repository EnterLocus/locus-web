import { describe, expect, it } from 'vitest';
import { Group, Mesh, BoxGeometry, MeshStandardMaterial, ShaderMaterial } from 'three';
import { shadeTidalLandscape } from '../src/engine/CanopyLight';

describe('Tide relief projection', () => {
  it('anchors contact to the shore, follows rotation, and excludes underground items', () => {
    const root=new Group();
    const floor=new Mesh(new BoxGeometry(12,.2,12),new MeshStandardMaterial());
    floor.name='Ground';
    floor.position.y=-.1;
    root.add(floor);
    const log=new Mesh(new BoxGeometry(.6,.24,1),new MeshStandardMaterial());
    log.position.set(1.8,.12,2.4);
    root.add(log);
    const buried=log.clone();
    buried.position.set(-1.8,-.67,2.4);
    root.add(buried);
    root.position.y=7;
    root.rotation.y=Math.PI*.5;
    root.updateMatrixWorld(true);
    const sky=new ShaderMaterial();
    const coast=shadeTidalLandscape(root, new Set([floor.name]),sky,root.rotation.y,7,true);
    const {width,data}=coast.contacts.image;
    if(!(data instanceof Uint8Array)) throw new Error("Expected an 8-bit contact texture");
    const at=(x:number,z:number) => data[Math.floor(width*(.5+z/36))*width+Math.floor(width*(.5-x/36))];
    expect(at(2.4,-1.8)).toBeGreaterThan(80);
    expect(at(2.4,1.8)).toBe(0);
    expect(at(0,0)).toBe(0);
    expect(coast.map.generateMipmaps).toBe(true);
    coast.map.dispose();
    coast.contacts.dispose();
    for(const obj of [floor,log]) {
      obj.geometry.dispose();
      obj.material.dispose();
    }
    sky.dispose();
  });
});
