import type { Material, Mesh, Object3D } from 'three';

/**
 * An optimized glTF can instance the same emissive material on independent
 * burners, lamp circuits and static objects. Split only at control boundaries,
 * before adding shader hooks. Geometry, textures and materials within a single
 * circuit remain shared. The scene still owns every material after the split.
 */
export function separateEmitters(root: Object3D, circuits: Object3D[][]): void {
  if (!circuits.length) return;
  const owner = new Map<Object3D, number>();
  circuits.forEach((entities, i) => {
    for (const entity of entities) entity.traverse(obj => owner.set(obj, i + 1));
  });
  const scopes = new Map<Material, Map<number, Material>>();
  function scoped(material: Material, id: number): Material {
    const copies = scopes.get(material);
    if (!copies) {
      scopes.set(material, new Map([[id, material]]));
      return material;
    }
    let copy = copies.get(id);
    if (!copy) {
      copy = material.clone();
      copies.set(id, copy);
    }
    return copy;
  }
  root.traverse(obj => {
    const mesh = obj as Mesh;
    if (!mesh.isMesh) return;
    const id = owner.get(mesh) ?? 0;
    mesh.material = Array.isArray(mesh.material)
      ? mesh.material.map(mat => scoped(mat, id))
      : scoped(mesh.material, id);
  });
}
