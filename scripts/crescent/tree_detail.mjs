// Fit one mesh to both WebGL and WebXR. Leave every coastal rock and sand
// contact alone. A canopy spanning several stems keeps its nearest detail.
//
// Input is the local, pre-quantization Blender output with indexed primitives
// and tightly packed accessors. gltfpack removes unused streams afterwards.
import { readFileSync, writeFileSync } from 'node:fs';
import { MeshoptSimplifier } from 'meshoptimizer';
import { Matrix4, Quaternion, Vector3 } from 'three';

await MeshoptSimplifier.ready;
const path = process.argv[2];
const buf = readFileSync(path), size = buf.readUInt32LE(12);
const doc = JSON.parse(buf.subarray(20, 20 + size).toString());
const offset = buf.byteOffset + 28 + size;
function block(index) {
  const a = doc.accessors[index], view = doc.bufferViews[a.bufferView];
  const dimension = { SCALAR: 1, VEC2: 2, VEC3: 3 }[a.type];
  const Type = { 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array }[a.componentType];
  if (!Type || !dimension || view.byteStride || view.buffer !== 0 || a.sparse) {
    throw new Error('Unexpected pre-quantization vertex layout');
  }
  return new Type(buf.buffer, offset + (view.byteOffset || 0) + (a.byteOffset || 0), a.count * dimension);
}

const scale = new Map(), range = new Map();
function measure(index, parent) {
  const node = doc.nodes[index];
  const local = node.matrix ? new Matrix4().fromArray(node.matrix) : new Matrix4().compose(
    new Vector3(...(node.translation || [0, 0, 0])),
    new Quaternion(...(node.rotation || [0, 0, 0, 1])),
    new Vector3(...(node.scale || [1, 1, 1])),
  );
  const m = parent.clone().multiply(local);
  if (node.mesh !== undefined) {
    const mesh = doc.meshes[node.mesh];
    let minimum = Infinity;
    const p = new Vector3();
    for (const prim of mesh.primitives) {
      const position = block(prim.attributes.POSITION);
      for (let j = 0; j < position.length; j += 3) {
        p.fromArray(position, j).applyMatrix4(m);
        minimum = Math.min(minimum, p.x * p.x + p.z * p.z);
      }
    }
    // The same primitive can appear in multiple groves.
    range.set(mesh, Math.min(range.get(mesh) ?? Infinity, Math.sqrt(minimum)));
    scale.set(mesh, Math.max(scale.get(mesh) ?? 0, m.getMaxScaleOnAxis()));
  }
  for (const sub of node.children || []) measure(sub, m);
}
for (const i of doc.scenes[0].nodes) measure(i, new Matrix4());

// Index buffers may be shared by unrelated grass and branch meshes. Append
// new accessors so changing a far plant cannot affect a near one.
const chunks = [buf.subarray(size + 28)];
let newSize = chunks[0].length, decimated = 0;
function replaceIndices(p, cut) {
  const slot = doc.accessors[p.indices];
  const Type = slot.componentType === 5123 ? Uint16Array : Uint32Array;
  const bytes = Buffer.from(new Type(cut).buffer);
  chunks.push(bytes, Buffer.alloc((4 - (bytes.length & 3)) & 3));
  p.indices = doc.accessors.length;
  doc.accessors.push({ componentType: slot.componentType, count: cut.length, type: 'SCALAR',
    bufferView: doc.bufferViews.length });
  doc.bufferViews.push({ buffer: 0, byteLength: bytes.length, byteOffset: newSize, target: 34963 });
  newSize += (bytes.length + 3) & ~3;
  decimated++;
}

// The shoulder of a drift can get thin enough that an edge collapse
// turns its winding against the authored normal. Pin that patch and
// nearby vertices, then retry from the original survey.
function reduceFirn(ids, vertices, normals, target, allowance) {
  // In the 16-bit transfer a short edge can round away completely.
  // The height of a triangle projected on its normal must clear at
  // least one position interval, even after the vertices are packed.
  let extent = 0;
  for (const value of vertices) extent = Math.max(extent, Math.abs(value));
  // Signed 16-bit mantissa, scaling the largest axis into [2^14, 2^15).
  const interval = 2 ** (Math.floor(Math.log2(extent)) - 14);
  const a = new Vector3(), b = new Vector3(), c = new Vector3();
  const n = new Vector3(), v = new Vector3();
  const locks = new Uint8Array(vertices.length / 3);
  for (let pass = 0; pass < 10; pass++) {
    const [cut] = MeshoptSimplifier.simplifyWithAttributes(ids, vertices, 3, normals, 3,
      [.022,.022,.022], locks, target, allowance, ['ErrorAbsolute', 'LockBorder']);
    const retain = new Set();
    for (let i = 0; i < cut.length; i += 3) {
      const x = cut[i], y = cut[i+1], z = cut[i+2];
      a.fromArray(vertices,3*x);
      b.fromArray(vertices,3*y).sub(a);
      c.fromArray(vertices,3*z).sub(a);
      n.fromArray(normals,3*x).add(v.fromArray(normals,3*y)).add(v.fromArray(normals,3*z));
      const edge = Math.sqrt(Math.max(b.lengthSq(), c.lengthSq(), b.distanceToSquared(c)));
      const cross = b.cross(c);
      if (cross.dot(n.normalize()) <= Math.max(cross.length() * .12, edge * interval)) {
        retain.add(x).add(y).add(z);
      }
    }
    if (!retain.size) return cut;
    // If a neighbouring collapse recreates a fold, protect two rings.
    for (let ring = 0; ring < (pass ? 2 : 1); ring++) {
      const zone = new Set(retain);
      for (let i = 0; i < ids.length; i += 3) {
        const x = ids[i], y = ids[i+1], z = ids[i+2];
        if (zone.has(x) || zone.has(y) || zone.has(z)) retain.add(x).add(y).add(z);
      }
    }
    for (const vertex of retain) locks[vertex] = 1;
  }
  return ids;
}

for (const mesh of doc.meshes) {
  const distance = range.get(mesh);
  if (distance === undefined) continue;
  for (const p of mesh.primitives) {
    // Snowfields consist of adjoining survey tiles. Retain every boundary
    // point and preserve normals at wind lips. These tolerances are metres,
    // independent of the glTF node's local scale. Never decimate another
    // material merely because it is white or has the same name.
    if (doc.materials[p.material].extras?.locusFirn) {
      const vertices = block(p.attributes.POSITION);
      const normals = block(p.attributes.NORMAL);
      const ids = Uint32Array.from(block(p.indices));
      const allowance = (.009 + Math.min(distance, 145) * .00085) / scale.get(mesh);
      const target = 3 * Math.floor(ids.length * .19 / 3);
      const cut = reduceFirn(ids, vertices, normals, target, allowance);
      if (cut.length && cut.length < ids.length) replaceIndices(p, cut);
      continue;
    }
    if (distance <= 22) continue;
    if (!/^Mat_(Cutout_Wood_|Wood_bark|Wood_silver)/.test(doc.materials[p.material].name)) continue;
    const vertices = block(p.attributes.POSITION), uv = block(p.attributes.TEXCOORD_0);
    const amount = Math.min(1, (distance - 22) / 24);
    const allowance = (.00047 + .0021 * amount) * Math.min(distance, 95) / scale.get(mesh);
    const uvWeight = .35 - .17 * amount;
    const ids = Uint32Array.from(block(p.indices));
    const target = 3 * Math.floor(ids.length * (.5 - .25 * amount) / 3);
    const [cut] = MeshoptSimplifier.simplifyWithAttributes(
      ids, vertices, 3, uv, 2, [uvWeight, uvWeight], null, target, allowance, ['ErrorAbsolute'],
    );
    if (cut.length && cut.length < ids.length) replaceIndices(p, cut);
  }
}
doc.buffers[0].byteLength = newSize;
const references = Buffer.alloc(8);
references.writeUInt32LE(newSize, 0);
references.write('BIN\0', 4);
const header = Buffer.from(JSON.stringify(doc));
const padded = (header.length + 3) & ~3;
const result = Buffer.concat([buf.subarray(0, 20), header, Buffer.alloc(padded - header.length, 32),
  references, ...chunks]);
result.writeUInt32LE(result.length, 8);
result.writeUInt32LE(padded, 12);
writeFileSync(path, result);
console.log(decimated);
