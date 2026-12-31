"""Bake root weights and curved near-field ribbons for reviewed vegetation.

The original USD carries two faces per blade (a quad and a triangular tip)
with split normals and an albedo palette. Recover each stem before meshopt
can reorder the triangles. Keep the source root, height, width and tip.
Non-blades on the same palette have neutral white vertex colours.
"""

from collections import defaultdict
import math
import struct

from usd_motion import MotionGLB


FESCUE = {"e15ce497201f8778d242120ba28bc974562bf54e325eed06ef644d5f56d95a27": "Blade_Fescue"}


def _rows(glb, accessor):
    a = glb.doc["accessors"][accessor]
    view = glb.doc["bufferViews"][a["bufferView"]]
    fmt = {5126: "f", 5125: "I", 5123: "H", 5121: "B"}[a["componentType"]]
    n = {"SCALAR": 1, "VEC2": 2, "VEC3": 3}[a["type"]]
    start = view.get("byteOffset", 0) + a.get("byteOffset", 0)
    if view.get("byteStride", n*struct.calcsize(fmt)) != n*struct.calcsize(fmt):
        raise ValueError("Unexpected interleaved stem data")
    flat = struct.unpack_from("<%d%s" % (n*a["count"], fmt), glb.buffer, start)
    return list(zip(*[iter(flat)]*n)) if n > 1 else flat


def islands(points, indices):
    # Weld only for finding connected strips. Unrelated faces sharing the
    # material keep their original per-corner data.
    parent = list(range(len(points)))
    seen = {}

    def find(j):
        while parent[j] != j:
            parent[j] = parent[parent[j]]
            j = parent[j]
        return j

    for j, point in enumerate(points):
        parent[j] = seen.setdefault(point, j)
    for j in range(0, len(indices), 3):
        a, b, c = indices[j:j+3]
        parent[find(a)] = parent[find(b)] = find(c)
    groups = defaultdict(list)
    for i in indices:
        groups[find(i)].append(i)
    return groups.values()


def ribbon(points, steps):
    """Return (point, colour) pairs and triangle indices from root to tip."""
    a, b, l, r, tip = points
    x, y, z = (a[k]+b[k] for k in range(3))
    x, y, z = x*.5, y*.5, z*.5
    h = tip[1]-y
    seed = math.sin(x*47.31 + y*91.203 + z*52.97)*541.29 % 1
    # Interpolate the original joint with a quadratic centreline. The
    # joint is about two thirds up the blade, before the tip curls over.
    mid = tuple(.5*(l[k]+r[k]) for k in range(3))
    root = (x, y, z)
    ctrl = tuple((9*mid[k]-root[k]-4*tip[k])*.25 for k in range(3))
    vertices, faces = [], []
    for j in range(steps + 1):
        t = j / steps
        c = tuple(root[k]*(1-t)**2 + 2*t*(1-t)*ctrl[k] + t*t*tip[k] for k in range(3))
        # RGB doubles as an ambient gradient for offline/ordinary glTF
        # readers. Green carries height, blue carries flexibility.
        color = (.51 + .48*seed, .5 + .5*t, .46 + .42*min(1.,h/.21))
        if j == steps:
            vertices.append((tip, color))
            faces.extend((2*j-2, 2*j-1, 2*j))
        else:
            width = .5*(1.-t*t)
            for side in (-width, width):
                vertices.append((tuple(c[k]+side*(b[k]-a[k]) for k in range(3)),color))
            if j:
                faces.extend((2*j-2, 2*j-1, 2*j+1, 2*j-2, 2*j+1, 2*j))
    return vertices, faces


def tiller(points, angle, length, tilt):
    """A short fresh blade growing from the same basal sheath."""
    p, q = points[:2]
    root = tuple((p[i]+q[i])*.5 for i in range(3))
    x, y, z = root
    # The second shoot fans out in the plane of growth. Cross-wind
    # variation comes from an independent, stable rotation per blade.
    dx, dz = math.cos(angle), math.sin(angle)
    ox, oz = -dz*.0023, dx*.0023
    mid = .26*tilt*length
    tip = tilt*length
    return [(x+ox,y,z+oz), (x-ox,y,z-oz),
            (x+ox+mid*dx,y+length*.68,z+oz+mid*dz), (x-ox+mid*dx,y+length*.68,z-oz+mid*dz),
            (x+tip*dx,y+length,z+tip*dz)]


def _finish_primitive(glb, part, offset):
    attributes = part["attributes"]
    if set(attributes) != {"POSITION", "NORMAL", "TEXCOORD_0"} or part.get("mode", 4) != 4:
        raise ValueError("Unexpected grass vertex format")
    xyz, norm, uv = [_rows(glb, attributes[k]) for k in ("POSITION", "NORMAL", "TEXCOORD_0")]
    index = _rows(glb, part["indices"])
    pos, norms, uvs, colours, indices = [], [], [], [], []
    count = 0
    for group in islands(xyz, index):
        pts = sorted({xyz[i] for i in group}, key=lambda v:(v[1],v[0],v[2]))
        if (len(group) == 9 and len(pts) == 5 and pts[0][1] == pts[1][1] and
                pts[2][1] == pts[3][1] and pts[4][1] > pts[2][1] > pts[1][1]):
            dist = math.hypot(pts[0][0]+offset[0], pts[0][2]+offset[2])
            first = min(group, key=lambda i:xyz[i][1])

            def append_stem(controls, steps):
                out, faces = ribbon(controls, steps)
                base = len(pos)
                indices.extend(base+i for i in faces)
                for p, c in out:
                    pos.append(p)
                    colours.append(c)
                    norms.append(norm[first])
                    uvs.append(uv[first])

            append_stem(pts, 4 if dist < 11 else 3 if dist < 19 else 2)
            if dist < 19:
                x, y, z = pts[0]
                h = pts[-1][1]-y
                seed = math.sin(x*57.19 - z*31.79 + y*17.91)*193.61 % 1
                if seed > max(0.,(dist-10)/9.):
                    append_stem(tiller(pts, 35*seed, h*(.45+.18*seed), .68+.83*seed), 2)
                if seed < .75*(1.-dist/16):
                    append_stem(tiller(pts, 35*seed+2.6, h*(.64+.19*seed), .84-seed*.68), 2)
            count += 1
        else:
            remap = {}
            for i in group:
                if i not in remap:
                    remap[i] = len(pos)
                    pos.append(xyz[i])
                    colours.append((1.,1.,1.))
                    norms.append(norm[i])
                    uvs.append(uv[i])
                indices.append(remap[i])
    if not count:
        return 0
    attributes["POSITION"] = glb.add_accessor(pos, 3)
    glb.doc["accessors"][-1].update(min=list(map(min, zip(*pos))), max=list(map(max, zip(*pos))))
    attributes["NORMAL"] = glb.add_accessor(norms, 3)
    attributes["TEXCOORD_0"] = glb.add_accessor(uvs, 2)
    attributes["COLOR_0"] = glb.add_accessor(colours, 3)
    start = len(glb.buffer)
    glb.buffer.extend(struct.pack("<%dI" % len(indices), *indices))
    views = glb.doc["bufferViews"]
    views.append(dict(buffer=0, byteOffset=start, byteLength=4*len(indices)))
    part["indices"] = len(glb.doc["accessors"])
    glb.doc["accessors"].append(dict(bufferView=len(views)-1, componentType=5125,
                                     count=len(indices), type="SCALAR"))
    return count


def prepare_grass(path, digest):
    """Instrument a surveyed material. Run before removing unused data with gltfpack."""
    if digest not in FESCUE:
        return 0
    glb = MotionGLB(path)
    doc = glb.doc
    material = next(i for i, mat in enumerate(doc["materials"]) if mat["name"] == FESCUE[digest])
    locations = {glb.nodes[i]["mesh"]:n.get("translation", [0,0,0]) for n in glb.nodes
                 for i in n.get("children", []) if "mesh" in glb.nodes[i]}
    count = 0
    for i, mesh in enumerate(doc["meshes"]):
        for part in mesh["primitives"]:
            if part.get("material") == material:
                count += _finish_primitive(glb, part, locations[i])
    if not count:
        raise ValueError("No rooted blades in reviewed grass")
    doc["materials"][material].setdefault("extras", {})["locusGrass"] = True
    # The eight near-field ground materials share one base-colour map.
    # The web viewer uses these UVs to colour shorter, procedural blades.
    sod = [m for m in doc["materials"] if m["name"] in {"Alpine_Turf_%d" % k for k in range(8)}]
    if len(sod) != 8:
        raise ValueError("Unexpected near turf palette")
    for m in sod:
        m.setdefault("extras", {})["locusSward"] = True
    glb.save()
    return count
