"""Convert a verified Web-specific Place. Does not modify the Gallery eligibility pool."""
from __future__ import annotations

import argparse
import io
import json
from pathlib import Path
import struct
import subprocess
import sys
from zipfile import ZipFile

import numpy as np
from PIL import Image

from build import BASE, HERE, IDENT, LICENSE, RIGHTS, TITLES, VERSION, digest, save

sys.path.insert(0, str(HERE.parent / "pipeline"))
from build_cdn import AssetStore, add_model_transfer, convert_view, glb_header
from filter_catalog import CandidatePackage


def receive_shadow(glb: Path, opacity: bytes):
    """Fold the auxiliary cast-shadow layer into a second snow UV set.

    The reference exporter stores the snow in metres in XY, with Y pointing
    north. After Blender, the same plane is XZ with +Z pointing south.
    Reproduce the three resolutions in the source snowbanks.shadow_uv.
    This avoids a near-coplanar, transmissive draw over almost all the snow.
    """
    data = glb.read_bytes()
    length = struct.unpack_from("<I", data, 12)[0]
    doc = json.loads(data[20:20+length])
    old = memoryview(data)[28+length:]
    blob = bytearray(old)

    def append(payload):
        index = len(doc["bufferViews"])
        doc["bufferViews"].append(dict(buffer=0, byteOffset=len(blob), byteLength=len(payload)))
        blob.extend(payload)
        blob.extend(bytes(-len(blob) % 4))
        return index

    with Image.open(io.BytesIO(opacity)) as src:
        values = np.asarray(src.convert("L"), dtype=np.float32)
    grey = Image.fromarray(np.rint(255.-.65*values).astype("uint8"))
    stream = io.BytesIO()
    grey.save(stream, "WEBP", lossless=True, method=4)
    index = len(doc["images"])
    doc["images"].append(dict(name="Snow wells", mimeType="image/webp", bufferView=append(stream.getvalue())))
    doc["samplers"].append(dict(wrapS=33071, wrapT=33071, minFilter=9987, magFilter=9729))
    doc["textures"].append(dict(sampler=len(doc["samplers"])-1, extensions={"EXT_texture_webp": dict(source=index)}))
    names = [m["name"] for m in doc["materials"]]
    snow = names.index("Mat_snow_alpine")
    shadow = names.index("Mat_CastShadows_Blend")
    mat = doc["materials"][snow]
    mat.pop("extensions", None)
    mat["occlusionTexture"] = dict(index=len(doc["textures"])-1, texCoord=1)
    mat["extras"] = dict(locusFirn=True)
    for item in doc["materials"]:
        # A zero-weight USD clearcoat is otherwise promoted to a more
        # expensive physical shader by both Blender and GLTFLoader.
        ext = item.get("extensions", {})
        if any(k not in {"KHR_materials_clearcoat", "KHR_materials_transmission"} for k in ext):
            raise ValueError("Unexpected material extension")
        if ext.get("KHR_materials_clearcoat", {}).get("clearcoatFactor", 0):
            raise ValueError("Nonzero clearcoat")
        if "KHR_materials_transmission" in ext and item is not doc["materials"][shadow]:
            raise ValueError("Unexpected glass")
        item.pop("extensions", None)
        if (item["name"] in ("Mat_Cutout_Wood_needles", "Mat_Wood_bark") or
                item["name"].startswith("Mat_Cutout_Standee_AlpineRidge_")):
            item["extras"] = dict(locusFrost=True)
    for node in doc["nodes"]:
        if "mesh" not in node:
            continue
        prims = doc["meshes"][node["mesh"]]["primitives"]
        if any(p["material"] == shadow for p in prims):
            if len(prims) != 1:
                raise ValueError("Mixed shadow material")
            del node["mesh"]
            continue
        for prim in prims:
            if prim["material"] != snow or "TEXCOORD_1" in prim["attributes"]:
                continue
            a = doc["accessors"][prim["attributes"]["POSITION"]]
            view = doc["bufferViews"][a["bufferView"]]
            if a["componentType"] != 5126 or view.get("byteStride"):
                raise ValueError("Unexpected snow vertex format")
            points = np.frombuffer(old, "<f4", count=a["count"]*3,
                                   offset=view.get("byteOffset", 0)+a.get("byteOffset", 0)).reshape(-1, 3)
            coord = points[:, [0, 2]]
            outer = np.maximum(np.abs(coord) - 40., 0.)
            texels = .5 + (coord - np.sign(coord) * (.8 * outer + .1 * np.maximum(outer-80., 0.))) / 128.
            uv = np.clip(texels, 0., 1.).astype("<f4")
            prim["attributes"]["TEXCOORD_1"] = len(doc["accessors"])
            doc["accessors"].append(dict(bufferView=append(uv.tobytes()), componentType=5126,
                                         count=a["count"], type="VEC2"))
    doc["buffers"][0]["byteLength"] = len(blob)
    header = json.dumps(doc, separators=(",", ":")).encode()
    header += b" " * (-len(header) % 4)
    with glb.open("wb") as stream:
        stream.write(struct.pack("<4sIIII", b"glTF", 2, 28+len(header)+len(blob), len(header), 0x4E4F534A))
        stream.write(header)
        stream.write(struct.pack("<II", len(blob), 0x004E4942))
        stream.write(blob)


def skyline_profile(mask, width=8192):
    """One boundary in each meridian, in texture coordinates (south = 0).

    This survey has no detached foreground clouds or overhangs. Sum the
    fractional column coverage at native resolution before resampling.
    """
    rows = np.asarray(mask.convert("L"))
    if np.any(rows[1:] > rows[:-1]):
        raise ValueError("Skyline must span an unbroken column above the terrain")
    profile = 1.0 - rows.mean(axis=0) / 255.0
    lon = (np.arange(width)+.5) * len(profile) / width - .5
    y = np.interp(lon, np.arange(len(profile)), profile, period=len(profile))
    return np.rint(y * 65535).astype(">u2").tobytes()


def export(place: Path, out: Path):
    with ZipFile(place) as zf:
        root = "catalog/destinations/" + IDENT + "/"
        m = json.loads(zf.read(root+"destination.json"))
        with Image.open(io.BytesIO(zf.read(root+m["sky"]["mask"]))) as mask:
            profile = skyline_profile(mask)
        with ZipFile(io.BytesIO(zf.read(root+"midground.usdz"))) as usd:
            opacity = usd.read("textures/tex_cast_shadow_opacity.png")
    entry = CandidatePackage(
        package_id=BASE, kind="view", title=TITLES["en"], description=m["caption"], license_id=LICENSE,
        file_name=place.name, byte_count=place.stat().st_size, sha256=digest(place),
        url="", features=("locus.view.midground.v1",), download_version=VERSION, app_version="1.1.0",
        differs_from_app=True, review_evidence="docs/snowy-alpine-ridge.md", gallery_localizations={
            k: dict(title=v["title"], description=v["caption"]) for k, v in m["localizations"].items()
        })
    store = AssetStore(out / "cdn")

    decimated = 0

    def adapt(glb):
        nonlocal decimated
        receive_shadow(glb, opacity)
        step = subprocess.run(["node", HERE.parent / "crescent/tree_detail.mjs", glb],
                              stdout=subprocess.PIPE, check=True)
        decimated = int(step.stdout)

    view, credit, support = convert_view(entry, place, store, adapt_midground=adapt, skyline=profile)
    view["internalId"] = BASE
    view["webTitles"] = TITLES
    view["weatherCloudsDefaultVisible"] = m["weatherCloudsDefaultVisible"]
    model = view["midground"]
    model["stats"]["decimatedMeshes"] = decimated
    model["terrainEntities"].remove("Terrain_CastShadows_Blend")
    glb = out / "cdn" / model["glbUrl"]
    meta = glb_header(glb)
    if any("KHR_materials_transmission" in mat.get("extensions", {}) for mat in meta["materials"]):
        raise ValueError("Unexpected glass in the snow")
    if not any(mat.get("occlusionTexture", {}).get("texCoord") == 1 for mat in meta["materials"]):
        raise ValueError("Missing snow contact shading")
    add_model_transfer(model, "glbUrl", store)
    credit.update(distributionLicenseName="Locus Web edition", distributionLicenseURL=RIGHTS,
                  webModifications="Procedural glaciated peaks, wind-packed snow and wind audio. "
                  "Seeded spruce planting and granite. Distant mesh reduction and per-vertex snow shadow coordinates.")
    credit.pop("downloadFileName", None)
    save(out / "view.json", view)
    save(out / "attribution.json", credit)
    save(out / "support.json", support)
    print(glb.stat().st_size, "bytes", model["stats"])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("place", type=Path)
    parser.add_argument("out", type=Path)
    args = parser.parse_args()
    export(args.place, args.out)
