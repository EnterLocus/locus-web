"""Compose a clean local CDN from the verified Gallery and two authoring outputs.

No network, raw Place archive or editor project goes into the static tree.
Only a release checked by verify_static.py should leave the local preview.
"""
import argparse
import hashlib
import json
from pathlib import Path
import re
import shutil
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from crescent.verify import verify as verify_coast

from build_cdn import AssetStore, add_model_transfer

COAST = "destination.sunlit-bay"
REEF = "destination.tropical-shallow-bay"
LICENSE = "LicenseRef-EnterLocus-Web"


def read(path):
    return json.loads(path.read_bytes())


def asset_paths(document):
    return set(re.findall(r'"(assets/[\w.\-]+)"', json.dumps(document)))


def require(ok, message):
    if not ok:
        raise ValueError(message)


def single(items, key, value):
    matches = [item for item in items if item[key] == value]
    require(len(matches) == 1, "Expected one " + value)
    return matches[0]


def compose(base: Path, coast: Path, reef: Path, target: Path):
    require(not target.exists(), "Use a fresh output path")
    catalog = read(base / "catalog.json")
    credits = read(base / "attributions.json")
    matrix = read(base / "support-matrix.json")
    require(all(v["id"] != COAST for v in catalog["views"]), "Gallery already includes the beach")
    verify_coast(coast)
    view = read(coast / "view.json")
    notice = read(coast / "attribution.json")
    entry = read(coast / "support.json")
    receipt = read(coast / "receipt.json")
    surf = read(reef / "reef.json")
    generator = Path(__file__).resolve().parents[1] / "crescent/surf.py"
    require(surf["generatorSha256"] == hashlib.sha256(generator.read_bytes()).hexdigest()
            and surf["sha256"] == "0cc56de63344246b0693b08bb690a1372d8faa7da70c90dd2a8b7891d9ba7b81",
            "Reef audio does not match the reviewed recording")
    require(set(receipt["webHashes"]) == asset_paths(view), "Beach references differ from its receipt")
    require(surf["path"] == "assets/view-tropical-shallow-bay-reef." + surf["sha256"][:10] + ".m4a",
            "Unexpected reef audio path")
    original = single(catalog["views"], "id", REEF)
    track = single(original["sound"]["sources"], "id", "soft-surf")
    require(track["role"] == "background" and len(track["clips"]) == 1, "Unexpected reef sound source")
    old_clip = track["clips"][0]
    track["clips"] = [surf["path"]]
    track["gain"] = .1
    single(credits["items"], "packageID", REEF)["webModifications"] += " " + surf["modificationNotes"]

    catalog["views"].append(view)
    credits["items"].append(notice)
    credits["licenses"]["content"][LICENSE] = {
        "name": notice["distributionLicenseName"], "url": notice["distributionLicenseURL"]}
    credits["notice"] = ("The Apache-2.0 license applies to code. Places retain their own licenses "
                         "and third-party terms. The Crescent Shore Web edition is a first-party "
                         "experience. Its presence here does not grant permission to redistribute it.")
    matrix["entries"].append(entry)
    matrix["builtCounts"]["views"] = len(catalog["views"])
    matrix["webEditions"] = [COAST]
    # eligiblePoolCounts and boundaryExcludedCount still describe the Gallery
    # intersection. The Web edition is not the native/downloadable package.
    store = AssetStore(target)
    for relative in sorted(asset_paths(catalog)):
        expected = None
        if relative == surf["path"]:
            path, expected = reef / relative, surf["sha256"]
        elif relative in receipt["webHashes"]:
            path = coast / "cdn" / relative
        else:
            path = base / relative
        require(relative != old_clip and not path.is_symlink(), "Unexpected asset " + relative)
        if expected:
            require(hashlib.sha256(path.read_bytes()).hexdigest() == expected, "Digest mismatch " + relative)
        shutil.copyfile(path, target / relative)
        store.written[relative] = path.stat().st_size
    add_model_transfer(view["midground"], "glbUrl", store)
    matrix["totalAssetBytes"] = sum(store.written.values())
    for filename, doc in (("catalog", catalog), ("attributions", credits), ("support-matrix", matrix)):
        (target / (filename + ".json")).write_text(json.dumps(doc, ensure_ascii=False, indent=2) + "\n")
    print("Assembled", matrix["builtCounts"], len(store.written), "assets", matrix["totalAssetBytes"],
          "bytes. Coastal authoring status", receipt["status"])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for name in ("gallery", "coast", "reef", "output"):
        parser.add_argument(name, type=Path)
    args = parser.parse_args()
    compose(args.gallery, args.coast, args.reef, args.output)
