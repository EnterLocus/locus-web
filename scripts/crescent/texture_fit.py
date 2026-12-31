"""Adapt authored USD opacity and texel footprint to a single Web mesh."""
from __future__ import annotations
import io
import json
from pathlib import Path
import struct

from PIL import Image


# The central sand, new cutout needles and principal logs stay full size.
# The gravel ribbon is a short transition seen at a grazing angle.
LIMITS = {
    "tex_grass_berm_detail_albedo": (1536, 68),
    "tex_forest_upland_baked_albedo": (1024, 62),
    "tex_gravel_strip_albedo": (1024, 65),
    "tex_beach_albedo": (2048, 69),
    "tex_gravel_albedo": (1536, 67),
    "tex_gravel_strip_normal": (512, 68),
    "tex_gravel_normal": (640, 68),
    "tex_beach_normal": (768, 68),
    "basalt_n": (512,66), "silver_cedar_n":(512,65),
    "mat_coastal_snag_bark-normal":(256,67),
    "wood_stone_granite_n":(512,67), "wood_talus_granite_n":(512,67),
    "wood_log_peat_n":(512,67), "wood_berry":(640,74),
    "wood_fern":(768,74),
}
OPACITY = {"Mat_Forest_Blend": "forest", "Mat_Grass_Blend": "grass", "Mat_Gravel_Blend": "gravel"}


def encode(raster, quality):
    buf = io.BytesIO()
    raster.save(buf, 'WEBP', quality=quality, method=4)
    return buf.getvalue()


def adapt(glb: Path, textures: Path):
    raw = glb.read_bytes()
    length = struct.unpack_from("<I", raw, 12)[0]
    doc = json.loads(raw[20:20+length])
    views = doc["bufferViews"]
    data = memoryview(raw)[28+length:]
    chunks = [data[v.get("byteOffset", 0):v.get("byteOffset", 0)+v["byteLength"]] for v in views]
    originals = {f.stem: f for f in textures.iterdir()}
    for image in doc["images"]:
        name = image["name"]
        if name in LIMITS:
            width, quality = LIMITS[name]
            # Read the licensed original albedo directly. The normal map
            # needs Blender's tangent convention from the glTF exporter.
            view = image["bufferView"]
            src = originals[name] if "albedo" in name else io.BytesIO(chunks[view])
            with Image.open(src) as raster:
                raster.thumbnail((width, width), Image.Resampling.LANCZOS)
                chunks[view] = encode(raster, quality)
    # A separate scalar opacity node in USD Preview Surface exports as
    # transmission (glass) on this Blender version. All three fades share st
    # between color and opacity. Use RGBA, preserving opaque material users.
    fades = set()
    for mat in doc["materials"]:
        tint = {
            "Mat_Beach": [.735,.65,.545,1.],
            "Mat_Gravel": [.678,.493,.309,1.],
            "Mat_Gravel_Blend": [.678,.493,.309,1.],
            "Mat_Grass": [.76,.79,.68,1.],
            "Mat_Grass_Blend": [.76,.79,.68,1.],
        }.get(mat["name"])
        if tint:
            mat["pbrMetallicRoughness"]["baseColorFactor"]=tint
        if mat["name"] not in OPACITY:
            continue
        kind = OPACITY[mat["name"]]
        fades.add(kind)
        base = mat["pbrMetallicRoughness"]["baseColorTexture"]
        tex = doc["textures"][base["index"]]
        image = doc["images"][tex["extensions"]["EXT_texture_webp"]["source"]]
        with Image.open(io.BytesIO(chunks[image["bufferView"]])) as src:
            albedo = src.convert('RGBA')
        with Image.open(textures / f"tex_{kind}_blend_opacity.png") as alpha:
            albedo.putalpha(alpha.convert('L').resize(albedo.size, Image.Resampling.BILINEAR))
        chunks.append(encode(albedo, 69))
        views.append({"buffer": 0})
        doc["images"].append({"bufferView": len(views)-1, "mimeType": "image/webp", "name": "fade-" + kind})
        doc["textures"].append({**tex, "extensions": {"EXT_texture_webp": {"source": len(doc["images"]) - 1}}})
        base["index"] = len(doc["textures"]) - 1
        mat.pop("extensions", None)
        mat["alphaMode"] = "BLEND"
    if fades != set(OPACITY.values()):
        raise ValueError(f"Missing coastal transition maps: {fades}")
    blob = bytearray()
    for v, chunk in zip(views, chunks):
        v["byteOffset"] = len(blob)
        v["byteLength"] = len(chunk)
        blob.extend(chunk)
        blob.extend(bytes(-len(blob) % 4))
    doc["buffers"][0]["byteLength"] = len(blob)
    header = json.dumps(doc, separators=(",", ":")).encode()
    header += b' ' * (-len(header) % 4)
    with glb.open('wb') as f:
        f.write(struct.pack("<4sIIII", b'glTF', 2, 28+len(header)+len(blob), len(header), 0x4E4F534A))
        f.write(header)
        f.write(struct.pack("<II", len(blob), 0x004E4942))
        f.write(blob)
