"""Check the exact public Web release against the reviewed local content lock.

Run after Vite and before publishing. This never enrolls new material: a
different package revision, derivative, notice, recipe or photograph needs
its own review. No network or credentials required.
"""
import argparse
import gzip
import hashlib
import json
from pathlib import Path
import re
from typing import Any

ROOT = Path(__file__).resolve().parents[2]
LOCK = ROOT / "docs" / "web-content.lock.json"
COAST = "destination.sunlit-bay"
RIDGE = "destination.snowy-alpine-ridge"
WEB_EDITIONS = [COAST, RIDGE]
RETIRED = "destination.bioluminescent-mangrove-lagoon"
WITHDRAWN = "space.coastal-pergola-patio"
WEB = "LicenseRef-EnterLocus-Web"
GALLERY = {"LicenseRef-EnterLocus-Example", "CC-BY-4.0"}
VITE_FILE = re.compile(r"(?:index|three|(?:skyPixels|music|rain|firework)\.worker)-[\w-]+\.js"
                       r"|index-[\w-]+\.css|THIRD_PARTY_NOTICES-[\w-]+\.txt")
ASSET = re.compile(r"assets/[\w.-]+\.([0-9a-f]{10})\.(?:webp|png|m4a|bin|glb|mp4)")


STATIC_PUBLIC = (
    "_headers",
    "favicon.png",
    "apple-touch-icon.png",
    "app-icon.png",
    "og.jpg",
    "og-ocean-line.jpg",
    "og-fireworks.jpg",
    "fireworks/index.html",
    "manifest.webmanifest",
)


def check(ok, message):
    if not ok:
        raise ValueError(message)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def files(root):
    paths = set()
    for path in root.rglob("*"):
        check(not path.is_symlink(), "Symlink in release: " + str(path))
        if path.is_file():
            check(0 < path.stat().st_size <= 25 * 1024**2, "File size: " + str(path))
            paths.add(path.relative_to(root).as_posix())
    return paths


def references(doc):
    return set(re.findall(r'"(assets/[\w.\-]+)"', json.dumps(doc)))


def verify_transfers(node: Any, cdn):
    if isinstance(node, dict):
        if "gzipParts" in node:
            parts = node["gzipParts"]
            check(bool(parts), "Missing transfer parts")
            raw = node.get("urls") or [node.get("sceneUrl") or node.get("glbUrl")]
            check(all(ASSET.fullmatch(s or "") for s in raw + [p["url"] for p in parts]), "Transfer path")
            for part in parts:
                check((cdn / part["url"]).stat().st_size == part["bytes"],
                      "Transfer length mismatch: " + part["url"])
            blob = b"".join((cdn / part["url"]).read_bytes() for part in parts)
            reference = b"".join((cdn / url).read_bytes() for url in raw)
            check(gzip.decompress(blob) == reference, "Transfer mismatch: " + raw[0])
        for value in node.values():
            verify_transfers(value, cdn)
    elif isinstance(node, list):
        for item in node:
            verify_transfers(item, cdn)


def indexed(items, key):
    rows = {row[key]: row for row in items}
    check(len(rows) == len(items), "Duplicate " + key)
    return rows


def inspect_release(site):
    cdn = site / "cdn"
    metadata = {name: (cdn / (name + ".json")).read_bytes()
                for name in ("catalog", "support-matrix", "attributions")}
    catalog, support, attrs = (json.loads(doc) for doc in metadata.values())
    packages = indexed(catalog["rooms"] + catalog["views"], "id")
    entries = indexed(support["entries"], "id")
    notices = indexed(attrs["items"], "packageID")
    check(entries.keys() == notices.keys() == packages.keys(), "Mismatched package sets")
    check(WITHDRAWN not in packages, "Withdrawn Room")
    check(RETIRED not in packages, "Retired View")
    check(set(WEB_EDITIONS).issubset(packages), "Missing reviewed Web edition")
    check(support["webEditions"] == WEB_EDITIONS and not support["skipped"], "Unexpected Web edition")
    check(support["builtCounts"] == {kind: len(catalog[kind]) for kind in ("rooms", "views")},
          "Catalog counts")

    presets = json.loads((ROOT / "src/core/scenes.json").read_bytes())
    covers = {"ocean-line-full"}
    for key, preset in indexed(presets, "id").items():
        check("space." + preset["room"] in packages and "destination." + preset["view"] in packages,
              "Unknown dependency in " + key)
        check(re.fullmatch(r"[a-z0-9-]+", key), "Scene ID")
        covers.add(key)

    refs = references(catalog)
    expected = {"index.html", *STATIC_PUBLIC} | {"cdn/" + key + ".json" for key in metadata}
    expected.update("cdn/" + path for path in refs)
    expected.update("places/" + key + ".webp" for key in covers)
    tree = files(site)
    application = {p for p in tree if p.startswith("assets/") and VITE_FILE.fullmatch(p[7:])}
    slots = [(p[7:].split("-", 1)[0], Path(p).suffix) for p in application]
    required = {(name, ".js") for name in ("index", "three", "skyPixels.worker", "music.worker",
                                           "rain.worker", "firework.worker")}
    required.update({("index", ".css"), ("THIRD_PARTY_NOTICES", ".txt")})
    check(len(slots) == len(required) and set(slots) == required, "Missing or extra application bundles")
    notice_file = next(p for p in application if p.endswith(".txt"))
    check((site / notice_file).read_bytes() == (ROOT / "THIRD_PARTY_NOTICES.txt").read_bytes(),
          "Code notices mismatch")
    check(tree == expected | application, "Missing or extra files: " + str(sorted(tree ^ (expected | application))))
    for name in STATIC_PUBLIC:
        check((site / name).read_bytes() == (ROOT / "public" / name).read_bytes(),
              "Static asset mismatch: " + name)

    music = json.loads((ROOT / "src/audio/roomTracks.json").read_bytes())
    private = {t["sha256"] for t in music["tracks"] + [music["bundle"]]}
    hashes = {}
    for path in sorted(refs):
        match = ASSET.fullmatch(path)
        check(match, "Unsupported asset path " + path)
        checksum = digest((cdn / path).read_bytes())
        check(checksum not in private and checksum.startswith(match[1]), "Unexpected content " + path)
        hashes[path] = checksum
    check(sum((cdn / p).stat().st_size for p in refs) == support["totalAssetBytes"], "Asset byte count")
    verify_transfers(catalog, cdn)

    def aggregate(doc):
        return digest("".join(path + " " + hashes[path] + "\n" for path in sorted(references(doc))).encode())

    reviewed = {}
    clips = set()
    for key, package in sorted(packages.items()):
        entry, notice = entries[key], notices[key]
        check(notice["reviewEvidence"] and re.fullmatch("[a-f0-9]{64}", notice["packageSHA256"]),
              "Missing review " + key)
        allowed = {WEB} if key in WEB_EDITIONS else GALLERY
        check(package["license"] == entry["license"] == notice["distributionLicense"] in allowed,
              "License mismatch for " + key)
        check(package["downloadVersion"] == entry["downloadVersion"] == notice["downloadVersion"],
              "Version mismatch for " + key)
        for source in (package.get("sound") or {}).get("sources", []):
            check(source["role"] in {"background", "effect", "music"}, "Unsupported sound role in " + key)
            clips.update(source["clips"])
        reviewed[key] = dict(version=package["downloadVersion"], license=package["license"],
                             packageSHA256=notice["packageSHA256"], assetsSHA256=aggregate(package))
    check(clips == {p for p in refs if p.endswith(".m4a")}, "Unclassified audio")
    return {
        "metadata": {name: digest(data) for name, data in metadata.items()},
        "sharedSkySHA256": aggregate(catalog["sharedSky"]),
        "packages": reviewed,
        "scenesSHA256": digest(json.dumps(presets, sort_keys=True).encode()),
        "covers": {name: digest((site / "places" / (name + ".webp")).read_bytes()) for name in sorted(covers)},
    }


def verify(site, lock):
    actual = inspect_release(site)
    changed = [key for key in sorted(set(actual) | set(lock)) if actual.get(key) != lock.get(key)]
    check(not changed, "Content differs from the reviewed release: " + ", ".join(changed))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("site", type=Path, default=ROOT / "dist", nargs="?")
    args = parser.parse_args()
    reviewed = json.loads(LOCK.read_bytes())
    verify(args.site, reviewed)
    print("Verified", len(reviewed["packages"]), "Places,", len(reviewed["covers"]), "images and all deployed files.")
