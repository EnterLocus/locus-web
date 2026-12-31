"""Build the hand-reviewed Web coast separately from the public Gallery list.

The source archive is private. Only the selected layers, never the archive,
may be staged. The deployable files are under <output>/cdn/assets.
"""
from __future__ import annotations

from collections import Counter
from hashlib import sha256
import argparse
import io
import json
from pathlib import Path
import shutil
import struct
import subprocess
import sys
from tempfile import TemporaryDirectory
import zipfile

import numpy as np
from PIL import Image
from pxr import Sdf, Usd, UsdGeom, UsdShade

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "pipeline"))
from build_cdn import AssetStore, convert_view, glb_header  # noqa: E402
from filter_catalog import CandidatePackage, RESTRICTED_MARKERS  # noqa: E402

BASE = "destination.sunlit-bay"
IDENT = BASE + "-web"
VERSION = "1.8.18"
BASE_SHA = "af8803cf2e31243dd48328fd938263b0311a5c454f9cc5f38f7cbaf02cbb6f4a"
PLACES = "catalog/destinations/"
PIC = ("Original procedural spruce, alder, moss, understory, gravel and granite by Locus. "
       "Distant tree ribbons rendered from the procedural kit. New procedural quartz sand over Locus terrain using Poly Haven "
       "CC0 leaf litter. The headlands, tide rocks, driftwood and exposed roots were modeled "
       "specifically for this Web edition.")
SOUND = ("Original stereo swash and distant surf. Numerical synthesis from noise, "
         "with staggered breakers, sheet wash and retreat, without samples or music.")
RIGHTS_URL = "https://enterlocus.com/asset-rights/"
CREDIT = "Locus"
LOCKED = json.loads((HERE / "inputs.json").read_text())
LICENSE = "LicenseRef-EnterLocus-Web"


def digest(blob):
    return sha256(blob).hexdigest()


def write_json(path, obj):
    path.write_text(json.dumps(obj, indent=2, ensure_ascii=False) + "\n")


def require(test, why):
    if not test:
        raise ValueError(why)


def pristine(data):
    low = data.lower()
    terms = RESTRICTED_MARKERS + (b"mat_prop_", b"tripo", b"elevenlabs", b"cgtrader", b"/users/")
    for term in terms:
        require(term not in low, f"Unexpected asset reference {term!r}")


def geometries(usd, output):
    """Copy only positive-listed scene children into a fresh stage.

    No inherited binary crate sections, stage metadata, unreferenced materials,
    scene variants, deleted geometry, or source ZIP comments survive this.
    """
    with TemporaryDirectory() as folder:
        local = Path(folder, "source.usdc")
        local.write_bytes(usd)
        src = Sdf.Layer.FindOrOpen(str(local))
        st = Usd.Stage.CreateNew(str(output))
        UsdGeom.SetStageUpAxis(st, UsdGeom.Tokens.y)
        UsdGeom.SetStageMetersPerUnit(st, 1.)
        root = UsdGeom.Xform.Define(st, "/root")
        st.SetDefaultPrim(root.GetPrim())
        root.AddRotateXOp().Set(-90.)
        UsdGeom.Xform.Define(st, "/root/Root")
        UsdGeom.Scope.Define(st, "/root/_materials")
        layer = st.GetRootLayer()
        accepted = Counter()
        for parent, prefixes, expected in (
            ("/root/_materials", ("Mat_Wood_", "Mat_Cutout_", "Mat_Coastal_Snag_Bark",
                                  "Mat_Forest_", "Mat_Beach", "Mat_Grass", "Mat_Gravel"), 28),
            ("/root/Root", ("Grove_", "Tree_", "Understory_", "Prop_MossRock_",
                            "Prop_ForestLog_", "Sway_Grass_", "Terrain_", "Standee_"), 297),
        ):
            allowed = [p for p in src.GetPrimAtPath(parent).nameChildren.values()
                       if p.name.startswith(prefixes)]
            require(len(allowed) == expected, f"Changed inputs for {parent}: {len(allowed)}")
            with Sdf.ChangeBlock():
                for item in allowed:
                    require(Sdf.CopySpec(src, item.path, layer, item.path), item.path)
                    accepted[item.name.split('_')[0]] += 1
        pristine(layer.ExportToString().encode())
        layer.Save()
    return dict(accepted)


def filter_source(src: Path, payload: Path, land: Path):
    require(src.stat().st_size == 154735211 and digest(src.read_bytes()) == BASE_SHA,
            "This is not the reviewed Locus 1.8.17 source")
    (land / "textures").mkdir(parents=True)
    payload.mkdir(parents=True)
    root = PLACES + BASE + "/"
    with zipfile.ZipFile(src) as z:
        manifest = json.loads(z.read(root + "destination.json"))
        require(manifest["id"] == BASE, "Incorrect manifest")
        with zipfile.ZipFile(io.BytesIO(z.read(root + "midground.usdz"))) as u:
            for entries in LOCKED.values():
                for name, expected in entries.items():
                    nested = name.startswith('textures/')
                    data = u.read(name) if nested else z.read(root + name)
                    require(digest(data) == expected, name)
                    ((land if nested else payload) / name).write_bytes(data)
            counts = geometries(u.read("midground.usdc"), land / "midground.usdc")
    return manifest, counts


def package_stage(land, output, meta):
    layer = land / "midground.usdc"
    st = Usd.Stage.Open(str(layer))
    objects = list(st.GetPrimAtPath("/root/Root").GetChildren())
    require(all(st.GetPrimAtPath("/root/Root/" + n)
                for n in meta["terrainEntities"] + meta["windSway"]["entities"]), "Missing scene binding")
    textures = set()
    triangles = draws = 0
    for obj in st.Traverse():
        if obj.IsA(UsdGeom.Mesh):
            m = UsdGeom.Mesh(obj)
            p = np.array(m.GetPointsAttr().Get())
            require(np.isfinite(p).all(), obj.GetPath())
            tris = np.array(m.GetFaceVertexCountsAttr().Get())
            require(np.min(tris) >= 3, obj.GetPath())
            triangles += int(np.sum(tris - 2))
            mat = UsdShade.MaterialBindingAPI(obj).ComputeBoundMaterial()[0]
            require(mat, f"Unbound mesh {obj.GetPath()}")
            draws += 1
        for a in obj.GetAttributes():
            if a.GetTypeName() == Sdf.ValueTypeNames.Asset:
                ref = a.Get().path.removeprefix("./")
                require(ref.startswith("textures/") and (land / ref).is_file(), ref)
                textures.add(ref)
    require(textures == {"textures/" + p.name for p in (land / "textures").iterdir()},
            "Unused or missing textures")
    pristine(st.GetRootLayer().ExportToString().encode())
    # Align each USDZ member's file data to a 64-byte boundary.
    inside = {}
    with zipfile.ZipFile(output, 'w', compression=zipfile.ZIP_STORED) as z:
        for rel in ["midground.usdc", *sorted(textures)]:
            f = zipfile.ZipInfo(rel)
            pad = -(z.fp.tell() + 34 + len(rel.encode())) % 64
            f.extra = struct.pack("<HH", 0x1986, pad) + bytes(pad)
            b = (land / rel).read_bytes()
            inside[rel] = digest(b)
            z.writestr(f, b)
    return dict(objects=len(objects), triangles=triangles, draws=draws, usdzMembers=inside)


def stage_manifest(folder, raw, audio, cover):
    m = {k: raw[k] for k in ("formatVersion", "title", "caption", "panorama", "thumbnail",
                             "environment", "sky", "shore", "midground", "gpuTextures",
                             "localizations", "skyRadiusMeters", "weatherCloudsDefaultVisible")}
    m["id"] = IDENT
    m["provenance"] = "provenance.json"
    shore = m["shore"]
    shore["swell"].update(height=1.14, windChop=.79, curl=1.19)
    shore["sand"].update(wetBand=False, dry=[.236, .21, .18], wet=[.079, .062, .048])
    shore["water"].update(shallowScatter=[.028, .113, .102], deep=[.018, .048, .065],
                          crestScatter=[.027, .15, .128])
    shore["foam"] = 1.38
    shore["sparkle"] = 1.14
    shore["sky"].update(horizon=[.28, .41, .535], zenith=[.066, .18, .286])
    m["sound"] = dict(version=2, backgroundPriority=0, sources=[])
    for name, label, gain in [("swash", "Shore break", .25), ("soundings", "Distant sea", .19)]:
        shutil.copyfile(audio / (name + ".wav"), folder / (name + ".wav"))
        m["sound"]["sources"].append({
            "id": name, "title": label, "gain": gain, "role": "background",
            "placement": {"type": "ambient"}, "clips": [name + ".wav"],
            "playback": {"type": "loop", "fadeInSeconds": 1., "fadeOutSeconds": .5},
        })
    for loc in m["localizations"].values():
        names = loc.get("soundTitles")
        if names:
            loc["soundTitles"] = {"swash": names["soft-surf"], "soundings": names["distant-sea"]}
    if cover:
        with Image.open(cover) as img:
            require(img.width >= 1280 and 9 * img.width == 16 * img.height, "Need a clean 16:9 thumbnail")
            img.convert("RGB").resize((1600, 900), Image.Resampling.LANCZOS).save(
                folder / "thumbnail.jpg", quality=95, subsampling=0)
    else:
        with Image.open(folder / "panorama.jpg") as img:
            img.crop((4310, 2090, 7894, 4106)).resize((1600, 900)).save(folder / "thumbnail.jpg", quality=91)
    providers = ["OpenAI GPT Image", "Google Gemini Nano Banana Pro"]
    sky = next(c for c in raw["provenanceDetail"]["components"] if c["component"] == "sun-free-sky")
    m["provenanceDetail"] = {
        "formatVersion": 1,
        "components": [
            {"component": "picture", "aiGenerated": True, "providers": providers, "credit": CREDIT, "notes": PIC},
            {"component": "sound", "aiGenerated": False, "credit": CREDIT, "notes": SOUND}, sky,
        ],
    }
    provenance = {
        "formatVersion": 1, "creatorOrAgency": CREDIT, "requestedCredit": CREDIT,
        "modificationNotes": PIC + " " + SOUND, "aiGenerated": True, "aiProvider": ", ".join(providers),
        "rights": {"statement": "Copyright EnterLocus.com. Web edition. Third-party contributions retain their own licenses.",
                   "url": RIGHTS_URL},
    }
    pristine(json.dumps([m, provenance]).encode())
    write_json(folder / "destination.json", m)
    write_json(folder / "provenance.json", provenance)
    return m


def archive(tools, folder, dest):
    cmd = [sys.executable, str(tools / "pack_locusplace.py"), folder, dest, "--current-app-version", "2.0.2"]
    subprocess.run(cmd, check=True)
    subprocess.run([sys.executable, tools / "validate_locusplace.py", "--json", dest,
                    "--current-app-version", "2.0.2"], check=True, stdout=subprocess.PIPE)


def export_web(artifact, out, m):
    cand = CandidatePackage(
        package_id=BASE, kind="view", title=m["title"], description=m["caption"], license_id=LICENSE,
        file_name=artifact.name, byte_count=artifact.stat().st_size, sha256=digest(artifact.read_bytes()),
        url="", features=("locus.view.shore.v1",), download_version=VERSION, app_version="1.8.13",
        differs_from_app=True, review_evidence="docs/crescent-shore.md", gallery_localizations={},
    )
    store = AssetStore(out / "cdn")
    from texture_fit import adapt
    reduced = 0

    def fit(glb):
        nonlocal reduced
        adapt(glb, out / "land/textures")
        reduced = int(subprocess.check_output(["node", HERE / "tree_detail.mjs", glb]))

    entry, attr, matrix = convert_view(cand, artifact, store, adapt_midground=fit)
    require(reduced > 0, "The coastal forest reduction did not run")
    entry["midground"]["stats"]["decimatedMeshes"] = reduced
    # Public URL remains the canonical View id. Studio uses a separate preview identity.
    entry["internalId"] = BASE
    # Native draws a broad opaque sand replacement when its wet band
    # is enabled. The Web implementation retains the authored grain.
    entry["shore"]["sand"]["wetBand"] = True
    entry["weatherCloudsDefaultVisible"] = m.get("weatherCloudsDefaultVisible") is True
    attr.update(distributionLicenseName="Locus Web edition", distributionLicenseURL=RIGHTS_URL,
                downloadFileName=None,
                webModifications="Adapted for WebGL and WebXR with analytical breakers, wet sand, "
                                 "distance-graded forest detail, mesh compression, WebP color maps and ambient AAC.")
    attr.pop("downloadFileName")
    attr["thirdPartyNotices"] = [
        dict(label=title + " · Poly Haven", license="CC0-1.0", noticeURL="https://polyhaven.com/a/" + name,
             licenseURL="https://creativecommons.org/publicdomain/zero/1.0/")
        for name, title in [("forest_leaves_03", "Forest Leaves 03"), ("brown_mud_leaves_01", "Brown Mud Leaves 01")]
    ]
    require(entry["shore"]["bed"]["width"] > 0 and len(entry["sound"]["sources"]) == 2, "Missing surf")
    glb = out / "cdn" / entry["midground"]["glbUrl"]
    doc = glb_header(glb)
    pristine(json.dumps(doc).encode())
    require(glb.stat().st_size <= 25*1024*1024, "GLB exceeds the static file limit")
    write_json(out / "view.json", entry)
    write_json(out / "attribution.json", attr)
    write_json(out / "support.json", matrix)
    return {f"assets/{f.name}": digest(f.read_bytes()) for f in sorted((out / 'cdn/assets').iterdir())}


def export_reviewed(source, output):
    """Re-export the already sanitized, reviewed Studio Place without legacy inputs."""
    receipt = json.loads((HERE / "reviewed.json").read_text())
    require(digest(source.read_bytes()) == receipt["packageSHA256"], "Unexpected working Place")
    base = PLACES + IDENT + "/"
    with zipfile.ZipFile(source) as z:
        manifest = json.loads(z.read(base + "destination.json"))
        with zipfile.ZipFile(io.BytesIO(z.read(base + "midground.usdz"))) as stage:
            for rel in receipt["inventory"]["usdzMembers"]:
                if rel.startswith("textures/"):
                    path = output / "land" / rel
                    path.parent.mkdir(parents=True, exist_ok=True)
                    path.write_bytes(stage.read(rel))
    receipt["webHashes"] = export_web(source, output, manifest)
    receipt["entryHashes"] = {name: digest((output / name).read_bytes()) for name in receipt["entryHashes"]}
    write_json(output / "receipt.json", receipt)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--toolkit', type=Path)
    parser.add_argument('--web-only', action='store_true',
                        help='Use the reviewed, clean working Place as SOURCE')
    parser.add_argument('--cover', type=Path)
    parser.add_argument('--study', action='store_true')
    a = parser.parse_args()
    output = a.output.resolve()
    if a.web_only:
        require(not a.study and not a.cover, "A re-export must preserve the approved cover")
        output.mkdir(parents=True, exist_ok=False)
        export_reviewed(a.source, output)
        return
    require(a.cover or a.study, 'An approved browser capture is required outside --study')
    require(a.toolkit, 'A full build requires --toolkit')
    output.mkdir(parents=True, exist_ok=False)
    folder = output / "source"
    resources = folder / PLACES / IDENT
    land = output / 'land'
    audio = output / "audio"
    m, counts = filter_source(a.source, resources, land)
    for layer in ("swash", "soundings"):
        subprocess.run([sys.executable, HERE / "surf.py", audio, "--layer", layer], check=True)
    m = stage_manifest(resources, m, audio, a.cover)
    from headlands import populate
    populate(land, output, resources, m)
    write_json(resources / "destination.json", m)
    stats = package_stage(land, resources / "midground.usdz", m["midground"])
    print(stats["objects"], "objects", stats["triangles"], "triangles", flush=True)
    envelope = {"contentVersion": VERSION, "contents": {"destinationIDs": [IDENT],
                "experienceIDs": [], "spaceIDs": []}, "formatVersion": 1,
                "minimumAppVersion": "1.5.2", "packageID": IDENT}
    write_json(folder / "locusplace.json", envelope)
    artifact = output / (IDENT + "-" + VERSION + ".locusplace")
    archive(a.toolkit / "tools", folder, artifact)
    assets = export_web(artifact, output, m)
    with zipfile.ZipFile(artifact) as exported:
        body = json.loads(exported.read("locusplace.json"))
        package_files = {f["path"]:f["sha256"] for f in body["files"]}
    write_json(output / "receipt.json", dict(sourceSHA256=BASE_SHA, packageSHA256=digest(artifact.read_bytes()),
               contentHash=body["contentHash"], packageFiles=package_files,
               sourceTextures=LOCKED, coverSHA256=digest(a.cover.read_bytes()) if a.cover else None,
               entryHashes={f:digest((output/f).read_bytes()) for f in ("view.json","attribution.json","support.json")},
               identity=IDENT, version=VERSION, objects=counts, inventory=stats, webHashes=assets,
               status="study" if a.study else "candidate"))


if __name__ == "__main__":
    main()
