"""Verify the reviewed public transfer and optionally the private Place, offline."""
import argparse
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT.parent))
from crescent.verify import LICENSE, check_assets, check_private, checked_file, require

VIEW = "destination.snowy-alpine-ridge"


def verify(folder: Path, private=None):
    review = json.loads((ROOT / "reviewed.json").read_bytes())
    checked_file(ROOT / "inputs.json", review["inputsSHA256"])
    records = {name: json.loads(checked_file(folder / name, checksum))
               for name, checksum in review["entryHashes"].items()}
    view, credit, support = (records[name + ".json"] for name in ("view", "attribution", "support"))
    require(review["identity"] == VIEW + "-web", "Incorrect authoring identity")
    require(view["id"] == view["internalId"] == credit["packageID"] == support["id"] == VIEW, "Incorrect View")
    require(credit["distributionLicense"] == view["license"] == support["license"] == LICENSE, "Incorrect license")
    require(credit["packageSHA256"] == review["packageSHA256"] and
            not credit.get("downloadFileName") and not credit.get("galleryPageURL"), "Unreviewed package or link")
    check_assets(folder / "cdn", review["webHashes"], prefix="view-snowy-alpine-ridge-")
    if private:
        check_private(private, review)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    parser.add_argument("--private", type=Path, help="Folder containing the companion .locusplace")
    args = parser.parse_args()
    verify(args.folder, args.private)
    print("Verified Snowy Alpine Ridge Web edition")
