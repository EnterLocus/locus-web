"""Compose a Web release from the coast edition and reviewed winter planting.

A clean Gallery sync includes the Event Horizon tables. To preserve the
other derivatives of an earlier deployment, --orbit can supply just this
conversion of the same approved source. Always finish with verify_static.
"""
import argparse
import json
from pathlib import Path
import shutil
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from winter.verify import verify as verify_ridge
from verify_static import (ASSET, COAST, RETIRED, RIDGE, WEB, WEB_EDITIONS,
                           check, digest, indexed, references)

ORBIT = "destination.black-hole-ring"


def read(root, name):
    return json.loads((root / (name + ".json")).read_bytes())


def compose(base: Path, ridge: Path, output: Path, orbit=None):
    check(not output.exists(), "Expected an empty destination")
    verify_ridge(ridge)
    documents = {}
    sources = {}
    for name, group, label in (("catalog", "views", "view"),
                               ("support-matrix", "entries", "support"),
                               ("attributions", "items", "attribution")):
        document = read(base, name)
        documents[name] = document
        rows = document[group]
        key = "packageID" if label == "attribution" else "id"
        ids = indexed(rows, key)
        check({COAST, ORBIT, RETIRED}.issubset(ids) and RIDGE not in ids, "Unexpected base catalog")
        pending = [(RETIRED, RIDGE, ridge)]
        if orbit:
            pending.append((ORBIT, ORBIT, orbit))
        for before, after, folder in pending:
            item = read(folder, label)
            check(item[key] == after, "Mismatched replacement for " + before)
            if label == "attribution" and after == ORBIT:
                check(item["packageSHA256"] == ids[before]["packageSHA256"], "Changed ring source")
            if label == "view":
                for asset in references(item):
                    sources[asset] = folder / "cdn"
            rows[rows.index(ids[before])] = item
    catalog = documents["catalog"]
    views = indexed(catalog["views"], "id")
    check(views[RIDGE]["license"] == WEB, "Expected the first-party planting")
    check(views[ORBIT].get("blackHole"), "Rebuild Event Horizon with lens tables")
    matrix = documents["support-matrix"]
    check(matrix["webEditions"] == [COAST], "Unexpected base Web editions")
    matrix["webEditions"] = WEB_EDITIONS
    documents["attributions"]["notice"] = (
        "The Apache-2.0 license applies to code. Places retain their own licenses and third-party terms. "
        "The Crescent Shore and Snowy Alpine Ridge Web editions are first-party experiences. "
        "Their presence here does not grant permission to redistribute them.")

    (output / "assets").mkdir(parents=True)
    total = 0
    for relative in sorted(references(catalog)):
        match = ASSET.fullmatch(relative)
        check(match, "Unexpected asset path " + relative)
        src = sources.get(relative, base) / relative
        check(src.is_file() and not src.is_symlink() and
              (sources.get(relative) == ridge / "cdn" or digest(src.read_bytes()).startswith(match[1])),
              "Missing or damaged input " + relative)
        shutil.copyfile(src, output / relative)
        total += src.stat().st_size
    matrix["totalAssetBytes"] = total
    for name, doc in documents.items():
        (output / (name + ".json")).write_text(json.dumps(doc, indent=2, ensure_ascii=False) + "\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("base", type=Path)
    parser.add_argument("ridge", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--orbit", type=Path)
    args = parser.parse_args()
    compose(args.base, args.ridge, args.output, args.orbit)
