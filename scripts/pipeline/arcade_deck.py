"""Keep the marble paving continuous across surveyed architectural sections.

The four templates of this published build have 3 mm clearance at either
end. At a grazing angle the sky shows through these expansion joints.
Close only the leading edge, in template coordinates. The unmodified Room
continues to own the seat, step and lighting survey.
"""
import struct

from usd_motion import MotionGLB

FOUR_TIERS = "b91788707fa4f04713911238238be5410b30f42f051ae88b064d8e6b07d350ad"


def join_deck(model, tier):
    glb = MotionGLB(model)
    doc = glb.doc
    (material,) = [i for i, m in enumerate(doc["materials"])
                   if m["name"].split("__")[0] == "MAT_Jade_Floor"]
    positions = {prim["attributes"]["POSITION"] for mesh in doc["meshes"]
                 for prim in mesh["primitives"] if prim.get("material") == material}
    joints = 0
    for index in positions:
        accessor = doc["accessors"][index]
        if accessor["componentType"] != 5126 or accessor["type"] != "VEC3":
            raise ValueError("Expected XYZ float paving")
        view = doc["bufferViews"][accessor["bufferView"]]
        start = view.get("byteOffset", 0) + accessor.get("byteOffset", 0)
        for j in range(accessor["count"]):
            offset = start + j * view.get("byteStride", 12)
            x, = struct.unpack_from("<f", glb.buffer, offset)
            if .0029 < x < .0031:
                struct.pack_into("<f", glb.buffer, offset, -.00305)
                accessor["min"][0] = min(accessor["min"][0], -.00305)
                joints += 1
    if not joints:
        raise ValueError("Missing deck joint")
    # The walkable sections share the base deck's planar map (0.3 repeats
    # per metre). Preserve the intentional scale falloff on the two remote
    # tiers. Balance the brighter solo lantern bake against the adjoining
    # two-circuit bake, measured in linear irradiance on the paving.
    finish = doc["materials"][material]
    # Match the hero deck's mean linear roughness (93/255). The distant
    # survey uses 150/255 to suppress specular aliasing on minute geometry.
    if tier == 0:
        finish["pbrMetallicRoughness"]["roughnessFactor"] = 93 / 150
    extras = finish.setdefault("extras", {})
    if tier < 2:
        extras["locusPlanarXZ"] = [.3, .3, 0, 1]
    extras["locusIndirectGain"] = .78
    glb.save()
