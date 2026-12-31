"""Calibrated moving parts for the web journey.

The cab was published with all iron parts in one mesh. The speed needle
is a separate solid, with a static, printed dial behind it. Measure once
against the reviewed source revision. Export a pivot and a data binding,
never search by object name or inspect triangle positions at run time.
"""
import math
import struct

from usd_motion import MotionGLB

# Mesh-local metres, surface normal towards the driver. The face sweeps
# clockwise from -135 to +135 degrees for 0–100 km/h.
CAB_DIALS = {
    "57ebe0f99a87786946118bda66d75e6b3177280f272aff67240873228be9c1ee": {
        "headlamp": {"origin": [4.428, .2, 0], "axis": [1, 0, 0]},
        "console": {"saucer": [144.596, 592.830], "samplesPerMetre": 77.90},
        "surface": "Car_iron", "center": [3.99751, -0.165, -0.752505],
        "axis": [-0.813, 0, -0.582], "radius": .06,
        "sill": {"header": "Car_ivory", "top": 2.07, "low": .505, "inset": -.014},
        "restAngle": -47.52, "startAngle": -135, "degreesPerKmh": 2.7,
    }
}


def clear_saucer_footprint(radiance, chart):
    """Reconstruct lamplight on the exposed wood after moving the cup.

    Lightmap axes are X and Z at 77.9 samples/metre. The saucer used to
    overhang the desk, so its shadow reaches the edge of this UV island.
    Integrate along the grain on the lit side, in linear light. The new
    footprint comes from the full-resolution visibility bake.
    """
    if radiance.mode != "RGB" or radiance.size != (2048, 2048):
        raise ValueError("Unexpected console radiance grid")
    u, v = chart["saucer"]
    density = chart["samplesPerMetre"]
    field = radiance.load()
    linear = [(c / 255 / 12.92 if c <= 10 else ((c / 255 + .055) / 1.055) ** 2.4)
              for c in range(256)]

    def encode(x):
        return round(255 * (x * 12.92 if x < .0031308 else 1.055 * x ** (1 / 2.4) - .055))

    for j in range(int(v) - 9, int(v) + 10):
        # Top edge of the curved console, including its bake gutter.
        dv = j + .5 - v
        rim = u + .54 * dv + .008 * dv * dv
        for i in range(math.floor(rim - 3), int(u) + 10):
            distance = math.hypot(i + .5 - u, dv) / density
            t = max(0., min(1., (.117 - distance) / .056))
            if t > 0:
                weight = t * t * (3 - 2 * t)
                center = max(round(u) + 7, i + 9)
                samples = [field[center + k, j] for k in (-1, 0, 1)]
                field[i, j] = tuple(
                    encode(max(linear[old], linear[old] * (1 - weight) + weight *
                               sum(linear[s[channel]] for s in samples) / len(samples)))
                    for channel, old in enumerate(field[i, j]))


def split_dial(glb, dial):
    doc, nodes, data = glb.doc, glb.nodes, glb.buffer
    carrier = next(n for n in nodes if n.get("name") == dial["surface"])
    mesh = doc["meshes"][carrier["mesh"]]
    (part,) = mesh["primitives"]
    pos = doc["accessors"][part["attributes"]["POSITION"]]
    indices = doc["accessors"][part["indices"]]
    pv = doc["bufferViews"][pos["bufferView"]]
    iv = doc["bufferViews"][indices["bufferView"]]
    if (pos["type"] != "VEC3" or pos["componentType"] != 5126 or indices["count"] % 3 or
            part.get("mode", 4) != 4 or iv.get("byteStride")):
        raise ValueError("Unsupported instrument topology")
    rest, hand = [], []
    center = dial["center"]
    radius = dial["radius"]
    offset = pv.get("byteOffset", 0) + pos.get("byteOffset", 0)
    points = set()
    for i in range(pos["count"]):
        pt = struct.unpack_from("<3f", data, offset + i * pv.get("byteStride", 12))
        if math.dist(pt, center) < radius:
            points.add(i)

    dtype = {5121: "B", 5123: "H", 5125: "I"}[indices["componentType"]]
    offset = iv.get("byteOffset", 0) + indices.get("byteOffset", 0)
    fmt = "<%d%s" % (indices["count"], dtype)
    faces = struct.unpack_from(fmt, data, offset)
    for i in range(0, len(faces), 3):
        face = faces[i:i + 3]
        count = sum(k in points for k in face)
        if count not in (0, 3):
            raise ValueError("Instrument boundary cuts through a solid")
        (hand if count else rest).extend(face)
    if not hand or not rest:
        raise ValueError("Unresolved instrument calibration")
    # Reuse both buffers and the original material, preserving the normals,
    # texture coordinates and appearance of the printed dial and needle.
    struct.pack_into(fmt, data, offset, *rest, *hand)
    indices.update(count=len(rest), min=[min(rest)], max=[max(rest)])
    doc["accessors"].append(dict(indices, count=len(hand), min=[min(hand)], max=[max(hand)],
                                 byteOffset=indices.get("byteOffset", 0) + len(rest)*struct.calcsize(dtype)))
    doc["meshes"].append({"primitives": [dict(part, indices=len(doc["accessors"])-1)]})
    pivot = len(nodes)
    carrier.setdefault("children", []).append(pivot)
    nodes.append({
        "name": "Speedometer", "translation": center, "children": [pivot+1],
        "extras": {"locusSpeedometer": {
            "axis": dial["axis"],
            "zero": math.radians(dial["restAngle"] - dial["startAngle"]),
            "radiansPerKmh": -math.radians(dial["degreesPerKmh"]),
        }},
    })
    nodes.append({"name": "Pointer", "translation": [-x for x in center], "mesh": len(doc["meshes"])-1})


def weather_windows(glb, sill):
    """Extrude a continuous, normally invisible rain surface between the
    two matching bands around the carriage. UVs encode arc length in metres.
    Read the actual lower ring of the header in its mesh frame (+Z points down before the root rotation).
    """
    doc, nodes = glb.doc, glb.nodes
    frame = next(i for i, n in enumerate(nodes) if n.get("name") == sill["header"])
    parent = next(n for n in nodes if frame in n.get("children", []))
    prim = doc["meshes"][nodes[frame]["mesh"]]["primitives"][0]
    acc = doc["accessors"][prim["attributes"]["POSITION"]]
    view = doc["bufferViews"][acc["bufferView"]]
    if (acc["type"], acc["componentType"]) != ("VEC3", 5126):
        raise ValueError("Unexpected sill position format")
    start = view.get("byteOffset", 0) + acc.get("byteOffset", 0)
    band = set()
    for i in range(acc["count"]):
        x, y, z = struct.unpack_from("<3f", glb.buffer, start+i*view.get("byteStride", 12))
        if abs(-z-sill["top"]) < .002:
            band.add((round(x, 4), round(y, 4)))
    # Drop inner returns and intermediate coplanar points. Retain the
    # author's segmented curve, not a rectangular box around the windows.
    def hull_side(points):
        ring = []
        for p in points:
            while len(ring) > 1:
                a, b = ring[-2:]
                if (b[0]-a[0])*(p[1]-a[1]) > (p[0]-a[0])*(b[1]-a[1]) + 1e-6:
                    break
                ring.pop()
            ring.append(p)
        return ring[:-1]

    ring = hull_side(sorted(band)) + hull_side(sorted(band, reverse=True))
    if len(ring) < 64:
        raise ValueError("Incomplete carriage window ring")
    # Signed offset relative to the header. The carriage has a 12 mm outer
    # lip plus 2 mm of clearance. Keep droplets behind the brass even at
    # grazing angles. Normals always face the cabin.
    path = []
    for i, p in enumerate(ring):
        a, b = ring[i-1], ring[(i+1) % len(ring)]
        def inward(u, v):
            length = math.dist(u, v)
            return ((u[1]-v[1])/length, (v[0]-u[0])/length)
        l, r = inward(a, p), inward(p, b)
        nx, ny = l[0]+r[0], l[1]+r[1]
        d = math.hypot(nx, ny)
        normal = (nx/d, ny/d, 0)
        path.append(((p[0]+sill["inset"]*normal[0], p[1]+sill["inset"]*normal[1]), normal))

    points, normals, uv = [], [], []
    length = 0
    for i, (p, n) in enumerate(path):
        q, m = path[(i+1) % len(path)]
        end = length + math.dist(p, q)
        for corner in (0, 2, 1, 2, 3, 1):
            xy, normal, u = (p, n, length) if corner < 2 else (q, m, end)
            h = sill["top"] if corner % 2 else sill["low"]
            points.append((*xy, -h))
            normals.append(normal)
            uv.append((u, h))
        length = end
    pos = glb.add_accessor(points, 3)
    doc["accessors"][pos].update(min=list(map(min, zip(*points))), max=list(map(max, zip(*points))))
    material = {"name": "Clear window film", "alphaMode": "BLEND",
                "pbrMetallicRoughness": {"baseColorFactor": [1, 1, 1, 0],
                                         "roughnessFactor": .045, "metallicFactor": 0},
                "extras": {"locusArchitecturalGlass": True, "locusRainPath": True}}
    doc["materials"].append(material)
    doc["meshes"].append({"primitives": [{
        "material": len(doc["materials"])-1,
        "attributes": {"POSITION": pos, "NORMAL": glb.add_accessor(normals, 3),
                       "TEXCOORD_0": glb.add_accessor(uv, 2)}
    }]})
    parent["children"].append(len(nodes))
    nodes.append({"name": "ClearWindowFilm", "mesh": len(doc["meshes"])-1})


def light_tables(glb):
    # The merged porcelain, celadon and blossom meshes do not participate
    # in the radiance bake. Bind them to the actual four shades in the
    # glTF mesh frame, with no extra scene lights or full-room shader cost.
    objects = {n.get("name"): n for n in glb.doc["nodes"]}
    shades = objects["Car_shade"]
    mesh = glb.doc["meshes"][shades["mesh"]]
    primitive = mesh["primitives"][0]
    position = glb.doc["accessors"][primitive["attributes"]["POSITION"]]
    lo, hi = position["min"], position["max"]
    if position["count"] != 988 or not .085 < hi[2]-lo[2] < .09:
        raise ValueError("Unexpected lamp shade geometry")
    lights = [[x, y, (lo[2]+hi[2])*.5] for x in (lo[0]+.066, hi[0]-.066)
              for y in (lo[1]+.066, hi[1]-.066)]
    for item in ("Car_china", "Car_celadon", "Car_petal"):
        objects[item].setdefault("extras", {})["locusLocalLamps"] = {
            "circuit": "tables", "points": lights,
        }
    shades.setdefault("extras", {})["locusSilk"] = {
        "points": lights, "height": hi[2]-lo[2],
    }


def orient_fittings(glb):
    # Audited surfaces on this source revision. Some other apparent solids
    # (in particular the brass trim, porcelain and the etched transom) are
    # sheets whose reverse is visible through a window or from the aisle.
    finishes = {"M_moquette", "M_celadon", "M_walnut", "M_opal", "Rose",
                "Twill", "Bottle green braid"}
    opaque = [mat for mat in glb.doc["materials"] if mat.get("name") in finishes
              and mat.get("alphaMode", "OPAQUE") == "OPAQUE"]
    if len(opaque) != len(finishes) or {m["name"] for m in opaque} != finishes:
        raise ValueError("Unexpected carriage fittings")
    for mat in opaque:
        mat["doubleSided"] = False
        mat.setdefault("extras", {})["locusTwoSidedShadow"] = True


def instrument_room(path, source_hash):
    dial = CAB_DIALS.get(source_hash)
    if not dial:
        return False
    glb = MotionGLB(path)
    split_dial(glb, dial)
    weather_windows(glb, dial["sill"])
    light_tables(glb)
    orient_fittings(glb)
    glb.save()
    return True


# Only these original meshes are wood fuel. Other burners are gas or
# decorative flame tables, and all ember beds have their own state.
FIREWOOD = {
    "2c5612a0d9552ab77ec7bc2eb25ab9ab66e0b1a6a0d93729169d9ca3d8120a46":
        ("MAT_Hearth_Charred_Wood", "hearth-fire"),
    "0ec657a3e7c4e80e30d9614a1f27bdffe7a8f83e0b24681df7755471c213a3a2":
        ("MAT_Fire_Log_Charred", "fireplace-fire"),
    "407a2b62a47ff0d0414e2ca1196d09ae30ea60dd0b2bc6f1ea1d9c03dd8adb12":
        ("MAT_Charred_Log_Proto", "hearth"),
    "f2e4deda87b98ecbff196b62def66594488f3b45c3e8d2708c14bd1f19ebb2c1":
        ("MAT_Charred_Log", "fireplace-fire"),
}


def bind_firewood(path, source_hash, effects):
    binding = FIREWOOD.get(source_hash)
    if binding is None:
        return False
    name, fire_id = binding
    glb = MotionGLB(path)
    fuels = [m for m in glb.doc["materials"] if m.get("name") == name]
    if len(fuels) != 1 or not any(e["id"] == fire_id and e["preset"] == "fire" for e in effects):
        raise ValueError("Reviewed fuel binding does not match burner or material")
    fuels[0].setdefault("extras", {})["locusCharredFuel"] = fire_id
    glb.save()
    return True


# The approved panorama on this route has an uninterrupted painted sea
# horizon. The sun and moon are not baked in. Keep the illustrated sky by
# day and expose the astronomical layer above its clouds after dark.
PAINTED_COAST = "b16c27dfdb4abbd11447478012ba8a04639b9c34d792b75f59521c8d93db651b"


def journey_sky(env):
    if env.get("sunPath") or not env.get("directSun", {}).get("enabled"):
        raise ValueError("Unexpected direct lighting on the reviewed route")
    env["sunPath"] = {
        "startHour": 8.6, "maxElevationDegrees": 32,
        "peakIlluminanceLux": env["directSun"]["illuminanceLux"],
        "nightIlluminanceLux": 0,
        "daySky": {"haze": .25}, "disc": {"angularSizeDegrees": .85},
        "panoramaGrade": {"stops": [
            {"elevationDegrees": -13, "color": [.024, .040, .083]},
            {"elevationDegrees": -6, "color": [.21, .189, .287]},
            {"elevationDegrees": .1, "color": [.93, .525, .36]},
            {"elevationDegrees": 10, "color": [1.06, .885, .755]},
            {"elevationDegrees": 26, "color": [1, 1, 1]},
        ]},
    }
    return {"paintedHorizon": True, "stars": {"brightness": .91, "twinkle": .63}}


def mark_illuminated_panels(path):
    # Only these charts contain illuminated doors, lamps or window panes.
    # Exclude signage, painted trim, flower cards and crossing stripes.
    panels = {"station_0", "hermit_0", "lamp_0", "stop_0", "stilts_0", "shrine_0"}
    panels.update("house%d_5" % i for i in range(1, 7))
    surfaces = {
        "lighthouse_10": ("locusLens", [3.5, 0, -21.2]),
        "Caustics": ("locusCausticWidth", 48),
    }
    glb = MotionGLB(path)
    for mat in glb.doc["materials"]:
        if mat.get("name") in surfaces and "emissiveTexture" in mat:
            key, value = surfaces.pop(mat["name"])
            mat.setdefault("extras", {})[key] = value
        if mat.get("name") in panels and "emissiveTexture" in mat:
            mat.setdefault("extras", {})["locusWindowLight"] = True
            panels.remove(mat["name"])
    if panels or surfaces:
        raise ValueError("Incomplete coastal calibration: " + str(sorted(panels | set(surfaces))))
    glb.save()
