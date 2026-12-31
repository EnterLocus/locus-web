"""Preserve authored subtree motion across the Blender USD -> glTF bridge.

USD's transform cache constraints do not appear in Blender's actions. Sample
the ordered ops in the source stage instead of baking the entire scene per
frame. Keep each sparse time line, including its end key and metres/seconds.
"""
import json
import math
import pathlib
import re
import struct


class MotionGLB:
    def __init__(self, path):
        self.path = pathlib.Path(path)
        data = self.path.read_bytes()
        magic, version, size, n, kind = struct.unpack_from('<4sIII4s', data)
        if (magic, version, size, kind) != (b'glTF', 2, len(data), b'JSON'):
            raise ValueError('Expected a glTF 2.0 binary')
        self.doc = json.loads(data[20:20 + n])
        self.buffer = bytearray(data[28 + n:])
        self.nodes = self.doc['nodes']
        self.times = {}

    def add_accessor(self, rows, size):
        data = [item for row in rows for item in row]
        start = len(self.buffer)
        self.buffer.extend(struct.pack('<%df' % len(data), *data))
        views = self.doc.setdefault('bufferViews', [])
        views.append(dict(buffer=0, byteOffset=start, byteLength=len(data) * 4))
        acc = self.doc.setdefault('accessors', [])
        acc.append(dict(bufferView=len(views)-1, componentType=5126, count=len(rows),
                        type={1: 'SCALAR', 2: 'VEC2', 3: 'VEC3', 4: 'VEC4'}[size]))
        if size == 1:
            acc[-1].update(min=[data[0]], max=[data[-1]])
        return len(acc) - 1

    def add_curve(self, clip, index, prop, times, values):
        if not any(abs(a-b) > 1e-6 for v in values[1:] for a, b in zip(values[0], v)):
            return
        if times not in self.times:
            self.times[times] = self.add_accessor([(t,) for t in times], 1)
        output = self.add_accessor(values, len(values[0]))
        samples = clip['samplers']
        clip['channels'].append(dict(sampler=len(samples), target=dict(node=index, path=prop)))
        samples.append(dict(input=self.times[times], interpolation='LINEAR', output=output))

    def save(self):
        self.doc['buffers'][0]['byteLength'] = len(self.buffer)
        desc = json.dumps(self.doc, separators=(',', ':')).encode('utf8')
        desc += b' ' * (-len(desc) % 4)
        header = struct.pack('<4sIII4s', b'glTF', 2, 28 + len(desc) + len(self.buffer), len(desc), b'JSON')
        self.path.write_bytes(header + desc + struct.pack('<I4s', len(self.buffer), b'BIN\0') + self.buffer)

    def resolve(self, prim, parent, reattach):
        """Match siblings, not just names. A seabird's WingL is local to that bird.

        Blender drops untyped USD scopes. Their *children* end up at scene
        root in parent space. Reattach them under the nearest exported parent,
        otherwise repeated scenery stays at the start while the track moves.
        """
        roots = self.doc['scenes'][self.doc.get('scene', 0)]['nodes']
        children = self.nodes[parent].get('children', []) if parent is not None else roots
        name = prim.GetName()
        def find(indices):
            names = [(i, self.nodes[i].get('name', '')) for i in indices]
            for i, value in names:
                if value == name:
                    return i
            matches = [i for i, value in names if re.sub(r'\.\d{3,}$', '', value) == name]
            return matches[0] if len(matches) == 1 else None
        index = find(children)
        if index is None and reattach and parent is not None:
            index = find(roots)
            if index is not None and index != parent:
                roots.remove(index)
                self.nodes[parent].setdefault('children', []).append(index)
        return index


def add_subtree_clips(usd_path, glb_path, animations):
    """Runs inside Blender, using its bundled OpenUSD and mathutils."""
    glb = MotionGLB(glb_path)
    native = glb.doc.setdefault('animations', [])
    if not animations or native:
        return [c['name'] for c in native]
    from pxr import Usd, UsdGeom
    from mathutils import Matrix

    stage = Usd.Stage.Open(str(usd_path))
    begin, end, rate = stage.GetStartTimeCode(), stage.GetEndTimeCode(), stage.GetTimeCodesPerSecond()
    if not (end > begin and rate > 0):
        return []
    # Blender applies the stage's up-axis on the root. glTF conjugates each
    # internal *local* matrix from Z-up into Y-up (unlike world anchor poses).
    basis = Matrix.Rotation(-math.pi / 2, 4, 'X')
    basis_inv = basis.transposed()
    declarations = {a['entityName']: a for a in animations}
    def walk(prim, parent, clip):
        # Skip materials and shader inputs even if their leaf names coincide
        # with a mesh. Only repair missing parents in an animated subtree.
        if prim.GetTypeName() and not UsdGeom.Imageable(prim):
            return
        decl = declarations.get(prim.GetName())
        index = glb.resolve(prim, parent, bool(UsdGeom.Xformable(prim)) and
                            (clip is not None or decl is not None))
        if decl:
            clip = dict(name=decl['id'], channels=[], samplers=[])
            native.append(clip)
        xf = UsdGeom.Xformable(prim)
        if clip is not None and xf and xf.TransformMightBeTimeVarying():
            if index is None:
                raise ValueError('Missing animated node ' + str(prim.GetPath()))
            keys = set(k for k in xf.GetTimeSamples() if begin <= k <= end) | {begin, end}
            # Preserve full revolutions encoded as two Euler angles. A direct
            # quaternion slerp between the endpoints would leave a rotor still.
            for op in xf.GetOrderedXformOps():
                if not op.GetOpName().startswith('xformOp:rotate'):
                    continue
                ts = op.GetTimeSamples()
                for t, u in zip(ts, ts[1:]):
                    a, b = op.Get(t), op.Get(u)
                    span = abs(b-a) if isinstance(a, (int, float)) else max(abs(x-y) for x,y in zip(a,b))
                    steps = min(1024, math.ceil(span / 90))
                    if steps > 1:
                        keys.update(t+(u-t)*k/steps for k in range(1,steps) if begin < t+(u-t)*k/steps < end)
            keys = sorted(keys)
            times = tuple((k-begin)/rate for k in keys)
            pos, rot, scale = [], [], []
            for t in keys:
                local = Matrix(xf.GetLocalTransformation(t)).transposed()
                mat = basis @ local @ basis_inv
                p, q, s = mat.decompose()
                r = [q.x, q.y, q.z, q.w]
                if rot and sum(x*y for x,y in zip(rot[-1],r)) < 0:
                    r = [-x for x in r]
                pos.append(list(p))
                rot.append(r)
                scale.append(list(s))
            glb.add_curve(clip, index, 'translation', times, pos)
            glb.add_curve(clip, index, 'rotation', times, rot)
            glb.add_curve(clip, index, 'scale', times, scale)
        for child in prim.GetChildren():
            walk(child, index if index is not None else parent, clip)

    for prim in stage.GetPseudoRoot().GetChildren():
        walk(prim, None, None)
    glb.doc['animations'] = [c for c in native if c['channels']]
    if glb.doc['animations']:
        glb.save()
    return [c['name'] for c in glb.doc['animations']]
