"""Build the first-party Snowy Alpine Ridge edition outside the static root."""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess
import sys

import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter1d

from prepare import BASE, IDENT, VERSION, HERE
from wind import render

TITLES = {"en": "Snowy Alpine Ridge", "zh-Hans": "雪峰松岭", "zh-Hant": "雪峰松嶺", "ja": "雪峰と松の尾根",
          "ko": "설봉 소나무 능선", "fr": "Crête alpine enneigée", "de": "Verschneiter Alpenkamm",
          "es": "Cresta alpina nevada"}
LICENSE = "LicenseRef-EnterLocus-Web"
RIGHTS = "https://enterlocus.com/asset-rights/"
PICTURE = ("Locus terrain and planting, seed 3710. Original procedural spruce, bark, frost, "
           "snowdrifts and granite. Distant trees and contact shadows baked from the same planting.")
RANGE = ("Original Locus spherical terrain survey, with analytic snow retention, atmospheric "
         "scattering and shaded glaciers. The sun is rendered separately.")
SOUND = "Original synthesis from filtered noise and gust envelopes, with no recordings or music."


def save(path, obj):
    path.write_text(json.dumps(obj, ensure_ascii=False, indent=2) + "\n")


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def protect_crest(image, mask):
    """Keep a rim of illuminated snow from turning into a white stroke in lower mips.

    Roll off only the highlights above the local face exposure, then bleed
    solid terrain outward under the sky matte. All widths are angular.
    """
    width = image.width
    scale = width / 12288.
    column = np.arange(width)
    rim = np.argmax(np.asarray(mask) < 128, axis=0)
    offset = np.arange(-round(15 * scale), round(44 * scale))
    rows = rim + offset[:, None]
    pixels = np.array(image)
    band = pixels[rows, column].astype(np.float32)
    depth = offset[:, None].astype(np.float32) / scale
    face = gaussian_filter1d(band[offset >= 14 * scale].mean(0), 1.2 * scale, axis=0, mode="wrap")
    # Green tracks luminance here. Apply one gain to all three channels to
    # preserve the sky-blue tint of the ice and the warm side of a crag.
    intensity = band[..., 1]
    excess = np.maximum(0, intensity - face[:, 1] - 10)
    gain = 1 - .81 * np.clip((20 - depth) / 9, 0, 1) * excess / np.maximum(1, intensity)
    band *= gain[..., None]
    pad = offset < 0
    height = -depth[pad, :, None]
    extent = np.clip((height - 2) / 5, 0, 1)
    bleed = face * extent + band[~pad][0] * (1 - extent)
    feather = np.clip((height - 6) / 8, 0, 1)
    # Sample the unmodified background beyond the padded texture footprint.
    band[pad] = bleed * (1 - feather) + pixels[rows[pad], column] * feather
    pixels[rows, column] = np.rint(band)
    return Image.fromarray(pixels)


def survey(work, folder, width, cover):
    exe = work / "survey"
    subprocess.run(["clang++", "-O3", "-std=c++17", "-ffp-contract=off", HERE / "massif.cpp", "-o", exe], check=True)
    subprocess.run([exe, str(width), work], check=True)
    box = (width, width//2)
    mask = Image.frombytes("L", box, (work / "sky.u8").read_bytes())
    mask.save(folder / "sky-mask.png")
    mask.resize((4096, 2048), Image.Resampling.BOX).save(folder / "sun-disc-mask.png")
    day = protect_crest(Image.frombytes("RGB", box, (work / "sunlit.rgb").read_bytes()), mask)
    day.save(folder / "panorama.jpg", quality=97, subsampling=0)
    night = protect_crest(Image.frombytes("RGB", box, (work / "moonlit.rgb").read_bytes()), mask)
    night.save(folder / "panorama-night.jpg", quality=96, subsampling=0)
    day.resize((2048, 1024), Image.Resampling.LANCZOS).save(folder / "lighting-ibl.jpg", quality=93)
    if cover:
        thumb = Image.open(cover)
        if thumb.width < 1600 or thumb.width*9 != thumb.height*16:
            raise ValueError("Supply an unadorned 16:9 browser capture")
    else:
        # Study only. A reviewed package uses the actual View capture.
        a, b = width//2, width//4
        thumb = day.crop((a-width//6, b-width//8, a+width//6, b+width//16))
    thumb.convert("RGB").resize((1600, 900), Image.Resampling.LANCZOS).save(
        folder / "thumbnail.jpg", quality=96, subsampling=0)


def stage(plot, work, tools, midground, width, cover):
    root = work / "Place"
    dest = root / "catalog/destinations" / IDENT
    dest.mkdir(parents=True)
    template = next((plot / "Treeline/source/payload/catalog/destinations").glob("*/destination.json"))
    raw = json.loads(template.read_bytes())
    m = {key: raw[key] for key in ("formatVersion", "caption", "environment", "sky", "skyRadiusMeters",
                                    "midground", "weatherCloudsDefaultVisible", "sound")}
    m.update(id=IDENT, title=TITLES["en"], thumbnail="thumbnail.jpg", provenance="provenance.json",
             panorama=dict(path="panorama.jpg", projection="equirectangular", width=width,
                           height=width//2, initialYawDegrees=0))
    m["localizations"] = {k: dict(title=name, caption=raw["localizations"][k]["caption"],
                                   soundTitles=raw["localizations"][k]["soundTitles"]) for k, name in TITLES.items()}
    m["environment"]["sunPath"]["startHour"] = 16.35
    m["provenanceDetail"] = dict(formatVersion=1, components=[
        dict(component=key, aiGenerated=False, credit="Locus", notes=desc)
        for key, desc in [("picture", PICTURE), ("sun-free-sky", RANGE), ("sound", SOUND)]
    ])
    save(dest / "provenance.json", dict(formatVersion=1, creatorOrAgency="Locus", requestedCredit="Locus",
        modificationNotes=" ".join((PICTURE, RANGE, SOUND)), aiGenerated=False,
        rights=dict(statement="Copyright EnterLocus.com. Original Locus Web edition.", url=RIGHTS)))
    shutil.copyfile(midground, dest / "midground.usdz")
    render(dest)
    survey(work, dest, width, cover)
    sys.path.insert(0, str(tools.resolve()))
    from gpu_texture_sidecar import build_gpu_textures_field
    m["gpuTextures"] = build_gpu_textures_field(destination_dir=dest, manifest=m)
    save(dest / "destination.json", m)
    save(root / "locusplace.json", dict(formatVersion=1, packageID=IDENT, contentVersion=VERSION,
         minimumAppVersion="1.5.2", contents=dict(destinationIDs=[IDENT], experienceIDs=[], spaceIDs=[])))
    artifact = work / (IDENT + "-" + VERSION + ".locusplace")
    subprocess.run([sys.executable, tools / "pack_locusplace.py", root, artifact,
                    "--current-app-version", "2.0.2"], check=True)
    subprocess.run([sys.executable, tools / "validate_locusplace.py", "--json", artifact,
                    "--current-app-version", "2.0.2"], check=True, stdout=subprocess.PIPE)
    return artifact


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("plot", type=Path)
    parser.add_argument("toolkit", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--width", type=int, choices=[4096, 6144, 8192, 12288], default=12288)
    parser.add_argument("--cover", type=Path)
    parser.add_argument("--midground", type=Path)
    args = parser.parse_args()
    artifact = stage(args.plot, args.output, args.toolkit / "tools",
                     args.midground or args.plot / "Grove/midground.usdz", args.width, args.cover)
    print(artifact, digest(artifact))
