"""Replant only the approved Locus geometry, without importing the private View."""
from __future__ import annotations

import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys

HERE = Path(__file__).resolve().parent
BASE = "destination.snowy-alpine-ridge"
IDENT = BASE + "-web"
VERSION = "1.1.6"
FILES = json.loads((HERE / "inputs.json").read_bytes())


def select(source: Path, to: Path):
    """The hydrated output is a portable rebuild input, not a copy of the authoring project."""
    to.mkdir(parents=True)
    for name, expected in FILES.items():
        path = source / name
        if path.is_symlink() or source.resolve() not in path.resolve().parents:
            raise ValueError("Linked input: " + name)
        data = path.read_bytes()
        if sha256(data).hexdigest() != expected:
            raise ValueError("Unreviewed input: " + name)
        dest = to / name
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(data)


def replant(inputs: Path, build: Path):
    from drifts import arrange
    from firn import powder
    from rime import shelter

    tree = build / "Treeline"
    select(inputs, tree)
    plot = build / "Ridge"
    # Keep the signed, reusable inputs unchanged for the next planting.
    shutil.copytree(tree / "source", plot, ignore=shutil.ignore_patterns("assets"))
    arrange(plot)
    # No source images are taken from land/textures. Bake all layers from
    # scratch, including distant belts, ambient shadows and wind-packed snow.
    powder(plot / "land/textures")
    (plot / "source.json").write_text(json.dumps({
        "id": IDENT, "terrainProfile": "snowy-alpine-ridge",
    }) + "\n")
    assets = build / "Nursery"
    shutil.copytree(tree / "source/assets", assets)
    shelter(assets / "grove.glb")
    subprocess.run([sys.executable, "-B", tree / "forest.py", plot, assets, build / "Grove"],
                   check=True, env=dict(os.environ, PXR_WORK_THREAD_LIMIT="3", OPENBLAS_NUM_THREADS="1"))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("build", type=Path)
    args = parser.parse_args()
    replant(args.source, args.build)
