import { expect, it } from 'vitest';
import { BoxGeometry, Group, Mesh, MeshStandardMaterial, Texture } from 'three';
import { burnerBed } from '../src/engine/BurnerBed';
import { separateEmitters } from '../src/engine/EmitterMaterials';

it('keeps an extinguished hearth independent from another fire using the same glTF material', () => {
  const original = new MeshStandardMaterial({ emissive: 0xff6014, map: new Texture() });
  const hearth = new Mesh(undefined, original);
  const lamp = new Mesh(undefined, original);
  const passive = new Mesh(undefined, original);
  const roof = new Group();
  const tiles = new Mesh(undefined, [original, original]);
  const centre = new Mesh(undefined, original);
  roof.add(tiles, centre);
  const scene = new Group().add(hearth, lamp, roof, passive);
  separateEmitters(scene, [[hearth], [roof], [lamp]]);
  hearth.material.emissiveIntensity = 0;
  lamp.material.emissiveIntensity = .1;
  centre.material.emissiveIntensity = 1.4;
  expect(hearth.material.emissiveIntensity).toBe(0);
  expect(lamp.material.emissiveIntensity).toBe(.1);
  expect(passive.material.emissiveIntensity).toBe(1);
  expect(tiles.material[0]).toBe(centre.material);
  expect(tiles.material[1]).toBe(centre.material);
  expect(centre.material.map).toBe(original.map);
  expect(centre.material.emissiveIntensity).toBe(1.4);
});

it('seats deterministic aggregate on scaled and rotated emitters and goes dark with the tray', () => {
  const makeTray = () => {
    const mesh = new Mesh(new BoxGeometry(32, 3.8, 48), new MeshStandardMaterial({ emissiveIntensity: .3 }));
    mesh.rotation.y = Math.PI / 2;
    mesh.scale.setScalar(.01);
    const sync = burnerBed(mesh)!;
    const stones = mesh.children[0] as Mesh<BoxGeometry, MeshStandardMaterial>;
    return { mesh, stones, sync };
  };
  const { mesh, stones, sync } = makeTray();
  const vertices = stones.geometry.getAttribute('position');
  const repeat = makeTray().stones.geometry.getAttribute('position');
  expect(vertices.count).toBeLessThan(30_000);
  expect(vertices.array.every((v, i) => Number.isFinite(v) && v === repeat.array[i])).toBe(true);
  stones.geometry.computeBoundingBox();
  const { min, max } = stones.geometry.boundingBox!;
  expect(max.x - min.x).toBeCloseTo(.32, 1);
  expect(max.z - min.z).toBeCloseTo(.48, 1);
  expect(min.y).toBeLessThan(0);
  expect(max.y).toBeGreaterThan(.02);
  expect(stones.material.emissiveIntensity).toBe(.3);
  mesh.material.emissiveIntensity = 0;
  sync();
  expect(stones.material.emissiveIntensity).toBe(0);
});
