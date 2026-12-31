"""Check an isolated Crescent Shore handoff against the reviewed Web edition.

Offline, standard library only. Do not use a receipt from the bundle as its
own trust anchor. Run this before catalog assembly, never in the viewer.
"""
import argparse
from hashlib import sha256
import io
import json
from pathlib import Path
import struct
from zipfile import ZipFile


ROOT = Path(__file__).resolve().parent
VIEW = "destination.sunlit-bay"
LICENSE = "LicenseRef-EnterLocus-Web"
LIMIT = 25 * 1024**2


def require(condition, message):
    if not condition:
        raise ValueError(message)


def checked_bytes(content, expected, label):
    require(sha256(content).hexdigest() == expected, f"Unexpected bytes: {label}")
    return content


def checked_file(path, digest):
    require(path.is_file() and not path.is_symlink(), f"Missing or linked: {path}")
    return checked_bytes(path.read_bytes(), digest, path.name)


def check_embedded(glb):
    magic, version, size, length, kind = struct.unpack_from("<4sIII4s", glb)
    require((magic, version, size, kind) == (b'glTF', 2, len(glb), b'JSON'), "Invalid GLB")
    doc = json.loads(glb[20:20+length])
    require(all("uri" not in ref for name in ("buffers", "images") for ref in doc[name]),
            "External or unreviewed payload in GLB")
    require(all("bufferView" in image for image in doc["images"]), "Non-embedded image")


def check_assets(folder, hashes, prefix="view-sunlit-bay-"):
    assets = folder / "assets"
    require(not folder.is_symlink() and not assets.is_symlink(), "Linked CDN")
    require(set(folder.iterdir()) == {assets}, "Unexpected CDN files")
    require({"assets/" + f.name for f in assets.iterdir()} == set(hashes), "Web inventory changed")
    for name, digest in hashes.items():
        path = folder / name
        require(path.parent == assets and path.name.startswith(prefix), name)
        require(path.suffix in {".webp", ".bin", ".m4a", ".glb"} and
                path.stem.endswith("." + digest[:10]), name)
        require(path.stat().st_size <= LIMIT, f"Too large: {name}")
        payload = checked_file(path, digest)
        if path.suffix == ".glb":
            check_embedded(payload)


def check_private(root, reviewed):
    filename = f"{reviewed['identity']}-{reviewed['version']}.locusplace"
    data = checked_file(root / filename, reviewed["packageSHA256"])
    with ZipFile(io.BytesIO(data)) as package:
        files = reviewed["packageFiles"]
        require(sorted(package.namelist()) == sorted([*files, "locusplace.json"]), "Private file set")
        meta = json.loads(package.read("locusplace.json"))
        require(meta["contentHash"] == reviewed["contentHash"] and
                meta["packageID"] == reviewed["identity"], "Wrong preview identity or revision")
        for rel, expected in files.items():
            blob = checked_bytes(package.read(rel), expected, rel)
            if rel.endswith("/midground.usdz"):
                with ZipFile(io.BytesIO(blob)) as land:
                    members = reviewed["inventory"]["usdzMembers"]
                    require(sorted(land.namelist()) == sorted(members), "Unexpected USDZ members")
                    for key, signature in members.items():
                        checked_bytes(land.read(key), signature, key)


def verify(root, private=False):
    reviewed = json.loads((ROOT / "reviewed.json").read_text())
    require(reviewed["sourceTextures"] == json.loads((ROOT / "inputs.json").read_text()), "Review input drift")
    require(reviewed == json.loads((root / "receipt.json").read_text()), "Not the reviewed edition")
    records = {name: json.loads(checked_file(root / name, signature))
               for name, signature in reviewed["entryHashes"].items()}
    view, attrib, support = (records[name + ".json"] for name in ("view", "attribution", "support"))
    require(attrib["packageID"] == view["id"] == view["internalId"] == support["id"] == VIEW, "Wrong View")
    require(attrib["distributionLicense"] == view["license"] == support["license"] == LICENSE, "Wrong rights")
    require(attrib["packageSHA256"] == reviewed["packageSHA256"] and
            not attrib.get("downloadFileName") and not attrib.get("galleryPageURL"), "Download link or source drift")
    require(all(path in json.dumps(view) for path in reviewed["webHashes"]), "Orphaned asset")
    check_assets(root / "cdn", reviewed["webHashes"])
    if private:
        check_private(root, reviewed)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    parser.add_argument("--private", action="store_true", help="Also verify all Studio and nested USDZ entries")
    args = parser.parse_args()
    verify(args.folder, args.private)
    print(f"Verified {VIEW} against the reviewed edition.")
