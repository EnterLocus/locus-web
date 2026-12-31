#!/usr/bin/env python3
"""Build a self-contained, content-addressed static CDN bundle for Locus Web.

Downloads ONLY packages verified against the hard asset boundary:
  gallery.json (access == "free") ∩ place-examples.json (main package only)
  ∩ place-redistribution.json (exact hash/size/license/evidence).

Converts Room USDZ -> WebP-textured GLB, baked irradiance/radiance lightmaps,
View equirectangular panoramas (4K universal + 8K desktop), IBL maps, masks,
midground GLBs, celestial textures, and explicitly licensed ambient audio
(never Room music). Writes catalog.json, attributions.json, and support-matrix.json.
"""

from __future__ import annotations

import argparse
import dataclasses
import gzip
import hashlib
import io
import json
import math
import os
import pathlib
import shutil
import struct
import subprocess
import sys
import tempfile
import urllib.request
import zipfile
from typing import Any, Callable, Dict, List, Optional, Set, Tuple

try:
    from PIL import Image

    # Increase Pillow limit for genuine 12K panoramas (12288 * 6144 = 75.5M pixels)
    Image.MAX_IMAGE_PIXELS = 160_000_000
except ImportError:  # pragma: no cover - allows metadata/unit-test imports without Pillow
    Image = None  # type: ignore[assignment]

SCRIPT_DIR = pathlib.Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from arcade_deck import FOUR_TIERS, join_deck  # noqa: E402
from coast import PALM_ATLAS, rig_palm  # noqa: E402
from sky_maps import convert_maps  # noqa: E402
from event_horizon import convert_hole  # noqa: E402
from blades import FESCUE, prepare_grass  # noqa: E402
from instruments import PAINTED_COAST, journey_sky, mark_illuminated_panels  # noqa: E402
from instruments import CAB_DIALS, FIREWOOD, bind_firewood, clear_saucer_footprint, instrument_room  # noqa: E402
from filter_catalog import (  # noqa: E402
    CandidatePackage,
    filter_eligible_packages,
    is_music_clip_path,
    load_json_from_git,
    load_json_from_url,
    verify_locusplace_archive,
)

BLENDER_BIN = pathlib.Path("/Applications/Blender.app/Contents/MacOS/Blender")
USDZ_TO_GLB_SCRIPT = SCRIPT_DIR / "usdz_to_glb.py"
PIPELINE_CACHE_VER = "v14"
# Only this reviewed revision has the original seven plants, furnishings and matching light charts.
ATELIER_SOURCE = "2c5612a0d9552ab77ec7bc2eb25ab9ab66e0b1a6a0d93729169d9ca3d8120a46"
GALLERY_PLACE_PREFIX = "https://enterlocus.com/gallery/place/"

DISTRIBUTION_LICENSE_METADATA: Dict[str, Dict[str, str]] = {
    "CC-BY-4.0": {
        "name": "Creative Commons Attribution 4.0 International",
        "url": "https://creativecommons.org/licenses/by/4.0/",
    },
    "LicenseRef-EnterLocus-Example": {
        "name": "Locus Example License v1.1",
        "url": "https://enterlocus.com/asset-rights/#example-license",
        "fullTextURL": "https://github.com/EnterLocus/locus-support/blob/main/LICENSES/LicenseRef-EnterLocus-Example.txt",
    },
}

# Canonical upstream third-party notices from locus-support/LICENSE.md and asset-rights/index.html
# that complement each package's embedded provenance.json.
PACKAGE_THIRD_PARTY_NOTICES: Dict[str, List[Dict[str, str]]] = {
    "space.atrium-loft": [
        {
            "label": "Embedded Poly Haven CC0 1.0 textures (Demo Rooms notices)",
            "license": "CC0-1.0",
            "licenseURL": "https://creativecommons.org/publicdomain/zero/1.0/",
            "noticeURL": "https://enterlocus.com/asset-rights/#demo-room-notices",
        },
    ],
    "space.courtyard-gallery": [
        {
            "label": "Embedded Poly Haven CC0 1.0 textures (Demo Rooms notices)",
            "license": "CC0-1.0",
            "licenseURL": "https://creativecommons.org/publicdomain/zero/1.0/",
            "noticeURL": "https://enterlocus.com/asset-rights/#demo-room-notices",
        },
    ],
    "space.horizon-atelier": [
        {
            "label": "Embedded Poly Haven CC0 1.0 textures (Demo Rooms notices)",
            "license": "CC0-1.0",
            "licenseURL": "https://creativecommons.org/publicdomain/zero/1.0/",
            "noticeURL": "https://enterlocus.com/asset-rights/#demo-room-notices",
        },
    ],
    "space.cloud-fan-pavilion": [
        {
            "label": "Embedded Poly Haven CC0 1.0 textures (Cloud Fan Pavilion notices)",
            "license": "CC0-1.0",
            "licenseURL": "https://creativecommons.org/publicdomain/zero/1.0/",
            "noticeURL": "https://enterlocus.com/asset-rights/#experimental-animation-demo-notices",
        },
    ],
    "space.alpine-scriptorium": [
        {
            "label": "Gothic Coffee Table (Ulan Cabanilla) via Poly Haven",
            "license": "CC0-1.0",
            "licenseURL": "https://polyhaven.com/license",
            "noticeURL": "https://polyhaven.com/a/gothic_coffee_table",
        },
        {
            "label": "Sofa 02 (Kirill Sannikov) via Poly Haven",
            "license": "CC0-1.0",
            "licenseURL": "https://polyhaven.com/license",
            "noticeURL": "https://polyhaven.com/a/sofa_02",
        },
    ],
    "destination.emerald-grotto": [
        {
            "label": "Blue Grotto HDRI photograph by Greg Zaal via Poly Haven",
            "license": "CC0-1.0",
            "licenseURL": "https://creativecommons.org/publicdomain/zero/1.0/",
            "noticeURL": "https://polyhaven.com/a/blue_grotto",
        },
    ],
    "destination.earth-from-space": [
        {
            "label": "NASA Blue Marble Next Generation & Black Marble 2016 (no NASA endorsement)",
            "license": "NASA Images and Media Usage Guidelines",
            "licenseURL": "https://www.nasa.gov/nasa-brand-center/images-and-media/",
            "noticeURL": "https://earthobservatory.nasa.gov/features/BlueMarble/BlueMarble_2002.php",
        },
        {
            "label": "Yale Bright Star Catalogue 5th revised edition via NASA HEASARC",
            "license": "Public catalog / NASA HEASARC",
            "licenseURL": "https://www.nasa.gov/nasa-brand-center/images-and-media/",
            "noticeURL": "https://heasarc.gsfc.nasa.gov/W3Browse/star-catalog/bsc5p.html",
        },
        {
            "label": "Blauw Films Earth Digital clouds — Copyright (c) 2023 Blauw Films",
            "license": "MIT",
            "licenseURL": "https://www.blauwfilms.com/mit-license-agreement",
            "noticeURL": "https://www.blauwfilms.com/mit-license-agreement",
        },
    ],
    "destination.low-orbit-earth": [
        {
            "label": "NASA Blue Marble Next Generation & Black Marble 2016 (no NASA endorsement)",
            "license": "NASA Images and Media Usage Guidelines",
            "licenseURL": "https://www.nasa.gov/nasa-brand-center/images-and-media/",
            "noticeURL": "https://science.nasa.gov/earth/earth-observatory/blue-marble-next-generation/base-map/",
        },
        {
            "label": "Yale Bright Star Catalogue 5th revised edition via NASA HEASARC",
            "license": "Public catalog / NASA HEASARC",
            "licenseURL": "https://www.nasa.gov/nasa-brand-center/images-and-media/",
            "noticeURL": "https://heasarc.gsfc.nasa.gov/W3Browse/star-catalog/bsc5p.html",
        },
        {
            "label": "Blauw Films Earth Digital clouds — Copyright (c) 2023 Blauw Films",
            "license": "MIT",
            "licenseURL": "https://www.blauwfilms.com/mit-license-agreement",
            "noticeURL": "https://www.blauwfilms.com/mit-license-agreement",
        },
        {
            "label": "NOAA NCEI ETOPO 2022 15 Arc-Second Global Relief Model (DOI 10.25921/fd45-gt74)",
            "license": "U.S. Government work (public domain)",
            "licenseURL": "https://doi.org/10.25921/fd45-gt74",
            "noticeURL": "https://doi.org/10.25921/fd45-gt74",
        },
        {
            "label": "Natural Earth 10m lakes and land polygons",
            "license": "Public domain",
            "licenseURL": "https://www.naturalearthdata.com/about/terms-of-use/",
            "noticeURL": "https://www.naturalearthdata.com/",
        },
    ],
    "destination.black-hole-ring": [
        {
            "label": "Tarantula Nebula (weic2212a): NASA, ESA, CSA, and STScI",
            "license": "CC-BY-4.0",
            "licenseURL": "https://creativecommons.org/licenses/by/4.0/",
            "noticeURL": "https://esawebb.org/images/weic2212a/",
        },
        {
            "label": "Southern Ring Nebula (weic2207b) & ESA/Webb copyright: NASA, ESA, CSA, and STScI",
            "license": "CC-BY-4.0",
            "licenseURL": "https://esawebb.org/copyright/",
            "noticeURL": "https://esawebb.org/images/weic2207b/",
        },
    ],
    "destination.galactic-ledge": [
        {
            "label": "NASA/Goddard Space Flight Center Scientific Visualization Studio; Gaia DR2: ESA/Gaia/DPAC (no NASA endorsement)",
            "license": "Public domain / NASA Images and Media Usage Guidelines",
            "licenseURL": "https://www.nasa.gov/nasa-brand-center/images-and-media/",
            "noticeURL": "https://svs.gsfc.nasa.gov/4851/",
        },
    ],
}

SLICE_IDS = [
    "space.horizon-atelier",
    "space.cloud-garden-cabin",
    "space.atrium-loft",
    "space.courtyard-gallery",
    "destination.alpine-ridge",
    "destination.cloud-garden-isles",
    "destination.chalk-dune-dawn",
    "destination.aurora-black-ice-shore",
    "destination.tropical-shallow-bay",
    "destination.earth-from-space",
]


class AssetStore:
    """Content-addressed static asset emitter writing into <out_dir>/assets/."""

    def __init__(self, out_dir: pathlib.Path) -> None:
        self.out_dir = out_dir
        self.assets_dir = out_dir / "assets"
        self.assets_dir.mkdir(parents=True, exist_ok=True)
        self.written: Dict[str, int] = {}
        self.hashes: Dict[str, str] = {}

    @staticmethod
    def _extract_filename_hash_prefix(rel_path: str) -> Optional[str]:
        parts = pathlib.Path(rel_path).name.split(".")
        if len(parts) < 3:
            return None
        token = parts[-2]
        if len(token) != 10 or any(ch not in "0123456789abcdef" for ch in token.lower()):
            return None
        return token.lower()

    def put_bytes(self, stem: str, ext: str, data: bytes) -> str:
        full_sha = hashlib.sha256(data).hexdigest()
        digest = full_sha[:10]
        safe_stem = "".join(ch if ch.isalnum() or ch in "-_" else "-" for ch in stem).strip("-") or "asset"
        ext = ext.lstrip(".").lower()
        rel = f"assets/{safe_stem}.{digest}.{ext}"
        dest = self.out_dir / rel
        needs_write = True
        if dest.is_file() and dest.stat().st_size == len(data):
            existing_sha = hashlib.sha256(dest.read_bytes()).hexdigest()
            if existing_sha == full_sha:
                needs_write = False
        if needs_write:
            dest.write_bytes(data)
        self.written[rel] = len(data)
        self.hashes[rel] = full_sha
        return rel

    def put_file(self, stem: str, ext: str, src: pathlib.Path) -> str:
        return self.put_bytes(stem, ext, src.read_bytes())

    def mark_existing(
        self,
        rel_paths: List[str],
        expected_hashes: Optional[Dict[str, str]] = None,
    ) -> bool:
        """Verify every referenced content-addressed asset exists AND matches its content hash.

        Rejects missing files, malformed content-hash filenames, same-length byte corruption
        (via 10-hex filename SHA-256 prefix), and full-64-hex SHA-256 mismatches when
        `expected_hashes` is supplied. Only updates `self.written`/`self.hashes` if ALL refs pass.
        """
        verified_sizes: Dict[str, int] = {}
        verified_hashes: Dict[str, str] = {}
        for rel in rel_paths:
            p = self.out_dir / rel
            if not p.is_file():
                return False
            name_prefix = self._extract_filename_hash_prefix(rel)
            if name_prefix is None:
                return False
            raw = p.read_bytes()
            actual_sha = hashlib.sha256(raw).hexdigest()
            if actual_sha[:10] != name_prefix:
                return False
            if expected_hashes is not None:
                exp = expected_hashes.get(rel)
                if not isinstance(exp, str) or exp.lower() != actual_sha:
                    return False
            verified_sizes[rel] = len(raw)
            verified_hashes[rel] = actual_sha
        self.written.update(verified_sizes)
        self.hashes.update(verified_hashes)
        return True

    def prune_unreferenced(self) -> int:
        removed = 0
        for p in self.assets_dir.iterdir():
            if not p.is_file():
                continue
            rel = f"assets/{p.name}"
            if rel not in self.written:
                p.unlink()
                removed += 1
        return removed


def add_model_transfer(entry: Dict[str, Any], key: str, store: AssetStore) -> None:
    """An optional transfer representation. The canonical GLB stays usable by every client."""
    rel = entry.get(key)
    if not rel:
        return
    size = store.written[rel]
    # Instrument/anchor binding can change the byte count after export.
    entry.setdefault("stats", {})["glbByteCount"] = size
    add_transfer_parts(entry, [rel], store)


def add_field_transfer(profile: Dict[str, Any], store: AssetStore) -> None:
    """Each LFM batch is aligned, so files can be joined without re-encoding."""
    paths = profile["urls"]
    profile["byteCounts"] = [store.written[path] for path in paths]
    add_transfer_parts(profile, paths, store)
    if profile.get("compact"):
        add_field_transfer(profile["compact"], store)


def add_transfer_parts(entry: Dict[str, Any], paths: List[str], store: AssetStore) -> None:
    size = sum(store.written[rel] for rel in paths)
    # A single large reply can hold up unrelated map and thumbnail requests
    # on the same connection. Split both original and meshopt scenes when
    # compression saves at least 10%, including texture-heavy terrain.
    if size < 6 * 1024**2:
        return
    # Identical models and motion coefficients regardless of delivery method.
    data = b"".join((store.out_dir / path).read_bytes() for path in paths)
    stream = io.BytesIO()
    with gzip.GzipFile(fileobj=stream, mode="wb", mtime=0, compresslevel=6) as target:
        target.write(data)
    compressed = stream.getvalue()
    if len(compressed) > size * 0.90:
        return
    parts = []
    chunk = 4 * 1024**2
    stem = pathlib.Path(paths[0]).name.rsplit(".", 2)[0]
    for offset in range(0, len(compressed), chunk):
        block = compressed[offset:offset + chunk]
        url = store.put_bytes(f"{stem}-gzip-{len(parts)}", "bin", block)
        parts.append({"url": url, "bytes": len(block)})
    entry["gzipParts"] = parts


def download_package(cand: CandidatePackage, cache_dir: pathlib.Path) -> pathlib.Path:
    cache_dir.mkdir(parents=True, exist_ok=True)
    dest = cache_dir / cand.file_name
    if dest.exists() and dest.stat().st_size == cand.byte_count:
        got = hashlib.sha256(dest.read_bytes()).hexdigest()
        if got == cand.sha256:
            return dest

    print(f"  [download] {cand.file_name} ({cand.byte_count / 1048576:.1f} MB)...", flush=True)
    req = urllib.request.Request(cand.url, headers={"User-Agent": "locus-web-pipeline/1.0"})
    tmp = dest.with_suffix(".part")
    hasher = hashlib.sha256()
    total = 0
    with urllib.request.urlopen(req, timeout=180) as resp, open(tmp, "wb") as out:
        while True:
            chunk = resp.read(1024 * 256)
            if not chunk:
                break
            out.write(chunk)
            hasher.update(chunk)
            total += len(chunk)

    got_sha = hasher.hexdigest()
    if total != cand.byte_count or got_sha != cand.sha256:
        tmp.unlink(missing_ok=True)
        raise ValueError(
            f"Downloaded {cand.file_name} failed verification: size={total}/{cand.byte_count}, sha={got_sha}/{cand.sha256}"
        )
    tmp.replace(dest)
    return dest


def encode_image_bytes(
    raw: bytes,
    max_width: int,
    max_height: int,
    fmt: str = "WEBP",
    quality: int = 84,
    grayscale: bool = False,
    preserve_alpha: bool = False,
    calibrate: Optional[Callable[[Any], None]] = None,
    lossless: bool = False,
) -> Tuple[bytes, int, int]:
    if Image is None:
        raise RuntimeError("Pillow (PIL) is required to encode images during CDN builds.")
    with Image.open(io.BytesIO(raw)) as im:
        im.load()
        if calibrate is not None:
            calibrate(im)
        if grayscale:
            im = im.convert("L")
        elif preserve_alpha or im.mode in ("RGBA", "LA") or ("transparency" in im.info):
            im = im.convert("RGBA")
        else:
            im = im.convert("RGB")

        w, h = im.size
        if w > max_width or h > max_height:
            scale = min(max_width / w, max_height / h)
            nw = max(2, int(round(w * scale)))
            nh = max(2, int(round(h * scale)))
            im = im.resize((nw, nh), Image.Resampling.LANCZOS)
            w, h = im.size

        buf = io.BytesIO()
        if fmt.upper() == "WEBP":
            im.save(buf, format="WEBP", quality=quality, method=4, lossless=lossless)
        elif fmt.upper() == "PNG":
            im.save(buf, format="PNG", optimize=True)
        else:
            im.convert("RGB").save(buf, format="JPEG", quality=quality, optimize=True)
        return buf.getvalue(), w, h


def transcode_audio_m4a(raw: bytes, suffix: str, mono: bool = False, bitrate: Optional[str] = None) -> bytes:
    with tempfile.TemporaryDirectory(prefix="locus-audio-") as td:
        src = pathlib.Path(td) / f"in{suffix}"
        dst = pathlib.Path(td) / "out.m4a"
        src.write_bytes(raw)
        target_bitrate = bitrate or ("64k" if mono else "96k")
        cmd = [
            "ffmpeg",
            "-y",
            "-loglevel",
            "error",
            "-i",
            str(src),
            "-vn",
            "-c:a",
            "aac",
            "-b:a",
            target_bitrate,
            "-ar",
            "44100",
        ]
        if mono:
            cmd += ["-ac", "1"]
        cmd += ["-movflags", "+faststart", str(dst)]
        subprocess.run(cmd, check=True)
        return dst.read_bytes()


def glb_header(path: pathlib.Path) -> Dict[str, Any]:
    with path.open("rb") as f:
        header = f.read(20)
        return json.loads(f.read(struct.unpack_from("<I", header, 12)[0]))


def room_bindings(doc: Dict[str, Any]) -> List[str]:
    """Lightmap UVs, custom controls, anchors and weather are used outside
    glTF's ordinary textured material path. Fail the build if a packer
    silently drops any of them. Mesh ordering may change during packing.
    """
    bindings = []
    for node in doc["nodes"]:
        name = node.get("name")
        bindings.append(("node", name, node.get("extras")))
        if "mesh" in node:
            for part in doc["meshes"][node["mesh"]]["primitives"]:
                mat = doc["materials"][part["material"]] if "material" in part else {}
                bindings.append(("draw", name, sorted(part["attributes"]), mat.get("name"), mat.get("extras")))
    return sorted(json.dumps(item, sort_keys=True) for item in bindings)


def compress_model(source: pathlib.Path, metadata: Dict[str, Any], *, room: bool = False) -> None:
    """Preserve the visual topology and sparse timeline instead of flattening
    silhouette detail with a blanket triangle budget. Floating point positions
    avoid snapping parallel wires/tracks together in kilometre-scale scenes.
    """
    packer = SCRIPT_DIR.parents[1] / "node_modules/gltfpack/cli.js"
    if not packer.exists():
        raise RuntimeError("Run pnpm install to install the glTF packer")
    # Adjacent terrain tiles share vertices but have different local
    # extents. High compression (-cc) shares the exponent per component
    # across a primitive. Its rounding opens hairline cracks between tiles.
    # The per-vector mode (-c) represents a point the same on both sides.
    compression = "-c" if metadata["stats"].get("windBlades") else "-cc"
    packed = source.with_suffix(".packed.glb")
    cmd = ["node", str(packer), "-i", str(source), "-o", str(packed),
           compression, "-af", "0", "-kn", "-km", "-ke", "-vpf", "-vp", "16",
           "-vt", "16" if room else "15", "-ar", "16", "-at", "24"]
    if room:
        # UV1 is read by the lightmap shader even when no standard material
        # references it. Keep both sets in the original coordinate system.
        # Do not rescale the exported vertices or introduce transform nodes.
        cmd.extend(["-kv", "-vtf", "-vn", "12"])
    subprocess.run(cmd, check=True, capture_output=True)
    size = packed.stat().st_size
    if size > 25 * 1024 * 1024:
        raise ValueError("Compressed model exceeds Pages per-file limit")
    doc = glb_header(packed)
    if room and room_bindings(doc) != room_bindings(glb_header(source)):
        raise ValueError("Room mesh bindings changed during compression")
    clips = doc.get("animations", [])
    if len(clips) != len(metadata["animationNames"]):
        raise ValueError("Animation lost during mesh compression")
    stats = metadata["stats"]
    stats["triangleCount"] = sum(
        doc["accessors"][primitive["indices"]]["count"] // 3
        for node in doc["nodes"] if "mesh" in node
        for primitive in doc["meshes"][node["mesh"]]["primitives"]
        if primitive.get("mode", 4) == 4 and "indices" in primitive
    )
    stats.update(glbByteCount=size, compression="EXT_meshopt_compression")
    packed.replace(source)


def convert_usdz_via_blender(
    usdz_path: pathlib.Path,
    out_glb: pathlib.Path,
    meta_json: pathlib.Path,
    baked_entities: List[str],
    anchor_entities: List[str],
    strip_baked_emissive: bool,
    max_tex: int = 2048,
    max_triangles: int = 0,
    animations: Optional[List[Dict[str, Any]]] = None,
    cab_profile: Optional[Dict[str, Any]] = None,
    atelier: bool = False,
    room: bool = False,
) -> Dict[str, Any]:
    if not BLENDER_BIN.exists():
        raise RuntimeError(f"Blender binary not found at {BLENDER_BIN}")

    cmd = [
        str(BLENDER_BIN),
        "--background",
        "--python-exit-code", "2",
        "--python",
        str(USDZ_TO_GLB_SCRIPT),
        "--",
        "--input",
        str(usdz_path),
        "--output",
        str(out_glb),
        "--meta",
        str(meta_json),
        "--baked-entities",
        json.dumps(baked_entities),
        "--anchor-entities",
        json.dumps(anchor_entities),
        "--max-tex",
        str(max_tex),
        "--ambient-animations",
        json.dumps(animations or []),
        "--max-triangles",
        str(max_triangles),
    ]
    if room:
        cmd.append("--room")
    if atelier:
        cmd.append("--atelier")
    if cab_profile:
        cmd.extend(["--cab-profile", json.dumps(cab_profile)])
    if strip_baked_emissive:
        cmd.append("--strip-baked-emissive")

    res = subprocess.run(cmd, capture_output=True, text=True)
    if res.returncode != 0 or not out_glb.exists() or not meta_json.exists():
        raise RuntimeError(
            f"Blender USDZ->GLB failed for {usdz_path.name} (code={res.returncode}):\n"
            f"STDOUT:\n{res.stdout[-1500:]}\nSTDERR:\n{res.stderr[-1500:]}"
        )
    return json.loads(meta_json.read_text(encoding="utf-8"))


def convert_sound_block(
    sound_manifest: Optional[Dict[str, Any]],
    zf: zipfile.ZipFile,
    manifest_dir: str,
    prefix: str,
    store: AssetStore,
) -> Optional[Dict[str, Any]]:
    if not sound_manifest:
        return None
    out_sources = []
    for src in sound_manifest.get("sources") or []:
        role = str(src.get("role") or "background").strip().lower()
        if role not in ("background", "effect", "music"):
            continue
        placement = src.get("placement") or {"type": "ambient"}
        is_positional = role != "music" and placement.get("type") in ("point", "points", "region")
        raw_clips = src.get("clips") if isinstance(src.get("clips"), list) else ([src["path"]] if src.get("path") else [])
        converted_clips = []
        for clip_rel in raw_clips:
            if not isinstance(clip_rel, str):
                continue
            member = f"{manifest_dir}/{clip_rel}"
            if member not in zf.namelist():
                continue
            raw_audio = zf.read(member)
            ext = pathlib.PurePosixPath(clip_rel).suffix or ".m4a"
            # Always normalize to compact web-friendly AAC .m4a (mono for positioned HRTF clips, 128k stereo for music)
            m4a_bytes = transcode_audio_m4a(
                raw_audio,
                ext,
                mono=is_positional,
                bitrate="128k" if role == "music" else None,
            )
            stem = f"{prefix}-snd-{src.get('id', 'clip')}-{pathlib.PurePosixPath(clip_rel).stem}"
            converted_clips.append(store.put_bytes(stem, "m4a", m4a_bytes))

        if not converted_clips:
            continue

        playback = src.get("playback") or {"type": "loop"}
        out_sources.append(
            {
                "id": src["id"],
                "title": src.get("title") or src["id"],
                "role": role,
                "gain": float(src.get("gain", 0.5)),
                "clips": converted_clips,
                "placement": placement,
                "playback": playback,
            }
        )

    if not out_sources:
        return None
    return {
        "version": int(sound_manifest.get("version", 2)),
        "backgroundPriority": int(sound_manifest.get("backgroundPriority", 0)),
        "sources": out_sources,
    }


def _collect_third_party_notices(
    package_id: str,
    provenance: Dict[str, Any],
    manifest: Dict[str, Any],
) -> List[Dict[str, str]]:
    notices: List[Dict[str, str]] = [dict(item) for item in PACKAGE_THIRD_PARTY_NOTICES.get(package_id, [])]
    seen = {(n.get("label", ""), n.get("licenseURL", ""), n.get("noticeURL", "")) for n in notices}

    prov_detail = manifest.get("provenanceDetail")
    if isinstance(prov_detail, dict) and isinstance(prov_detail.get("components"), list):
        for comp in prov_detail["components"]:
            if not isinstance(comp, dict):
                continue
            comp_lic = comp.get("license") if isinstance(comp.get("license"), dict) else None
            comp_rights = comp.get("rights") if isinstance(comp.get("rights"), dict) else None
            comp_src = comp.get("sourcePageURL") if isinstance(comp.get("sourcePageURL"), str) else None
            if not (comp_lic or comp_rights or comp_src):
                continue
            label = str(comp.get("credit") or comp.get("component") or "component").strip()
            lic_id = str(
                (comp_lic or {}).get("identifier")
                or (comp_lic or {}).get("name")
                or (comp_rights or {}).get("statement")
                or ""
            ).strip()
            lic_url = str((comp_lic or {}).get("url") or (comp_rights or {}).get("url") or "").strip()
            notice_url = str(comp_src or lic_url).strip()
            key = (label, lic_url, notice_url)
            if key not in seen:
                seen.add(key)
                notices.append(
                    {
                        "label": label,
                        "license": lic_id,
                        "licenseURL": lic_url,
                        "noticeURL": notice_url,
                    }
                )

    return notices


def build_provenance_record(
    cand: CandidatePackage,
    provenance: Dict[str, Any],
    manifest: Dict[str, Any],
    excluded_audio: List[str],
) -> Dict[str, Any]:
    dist_meta = DISTRIBUTION_LICENSE_METADATA.get(cand.license_id, {})
    gallery_page_url = f"{GALLERY_PLACE_PREFIX}{cand.gallery_slug}/" if cand.gallery_slug else None
    provenance_detail = manifest.get("provenanceDetail") if isinstance(manifest.get("provenanceDetail"), dict) else None
    return {
        "packageID": cand.package_id,
        "kind": cand.kind,
        "title": cand.title,
        "downloadFileName": cand.file_name,
        "downloadVersion": cand.download_version,
        "appVersion": cand.app_version,
        "differsFromApp": cand.differs_from_app,
        "packageSHA256": cand.sha256,
        "distributionLicense": cand.license_id,
        "distributionLicenseName": dist_meta.get("name"),
        "distributionLicenseURL": dist_meta.get("url"),
        "distributionLicenseFullTextURL": dist_meta.get("fullTextURL"),
        "galleryPageURL": gallery_page_url,
        "reviewEvidence": cand.review_evidence,
        "creatorOrAgency": provenance.get("creatorOrAgency"),
        "requestedCredit": provenance.get("requestedCredit"),
        "sourcePageURL": provenance.get("sourcePageURL"),
        "originalAssetURL": provenance.get("originalAssetURL"),
        "provenanceLicense": provenance.get("license"),
        "provenanceRights": provenance.get("rights"),
        "modificationNotes": provenance.get("modificationNotes"),
        "aiGenerated": provenance.get("aiGenerated"),
        "aiProvider": provenance.get("aiProvider"),
        "thirdPartyNotices": _collect_third_party_notices(cand.package_id, provenance, manifest),
        "webModifications": (
            "Converted offline from the verified Gallery package to glTF, WebP and AAC audio."
            + (" Video regions were transcoded to silent H.264." if manifest.get("media") else "")
            + (" Authored transforms were mapped to glTF animation tracks." if manifest.get("ambientAnimations") else "")
            + (" Resampled the unlensed sky and converted ray, disc, turbulence and radiance tables for real-time lensing and orbital flow. Adjusted color, contrast, glow and Doppler beaming for SDR." if manifest.get("blackHole") else "")
            + (" Field geometry and motion channels were quantized and mesh-optimized. The compact variant simplifies geometry within each motion group." if manifest.get("flexibleMotion") else "")
        ),
        "excludedAudio": excluded_audio,
        "hasProvenanceDetail": bool(provenance_detail),
        "provenanceDetail": provenance_detail,
    }


def convert_baked_layers(baked_indirect: Dict[str, Any], slug: str, zf: zipfile.ZipFile, mdir: str,
                         store: AssetStore, console: Optional[Dict[str, Any]] = None) -> Optional[Dict[str, Any]]:
    baked_entities = list(baked_indirect.get("entities") or [])
    has_baked_layers = bool(baked_indirect.get("layers") or baked_indirect.get("image"))
    # Baked indirect lightmap layers
    converted_baked = None
    if baked_entities and has_baked_layers:
        mode = baked_indirect.get("mode", "radiance")
        irradiance_scale = float(baked_indirect.get("irradianceScale", 1.0))
        # Lightmaps are RGB irradiance data. Chroma subsampling turns
        # small errors into coloured blocks when lamps are scaled up.
        layers_out = []
        for layer in baked_indirect.get("layers") or []:
            l_path = f"{mdir}/{layer['image']}"
            l_bytes, lw, lh = encode_image_bytes(
                zf.read(l_path), max_width=1024, max_height=1024, fmt="WEBP", quality=92, lossless=True,
                calibrate=(lambda samples: clear_saucer_footprint(samples, console)) if console else None,
            )
            l_url = store.put_bytes(f"{slug}-light-{layer['luminaireGroupID']}", "webp", l_bytes)
            layers_out.append(
                {
                    "luminaireGroupID": layer["luminaireGroupID"],
                    "url": l_url,
                    "width": lw,
                    "height": lh,
                }
            )
        single_image_url = None
        single_w = single_h = 0
        if baked_indirect.get("image") and f"{mdir}/{baked_indirect['image']}" in zf.namelist():
            img_bytes, single_w, single_h = encode_image_bytes(
                zf.read(f"{mdir}/{baked_indirect['image']}"), max_width=1024, max_height=1024, fmt="WEBP", quality=92, lossless=True
            )
            single_image_url = store.put_bytes(f"{slug}-light-baked", "webp", img_bytes)

        if layers_out or single_image_url:
            converted_baked = {
                "entities": baked_entities,
                "mode": mode,
                "irradianceScale": irradiance_scale,
                "layers": layers_out,
                "image": {"url": single_image_url, "width": single_w, "height": single_h}
                if single_image_url
                else None,
            }
    return converted_baked


def convert_modules(room: Dict[str, Any], slug: str, zf: zipfile.ZipFile, mdir: str,
                    tmp: pathlib.Path, store: AssetStore, max_tex: int,
                    source_digest: str) -> List[Dict[str, Any]]:
    """One mesh and light rig per authored tier, not per placement.

    Keep the base Room bounds and normalized seats independent of the
    forced perspective geometry beyond the habitable space.
    """
    modules = []
    for index, spec in enumerate(room.get("repeatableModules") or []):
        stem = f"{slug}-module-{index}"
        source, model = tmp / f"module-{index}.usdz", tmp / f"module-{index}.glb"
        source.write_bytes(zf.read(f"{mdir}/{spec['model']}"))
        baked = spec.get("bakedIndirect") or {}
        layers = convert_baked_layers(baked, stem, zf, mdir, store)
        # These are shared across the entire run. Reserve the full material
        # budget for the base room, and mip down the remote architecture.
        nearest = min(math.hypot(*pose["position"]) for pose in spec["poses"])
        texture_limit = 256 if nearest >= 150 else 1024
        meta = convert_usdz_via_blender(
            source, model, tmp / f"module-{index}.json", baked_entities=baked.get("entities") or [],
            anchor_entities=[], strip_baked_emissive=bool(layers),
            max_tex=min(max_tex, texture_limit), room=True,
        )
        if source_digest == FOUR_TIERS:
            join_deck(model, index)
            meta["stats"]["glbByteCount"] = model.stat().st_size
        if model.stat().st_size >= 12 * 1024**2:
            compress_model(model, meta, room=True)
        module = {
            "id": spec["id"], "sceneUrl": store.put_file(stem, "glb", model),
            "stats": meta["stats"], "bounds": meta["bounds"], "poses": spec["poses"],
            "bakedIndirect": layers, "luminaireBindings": spec.get("luminaireBindings") or [],
            "shadowCutoffMeters": spec.get("shadowCutoffMeters"),
        }
        add_model_transfer(module, "sceneUrl", store)
        modules.append(module)
    return modules


def convert_room(
    cand: CandidatePackage,
    archive_path: pathlib.Path,
    store: AssetStore,
    max_tex: int = 2048,
) -> Tuple[Dict[str, Any], Dict[str, Any], Dict[str, Any]]:
    verified = verify_locusplace_archive(
        archive_path,
        expected_sha256=cand.sha256,
        expected_byte_count=cand.byte_count,
        expected_kind="room",
    )
    m = verified.manifest
    mdir = verified.manifest_dir
    slug = cand.package_id.replace("space.", "room-")

    with zipfile.ZipFile(archive_path, "r") as zf, tempfile.TemporaryDirectory(prefix="locus-room-") as td:
        tmp = pathlib.Path(td)

        # Extract USDZ scene
        scene_rel = m["scene"]
        usdz_member = f"{mdir}/{scene_rel}"
        usdz_local = tmp / pathlib.PurePosixPath(scene_rel).name
        usdz_local.write_bytes(zf.read(usdz_member))

        lighting = m.get("lighting") or {}
        baked_indirect = lighting.get("bakedIndirect") or {}
        baked_entities = list(baked_indirect.get("entities") or [])
        has_baked_layers = bool(baked_indirect.get("layers") or baked_indirect.get("image"))

        # Collect anchor entities for particles and luminaire proxies
        anchor_entities: Set[str] = set()
        for pe in m.get("particleEffects") or []:
            if isinstance(pe, dict) and pe.get("anchorEntity"):
                anchor_entities.add(str(pe["anchorEntity"]))
        for grp in lighting.get("luminaireGroups") or []:
            if not isinstance(grp, dict):
                continue
            proxies = grp.get("proxies") or ([grp["proxy"]] if isinstance(grp.get("proxy"), dict) else [])
            for px in proxies:
                if isinstance(px, dict) and px.get("anchorEntity"):
                    anchor_entities.add(str(px["anchorEntity"]))

        glb_local = tmp / "scene.glb"
        meta_local = tmp / "scene.meta.json"
        blender_meta = convert_usdz_via_blender(
            usdz_local,
            glb_local,
            meta_local,
            baked_entities=baked_entities,
            anchor_entities=sorted(anchor_entities),
            strip_baked_emissive=has_baked_layers,
            cab_profile=CAB_DIALS.get(cand.sha256),
            atelier=cand.sha256 == ATELIER_SOURCE,
            room=True,
            animations=m.get("ambientAnimations"),
            max_tex=max_tex,
        )
        dial = instrument_room(glb_local, cand.sha256)
        fuel = bind_firewood(glb_local, cand.sha256, m.get("particleEffects") or [])
        if glb_local.stat().st_size >= 12 * 1024**2 and not blender_meta["animationNames"]:
            compress_model(glb_local, blender_meta, room=True)
        scene_glb_url = store.put_file(f"{slug}-scene", "glb", glb_local)

        # Thumbnail
        thumb_url = None
        if m.get("thumbnail") and f"{mdir}/{m['thumbnail']}" in zf.namelist():
            t_bytes, _, _ = encode_image_bytes(
                zf.read(f"{mdir}/{m['thumbnail']}"), max_width=640, max_height=400, fmt="WEBP", quality=82
            )
            thumb_url = store.put_bytes(f"{slug}-thumb", "webp", t_bytes)

        console = CAB_DIALS[cand.sha256]["console"] if dial else None
        converted_baked = convert_baked_layers(baked_indirect, slug, zf, mdir, store, console)
        modules = convert_modules(m, slug, zf, mdir, tmp, store, max_tex, cand.sha256)
        if cand.sha256 in CAB_DIALS:
            if not converted_baked:
                raise ValueError("Cab visibility requires its original lightmap coordinates")
            contact, _, _ = encode_image_bytes(
                (tmp / "contact.png").read_bytes(), max_width=3072, max_height=3072, fmt="WEBP", quality=89
            )
            converted_baked["contactUrl"] = store.put_bytes(f"{slug}-contact", "webp", contact)

        # Room water regions (e.g. Courtyard Gallery reflecting pool, Horizon Atelier ribbon pool)
        converted_water = None
        if isinstance(m.get("water"), dict) and m["water"].get("regions"):
            regions_out = []
            for reg in m["water"]["regions"]:
                reg_copy = json.loads(json.dumps(reg))
                bed = reg_copy.get("bed")
                if isinstance(bed, dict) and bed.get("albedo") and f"{mdir}/{bed['albedo']}" in zf.namelist():
                    b_bytes, _, _ = encode_image_bytes(
                        zf.read(f"{mdir}/{bed['albedo']}"),
                        max_width=1024,
                        max_height=1024,
                        fmt="WEBP",
                        quality=84,
                        preserve_alpha=True,
                    )
                    bed["albedoUrl"] = store.put_bytes(f"{slug}-water-bed-{reg.get('id', 'r')}", "webp", b_bytes)
                regions_out.append(reg_copy)
            converted_water = {"preset": m["water"].get("preset"), "regions": regions_out}

        # Seats
        tp_meta = m["teleportCatalog"]
        house_id = tp_meta["houseID"]
        houses = (verified.teleport_catalog or {}).get("houses") or {}
        seats = houses.get(house_id) or []
        if not seats:
            raise ValueError(f"{cand.package_id}: teleport house {house_id!r} has no seats")

        if dial:
            # Frame both dials above the browser controls. This is a flat
            # camera default, never an offset to the tracked headset.
            seats = [dict(seats[0], initialPitchDegrees=-12), *seats[1:]]

        # Sound (ambient, effects, and original Room music)
        sound_out = convert_sound_block(verified.sound_manifest, zf, mdir, slug, store)

        # Feature support / degradation audit
        supported: List[str] = ["3d-geometry", "seats", "pbr-ibl"]
        degraded: List[str] = []
        if lighting.get("luminaireGroups"):
            supported.append("luminaire-groups")
        if converted_baked:
            supported.append(f"baked-{converted_baked['mode']}-lightmaps")
        if converted_water:
            supported.append("room-water")
        if m.get("particleEffects"):
            supported.append("fire-particles")
        if m.get("interactiveStates"):
            supported.append("interactive-states")
        if m.get("ambientAnimations") and blender_meta["stats"]["animationCount"] > 0:
            supported.append("ambient-animations")
        elif m.get("ambientAnimations"):
            degraded.append("ambient-animations: USD clip not present in glTF export")
        if sound_out:
            roles = {s.get("role") for s in sound_out.get("sources") or []}
            if roles & {"background", "effect"}:
                supported.append("ambient-sound")
            if "music" in roles:
                supported.append("room-music")
        if verified.excluded_audio_reasons:
            degraded.append("audio: " + "; ".join(verified.excluded_audio_reasons))
        if m.get("tvs"):
            degraded.append("room-tv: static screen quad only (widgets/browser intentionally out of scope)")
        if modules:
            supported.append("repeatable-modules")
        if m.get("atmosphericMist"):
            supported.append("atmospheric-mist")
        if m.get("flowingWater"):
            degraded.append("flowing-water: rendered via static/animated water material fallback")

        room_entry = {
            "id": cand.package_id,
            "internalId": verified.internal_id,
            "title": m.get("title") or cand.title,
            "caption": m.get("caption") or cand.description,
            "license": cand.license_id,
            "downloadVersion": cand.download_version,
            "thumbnailUrl": thumb_url,
            "sceneUrl": scene_glb_url,
            "bounds": blender_meta["bounds"],
            "stats": blender_meta["stats"],
            "anchors": blender_meta["anchors"],
            "animationNames": blender_meta["animationNames"],
            "viewForwardYawRadians": m.get("viewForwardYawRadians"),
            "viewGroundFloorOffsetMeters": m.get("viewGroundFloorOffsetMeters"),
            "viewGroundKeepOut": m.get("viewGroundKeepOut", True),
            "viewGroundFootprint": m.get("viewGroundFootprint"),
            "previewCamera": m.get("previewCamera"),
            "seats": seats,
            "seatGroups": m.get("seatGroups") or [],
            "lighting": {
                "luminaireGroups": lighting.get("luminaireGroups") or [],
                "bakedIndirect": converted_baked,
                **({"headlamp": CAB_DIALS[cand.sha256]["headlamp"]} if dial else {}),
            },
            "rendering": m.get("rendering") or {},
            "water": converted_water,
            "particleEffects": m.get("particleEffects") or [],
            "interactiveStates": m.get("interactiveStates") or [],
            "ambientAnimations": m.get("ambientAnimations") or [],
            **({"repeatableModules": modules} if modules else {}),
            "atmosphericMist": m.get("atmosphericMist"),
            "underwaterInterior": m.get("underwaterInterior"),
            "sound": sound_out,
            "features": list(cand.features),
            "support": {"supported": supported, "degraded": degraded},
            "credit": verified.provenance.get("requestedCredit") or verified.provenance.get("creatorOrAgency") or "EnterLocus.com",
        }

        prov_record = build_provenance_record(cand, verified.provenance, m, verified.excluded_audio_reasons)
        if cand.sha256 == FOUR_TIERS:
            prov_record["webModifications"] += (
                " Instanced four published architectural sections at the authored transforms."
                " Closed the leading paving joints, aligned the marble UVs and rebalanced the lantern lightmaps."
            )
        if cand.sha256 == ATELIER_SOURCE:
            prov_record["webModifications"] += (
                " Six books were detailed with original procedural cloth, paper, binding"
                " geometry and cover art. Seven plants were remodelled with original"
                " meshes, textures and leaf movement. The lanterns use new procedural"
                " diffuser textures and fitted metalwork. Refined the"
                " rug edge, small clearances and shadows on the deck, floor and tables."
            )
        if fuel:
            prov_record["webModifications"] += " Charred logs are bound to their burner for reactive surface shading."
        if dial:
            prov_record["webModifications"] += " The cab speedometer hand was separated and rigged to follow the route clock. The window rim was extended into a transparent rain surface. The cup was set back on the console and its contact and lamp lighting were corrected. Rebuilt twelve curtain ties with original swept cords, turned brass and procedural textiles. Recut eight seat panels, fitted piping, restored the headlamp and distributed local lamplight over porcelain and flowers."
        matrix_record = {
            "id": cand.package_id,
            "kind": "room",
            "title": room_entry["title"],
            "status": "supported",
            "license": cand.license_id,
            "downloadVersion": cand.download_version,
            "appVersion": cand.app_version,
            "differsFromApp": cand.differs_from_app,
            "glbBytes": blender_meta["stats"]["glbByteCount"],
            "triangles": blender_meta["stats"]["triangleCount"],
            "seats": len(seats),
            "supported": supported,
            "degraded": degraded,
        }
        return room_entry, prov_record, matrix_record


def shoreline_glb(source: bytes, source_hash: str = "") -> bytes:
    """Only the render mesh and its atlas UVs. Calibration stays in the package."""
    mesh = json.loads(source)
    points, uv, indices = mesh["positionsMeters"], mesh["textureUV"], mesh["indices"]
    if (mesh["formatVersion"] != 1 or not 3 <= len(points) <= 250000 or
            len(uv) != len(points) or not 0 < len(indices) <= 750000 or len(indices) % 3 or
            not all(type(i) is int and 0 <= i < len(points) for i in indices)):
        raise ValueError("Invalid water contact mesh")
    for rows, dimensions in ((points, 3), (uv, 2)):
        if any(not isinstance(row, list) or len(row) != dimensions or
               not all(type(v) in (int, float) and math.isfinite(v) and abs(v) < 1e10 for v in row)
               for row in rows):
            raise ValueError("Invalid water contact coordinates")
    if source_hash == PALM_ATLAS:
        rig_palm(mesh)
        indices = mesh["indices"]
    payload = bytearray()
    views, accessors = [], []

    def append(rows, size, component, kind, fmt):
        start = len(payload)
        for row in rows:
            payload.extend(struct.pack(fmt, *row))
        views.append(dict(buffer=0, byteOffset=start, byteLength=len(payload)-start))
        accessors.append(dict(bufferView=len(views)-1, componentType=component, type=kind, count=size))

    append(points, len(points), 5126, "VEC3", "<3f")
    accessors[0].update(min=list(map(min, zip(*points))), max=list(map(max, zip(*points))))
    append(uv, len(uv), 5126, "VEC2", "<2f")
    append(((i,) for i in indices), len(indices), 5125, "SCALAR", "<I")
    doc = dict(asset=dict(version="2.0"), buffers=[dict(byteLength=len(payload))],
               bufferViews=views, accessors=accessors, scene=0, scenes=[dict(nodes=[0])],
               nodes=[dict(mesh=0)], meshes=[dict(primitives=[dict(
                   attributes=dict(POSITION=0, TEXCOORD_0=1), indices=2)])])
    header = json.dumps(doc, separators=(",", ":"), allow_nan=False).encode()
    header += b" " * (-len(header) % 4)
    return (struct.pack("<4sIII4s", b"glTF", 2, 28+len(header)+len(payload), len(header), b"JSON")
            + header + struct.pack("<I4s", len(payload), b"BIN\0") + payload)


def encode_shore_bed(data: bytes) -> Tuple[bytes, int, int]:
    """Lossless RG8 data, high byte first. Browser PNG decoding would truncate to 8 bits."""
    if len(data) < 26 or data[24:26] != b"\x10\x00":
        raise ValueError("Shore bed must be a 16-bit grayscale PNG")
    with Image.open(io.BytesIO(data), formats=["PNG"]) as im:
        if max(im.size) > 4096:
            raise ValueError("Shore bed exceeds the Web texture limit")
        return im.convert("I").tobytes("raw", "I;16B"), im.width, im.height


def convert_field(field: Dict[str, Any], zf: zipfile.ZipFile, mdir: str, tmp: pathlib.Path,
                  slug: str, store: AssetStore) -> Dict[str, Any]:
    """Batch animated triangle fields into independently decodable buffers."""
    path = tmp / "input.lfm"
    path.write_bytes(zf.read(f"{mdir}/{field['path']}"))

    def encode(compact: bool) -> Dict[str, Any]:
        args = ["node", str(SCRIPT_DIR / "pack_field.mjs"), str(path), str(tmp)]
        prefix = f"{slug}-motion"
        if compact:
            args.append("--compact")
            prefix += "-compact"
        process = subprocess.run(args, text=True, stdout=subprocess.PIPE, check=True)
        meta = json.loads(process.stdout)
        urls = [store.put_file(f"{prefix}-{i}", "bin", tmp / f"field-{i}.bin")
                for i in range(meta["files"])]
        return dict(urls=urls, triangles=meta["triangles"])

    result = encode(False)
    if result["triangles"] > 500000:
        result["compact"] = encode(True)
    result.update(underwater=field.get("underwater"), speed=field.get("speed", 1),
                  spanMeters=field.get("spanMeters", [8, 8]))
    return result


def convert_media(media: Dict[str, Any], zf: zipfile.ZipFile, mdir: str, tmp: pathlib.Path,
                  slug: str, store: AssetStore) -> Dict[str, Any]:
    """Convert spatial patches, preserving the atlas and its feather mask.

    The public Web audio allowlist is independent. Never retain an embedded
    audio stream, even if it has been muted in the original package.
    """
    if media.get("version") != 1 or media.get("dayNight") or not media.get("mask"):
        raise ValueError("Unsupported panorama movie mapping")
    sources = media["sources"]
    regions = media["regions"]
    if not (1 <= len(sources) <= 2 and 1 <= len(regions) <= 4):
        raise ValueError("Unsupported video atlas dimensions")
    urls = []
    ids = [s["id"] for s in sources]
    for i, source in enumerate(sources):
        video = tmp / ("media-%d.mp4" % i)
        video.write_bytes(zf.read(f"{mdir}/{source['video']}"))
        result = tmp / ("web-%d.mp4" % i)
        # H.264/4:2:0 for hardware decode on Safari and headset browsers.
        # Keep even the largest panoramic atlas below UHD decoder width.
        subprocess.run(["ffmpeg", "-nostdin", "-v", "error", "-i", str(video), "-map", "0:v:0",
                        "-map_metadata", "-1", "-an", "-sn", "-dn", "-vf",
                        "scale=w=min(3072\\,iw):h=-2:flags=lanczos,setsar=1",
                        "-c:v", "libx264", "-pix_fmt", "yuv420p", "-threads", "6",
                        "-crf", "17", "-preset", "fast", "-movflags", "+faststart",
                        "-maxrate", "16000k", "-bufsize", "16000k", str(result)], check=True)
        if result.stat().st_size > 25 * 1024 * 1024:
            raise ValueError("Compressed panorama region exceeds Pages per-file limit")
        urls.append(store.put_file(f"{slug}-region-{i}", "mp4", result))
    out_regions = []
    for r in regions:
        out_regions.append(dict(source=ids.index(r["source"]), bounds=r["bounds"],
                                mappingBounds=r.get("mappingBounds", r["bounds"]),
                                sourceRect=r.get("sourceRect", [0, 0, 1, 1])))
    mask = store.put_bytes(f"{slug}-motion-mask", "png", zf.read(f"{mdir}/{media['mask']}"))
    return dict(maskUrl=mask, urls=urls, regions=out_regions)


def convert_view(
    cand: CandidatePackage,
    archive_path: pathlib.Path,
    store: AssetStore,
    max_midground_tex: int = 2048,
    adapt_midground: Optional[Callable[[pathlib.Path], None]] = None,
    skyline: Optional[bytes] = None,
) -> Tuple[Dict[str, Any], Dict[str, Any], Dict[str, Any]]:
    verified = verify_locusplace_archive(
        archive_path,
        expected_sha256=cand.sha256,
        expected_byte_count=cand.byte_count,
        expected_kind="view",
    )
    m = verified.manifest
    mdir = verified.manifest_dir
    slug = cand.package_id.replace("destination.", "view-")

    with zipfile.ZipFile(archive_path, "r") as zf, tempfile.TemporaryDirectory(prefix="locus-view-") as td:
        tmp = pathlib.Path(td)

        # Main panorama: 4096x2048 universal WebP + optional 8192x4096 high-res desktop WebP
        pano = m["panorama"]
        hole = m.get("blackHole")
        plate = hole["skyTexture"] if hole else pano["path"]
        pano_raw = zf.read(f"{mdir}/{plate}")
        pano_4k_bytes, p4w, p4h = encode_image_bytes(pano_raw, max_width=4096, max_height=2048, fmt="WEBP", quality=92 if hole else 86)
        pano_4k_url = store.put_bytes(f"{slug}-pano-4k", "webp", pano_4k_bytes)

        pano_8k_url = None
        if int(pano.get("width", 0)) >= 6144:
            pano_8k_bytes, _, _ = encode_image_bytes(pano_raw, max_width=8192, max_height=4096, fmt="WEBP", quality=94 if hole else 82)
            pano_8k_url = store.put_bytes(f"{slug}-pano-8k", "webp", pano_8k_bytes)

        # Thumbnail
        thumb_url = None
        if m.get("thumbnail") and f"{mdir}/{m['thumbnail']}" in zf.namelist():
            t_bytes, _, _ = encode_image_bytes(
                zf.read(f"{mdir}/{m['thumbnail']}"), max_width=640, max_height=360, fmt="WEBP", quality=82
            )
            thumb_url = store.put_bytes(f"{slug}-thumb", "webp", t_bytes)

        # IBL map (or derive a crisp 512x256 fallback from panorama)
        env = json.loads(json.dumps(m.get("environment") or {}))
        ibl_rel = env.get("imageBasedLight")
        if ibl_rel and f"{mdir}/{ibl_rel}" in zf.namelist():
            ibl_raw = zf.read(f"{mdir}/{ibl_rel}")
        else:
            ibl_raw = pano_raw
        ibl_bytes, _, _ = encode_image_bytes(ibl_raw, max_width=512, max_height=256, fmt="WEBP", quality=85)
        ibl_url = store.put_bytes(f"{slug}-ibl", "webp", ibl_bytes)
        env["iblUrl"] = ibl_url

        supported: List[str] = ["equirectangular-panorama", "ibl"]
        degraded: List[str] = []

        # SunPath & day/night assets
        painted = cand.sha256 == PAINTED_COAST
        sky_out = journey_sky(env) if painted else None
        sun_path = env.get("sunPath")
        if isinstance(sun_path, dict):
            supported.append("day-night-sun-path")
            disc = sun_path.get("disc")
            if skyline is not None and isinstance(disc, dict):
                disc.pop("skyMask", None)
            elif isinstance(disc, dict) and disc.get("skyMask") and f"{mdir}/{disc['skyMask']}" in zf.namelist():
                dm_bytes, _, _ = encode_image_bytes(
                    zf.read(f"{mdir}/{disc['skyMask']}"), max_width=2048, max_height=1024, fmt="WEBP", quality=90, grayscale=True
                )
                disc["skyMaskUrl"] = store.put_bytes(f"{slug}-sun-mask", "webp", dm_bytes)
            pblend = sun_path.get("panoramaBlend")
            if isinstance(pblend, dict) and pblend.get("path") and f"{mdir}/{pblend['path']}" in zf.namelist():
                nb_bytes, _, _ = encode_image_bytes(
                    zf.read(f"{mdir}/{pblend['path']}"), max_width=4096, max_height=2048, fmt="WEBP", quality=84
                )
                pblend["url"] = store.put_bytes(f"{slug}-pano-night", "webp", nb_bytes)
                supported.append("day-night-panorama-blend")
        elif (env.get("directSun") or {}).get("enabled"):
            supported.append("direct-sun")

        # Procedural Sky (stars / aurora / moon / mask)
        if painted:
            supported.extend(["painted-horizon", "procedural-stars"])
        elif isinstance(m.get("sky"), dict):
            sky_out = json.loads(json.dumps(m["sky"]))
            if skyline is not None:
                sky_out.pop("mask", None)
                sky_out["skylineUrl"] = store.put_bytes(f"{slug}-skyline", "bin", skyline)
            elif sky_out.get("mask") and f"{mdir}/{sky_out['mask']}" in zf.namelist():
                sm_bytes, _, _ = encode_image_bytes(
                    zf.read(f"{mdir}/{sky_out['mask']}"), max_width=2048, max_height=1024, fmt="WEBP", quality=90, grayscale=True
                )
                sky_out["maskUrl"] = store.put_bytes(f"{slug}-sky-mask", "webp", sm_bytes)
            supported.append("procedural-sky")
            if sky_out.get("aurora"):
                supported.append("procedural-aurora")
            if sky_out.get("moon"):
                supported.append("procedural-moon")

        # Animated painted clouds
        clouds_out = None
        if isinstance(m.get("clouds"), dict):
            clouds_out = json.loads(json.dumps(m["clouds"]))
            if clouds_out.get("mask") and f"{mdir}/{clouds_out['mask']}" in zf.namelist():
                cm_bytes, _, _ = encode_image_bytes(
                    zf.read(f"{mdir}/{clouds_out['mask']}"), max_width=2048, max_height=1024, fmt="WEBP", quality=88, grayscale=True
                )
                clouds_out["maskUrl"] = store.put_bytes(f"{slug}-clouds-mask", "webp", cm_bytes)
            if clouds_out.get("fill") and f"{mdir}/{clouds_out['fill']}" in zf.namelist():
                cf_bytes, _, _ = encode_image_bytes(
                    zf.read(f"{mdir}/{clouds_out['fill']}"), max_width=2048, max_height=1024, fmt="WEBP", quality=84
                )
                clouds_out["fillUrl"] = store.put_bytes(f"{slug}-clouds-fill", "webp", cf_bytes)
            supported.append("animated-clouds")

        # Celestial body (e.g., Earth from Space)
        celestial_out = None
        if isinstance(m.get("celestial"), dict):
            celestial_out = json.loads(json.dumps(m["celestial"]))
            for field, suffix, alpha, maxw in [
                ("backgroundPanorama", "cel-bg", False, 4096),
                ("dayTexture", "cel-day", False, 4096),
                ("nightTexture", "cel-night", False, 4096),
                ("cloudTexture", "cel-clouds", True, 4096),
            ]:
                rel = celestial_out.get(field)
                if rel and f"{mdir}/{rel}" in zf.namelist():
                    c_bytes, _, _ = encode_image_bytes(
                        zf.read(f"{mdir}/{rel}"), max_width=maxw, max_height=maxw // 2, fmt="WEBP", quality=86, preserve_alpha=alpha
                    )
                    celestial_out[f"{field}Url"] = store.put_bytes(f"{slug}-{suffix}", "webp", c_bytes)
            supported.append("3d-celestial-body")

        # NearOrbit (e.g., Low Orbit Earth) -> fallback panorama + optional global day/night/cloud sphere
        near_orbit_out = None
        if isinstance(m.get("nearOrbit"), dict):
            near_orbit_out = {
                "version": m["nearOrbit"].get("version"),
                "altitudeKilometers": m["nearOrbit"].get("altitudeKilometers"),
                "rotationPeriodSeconds": m["nearOrbit"].get("rotationPeriodSeconds"),
            }
            degraded.append("near-orbit: rendered with full-resolution orbital panorama fallback (tiled orbital streaming omitted on web)")

        black_hole_out = None
        if hole:
            black_hole_out = convert_hole(hole, lambda path: zf.read(f"{mdir}/{path}"), store, slug)
            supported.extend(["schwarzschild-lensing", "accretion-disc"])

        # CloudSea (e.g., Celestial Cloud Sea)
        cloud_sea_out = None
        if isinstance(m.get("cloudSea"), dict):
            cloud_sea_out = m["cloudSea"]
            supported.append("cloud-sea-procedural-horizon")
            degraded.append("cloud-sea: rendered with procedural atmospheric cloud-sea shader approximation")

        # View Water (root water or legacy midground.water)
        water_out = None
        if isinstance(m.get("water"), dict) and m["water"].get("regions"):
            regions_out = []
            for reg in m["water"]["regions"]:
                rc = json.loads(json.dumps(reg))
                blend = rc.get("blend")
                if (not rc.get("contactCalibration") and isinstance(blend, dict)
                        and blend.get("panoramaMask") and f"{mdir}/{blend['panoramaMask']}" in zf.namelist()):
                    wm_bytes, _, _ = encode_image_bytes(
                        zf.read(f"{mdir}/{blend['panoramaMask']}"), max_width=2048, max_height=1024, fmt="WEBP", quality=90, grayscale=True
                    )
                    blend["panoramaMaskUrl"] = store.put_bytes(f"{slug}-water-mask-{rc.get('id', 'r')}", "webp", wm_bytes)
                bed = rc.get("bed")
                if isinstance(bed, dict) and bed.get("albedo") and f"{mdir}/{bed['albedo']}" in zf.namelist():
                    wb_bytes, _, _ = encode_image_bytes(
                        zf.read(f"{mdir}/{bed['albedo']}"), max_width=1024, max_height=1024, fmt="WEBP", quality=84, preserve_alpha=True
                    )
                    bed["albedoUrl"] = store.put_bytes(f"{slug}-water-bed-{rc.get('id', 'r')}", "webp", wb_bytes)
                # The original water mask is in source-photo space. The authored
                # coverage belongs to the cleaned background and 3D shore.
                cc = rc.get("contactCalibration")
                if isinstance(cc, dict):
                    mesh = shoreline_glb(zf.read(f"{mdir}/{cc['landMesh']}"), cand.sha256)
                    cc["landMeshUrl"] = store.put_bytes(f"{slug}-contact-land", "glb", mesh)
                    for key, quality in (("landTexture", 95), ("waterCoverage", 100)):
                        data, _, _ = encode_image_bytes(
                            zf.read(f"{mdir}/{cc[key]}"), max_width=4096, max_height=2048,
                            fmt="WEBP", quality=quality, preserve_alpha=True
                        )
                        cc[key + "Url"] = store.put_bytes(f"{slug}-contact-{key}", "webp", data)
                    if cc.get("reflectionPanorama"):
                        data, _, _ = encode_image_bytes(
                            zf.read(f"{mdir}/{cc['reflectionPanorama']}"), max_width=2048, max_height=1024,
                            fmt="WEBP", quality=88
                        )
                        cc["reflectionPanoramaUrl"] = store.put_bytes(f"{slug}-reflection", "webp", data)
                    supported.append("water-contact-land")
                regions_out.append(rc)
            water_out = {"preset": m["water"].get("preset"), "regions": regions_out}
            supported.append("animated-water")

        # Shore
        shore_out = None
        if isinstance(m.get("shore"), dict):
            shore_out = json.loads(json.dumps(m["shore"]))
            if shore_out.get("version") != 1:
                raise ValueError("Unsupported shore version")
            bed = shore_out.get("bed")
            if bed is not None:
                raw, w, h = encode_shore_bed(zf.read(f"{mdir}/{bed.pop('path')}"))
                bed.update(url=store.put_bytes(f"{slug}-shore-bed", "bin", raw), width=w, height=h)
            supported.append("animated-shore-water")
            degraded.append("shore: analytic breakers and swash, no shallow-water simulation")

        # Fireflies & pointLights
        fireflies_out = m.get("fireflies") or []
        if fireflies_out:
            supported.append("fireflies")

        point_lights_out = None
        if isinstance(m.get("pointLights"), dict) and m["pointLights"].get("table"):
            pl_path = f"{mdir}/{m['pointLights']['table']}"
            if pl_path in zf.namelist():
                point_lights_out = json.loads(zf.read(pl_path).decode("utf-8"))
                supported.append("point-lights")

        # Media (panorama-mapped video regions like emerald-grotto / desert-canyon-oasis / graniteperch)
        media_out = None
        if m.get("media"):
            media_out = convert_media(m["media"], zf, mdir, tmp, slug, store)
            supported.append("media-video-regions")

        # Midground 3D USDZ -> GLB
        midground_out = None
        if isinstance(m.get("midground"), dict):
            mg = json.loads(json.dumps(m["midground"]))
            if mg.get("path") and f"{mdir}/{mg['path']}" in zf.namelist():
                mg_usdz = tmp / pathlib.PurePosixPath(mg["path"]).name
                mg_usdz.write_bytes(zf.read(f"{mdir}/{mg['path']}"))
                mg_glb = tmp / "midground.glb"
                mg_meta = tmp / "midground.meta.json"
                mg_info = convert_usdz_via_blender(
                    mg_usdz,
                    mg_glb,
                    mg_meta,
                    baked_entities=[],
                    anchor_entities=[],
                    strip_baked_emissive=False,
                    max_tex=max_midground_tex,
                    max_triangles=0,
                    animations=m.get("ambientAnimations"),
                )
                if adapt_midground is not None:
                    adapt_midground(mg_glb)
                blades = prepare_grass(mg_glb, cand.sha256)
                if blades:
                    mg_info["stats"]["windBlades"] = blades
                    supported.append("meadow-wind")
                compress_model(mg_glb, mg_info)
                if painted:
                    mark_illuminated_panels(mg_glb)
                    mg_info["stats"]["glbByteCount"] = mg_glb.stat().st_size
                mg["glbUrl"] = store.put_file(f"{slug}-midground", "glb", mg_glb)
                mg["bounds"] = mg_info["bounds"]
                mg["stats"] = mg_info["stats"]
                mg["animationNames"] = mg_info["animationNames"]
                supported.append("3d-midground")
                if m.get("ambientAnimations"):
                    if mg["animationNames"]:
                        supported.append("view-animation")
                    else:
                        degraded.append("view-animation: no matching USD transform samples")
                if mg.get("windSway"):
                    supported.append("midground-wind-sway")
                if mg.get("textureFlow"):
                    supported.append("midground-texture-flow")
            midground_out = mg

        field_out = None
        if m.get("flexibleMotion"):
            with tempfile.TemporaryDirectory() as field_temp:
                field_out = convert_field(m["flexibleMotion"], zf, mdir,
                                          pathlib.Path(field_temp), slug, store)
            supported.append("flexible-motion")
            if field_out.get("underwater"):
                supported.append("underwater")

        # Sound (ambient, effects, and original Room music)
        sound_out = convert_sound_block(verified.sound_manifest, zf, mdir, slug, store)
        if sound_out:
            supported.append("ambient-sound")

        view_entry = {
            "id": cand.package_id,
            "internalId": verified.internal_id,
            "title": m.get("title") or cand.title,
            "caption": m.get("caption") or cand.description,
            "license": cand.license_id,
            "downloadVersion": cand.download_version,
            "thumbnailUrl": thumb_url,
            "panorama": {
                "url": pano_4k_url,
                "url8k": pano_8k_url,
                "width": p4w,
                "height": p4h,
                "sourceWidth": pano.get("width"),
                "sourceHeight": pano.get("height"),
                "initialYawDegrees": float(pano.get("initialYawDegrees", 0.0)),
            },
            "skyRadiusMeters": float(m.get("skyRadiusMeters", 500.0)),
            "environment": env,
            "sky": sky_out,
            "clouds": clouds_out,
            "celestial": celestial_out,
            "nearOrbit": near_orbit_out,
            "blackHole": black_hole_out,
            "cloudSea": cloud_sea_out,
            "water": water_out,
            "shore": shore_out,
            "fireflies": fireflies_out,
            "pointLights": point_lights_out,
            "midground": midground_out,
            "media": media_out,
            "flexibleMotion": field_out,
            "ambientAnimations": m.get("ambientAnimations") or [],
            "sound": sound_out,
            "features": list(cand.features),
            "support": {"supported": supported, "degraded": degraded},
            "credit": verified.provenance.get("requestedCredit") or verified.provenance.get("creatorOrAgency") or "Locus",
        }

        prov_record = build_provenance_record(cand, verified.provenance, m, verified.excluded_audio_reasons)
        if painted:
            prov_record["webModifications"] += (
                " Added a time-of-day grade, moving sunlight and a night sky over the"
                " original painted horizon. Selected window and lantern charts retain"
                " a warm glow in the landscape and its water reflection after dark. Added the beacon and graded the underwater light pattern."
            )
        if cand.sha256 in FESCUE:
            prov_record["webModifications"] += " Smoothed near-field blades and added shorter grass shoots, root weights for wind and translucent lighting. Preserved shared terrain edges for drifting snow."
        if cand.sha256 == PALM_ATLAS:
            prov_record["webModifications"] += " Repaired a shadow gap, isolated cutout and palm trunk in the contact mesh. Subdivided long slopes and reprojected canopy depths for head motion. Extended the backshore with a procedural bank, scrub and submerged reef."
        matrix_record = {
            "id": cand.package_id,
            "kind": "view",
            "title": view_entry["title"],
            "status": "supported",
            "license": cand.license_id,
            "downloadVersion": cand.download_version,
            "appVersion": cand.app_version,
            "differsFromApp": cand.differs_from_app,
            "has8k": bool(pano_8k_url),
            "hasMidground": bool(midground_out and midground_out.get("glbUrl")),
            "hasSound": bool(sound_out),
            "supported": supported,
            "degraded": degraded,
        }
        return view_entry, prov_record, matrix_record


def main() -> None:
    parser = argparse.ArgumentParser(description="Download, verify, and convert approved Locus packages to static web CDN.")
    parser.add_argument("--profile", choices=("slice", "all"), default="slice")
    parser.add_argument("--ids", nargs="*", help="Explicit packageIDs to build (overrides --profile)")
    parser.add_argument("--support-repo", type=pathlib.Path, default=pathlib.Path("../locus-support"))
    parser.add_argument("--live-catalog", action="store_true", help="Fetch gallery.json & place-examples.json over HTTPS")
    parser.add_argument("--cache-dir", type=pathlib.Path, default=pathlib.Path(".cache/packages"))
    parser.add_argument("--out-dir", type=pathlib.Path, default=pathlib.Path("public/cdn"))
    parser.add_argument("--sky-sources", type=pathlib.Path,
                        help="Local directory with the four pinned NASA SVS source maps")
    parser.add_argument("--max-room-tex", type=int, default=2048)
    parser.add_argument("--max-midground-tex", type=int, default=2048)
    args = parser.parse_args()

    if args.live_catalog:
        gallery = load_json_from_url("https://enterlocus.com/data/gallery.json")
        examples = load_json_from_url("https://enterlocus.com/data/place-examples.json")
    else:
        gallery = load_json_from_git(args.support_repo, "origin/main:data/gallery.json")
        examples = load_json_from_git(args.support_repo, "origin/main:data/place-examples.json")
    reviews = load_json_from_git(args.support_repo, "origin/main:.github/place-redistribution.json")

    filtered = filter_eligible_packages(gallery, examples, reviews)
    by_id = {c.package_id: c for c in filtered.eligible}

    if args.ids:
        target_ids = args.ids
    elif args.profile == "slice":
        target_ids = SLICE_IDS
    else:
        target_ids = [c.package_id for c in filtered.eligible]

    selected: List[CandidatePackage] = []
    skipped: List[Dict[str, Any]] = []
    for pid in target_ids:
        cand = by_id.get(pid)
        if cand is None:
            skipped.append({"packageID": pid, "reason": "rejected by hard asset boundary"})
            continue
        selected.append(cand)

    args.out_dir.mkdir(parents=True, exist_ok=True)
    store = AssetStore(args.out_dir)

    rooms_out: List[Dict[str, Any]] = []
    views_out: List[Dict[str, Any]] = []
    attributions_out: List[Dict[str, Any]] = []
    matrix_entries: List[Dict[str, Any]] = []

    cache_meta_dir = args.cache_dir / "converted" / PIPELINE_CACHE_VER
    cache_meta_dir.mkdir(parents=True, exist_ok=True)

    def collect_asset_refs(obj: Any) -> List[str]:
        refs: List[str] = []
        if isinstance(obj, dict):
            for v in obj.values():
                refs.extend(collect_asset_refs(v))
        elif isinstance(obj, list):
            for x in obj:
                refs.extend(collect_asset_refs(x))
        elif isinstance(obj, str) and obj.startswith("assets/"):
            refs.append(obj)
        return refs

    print(f"Building Locus Web CDN ({args.profile}): {len(selected)} approved packages -> {args.out_dir}", flush=True)
    for idx, cand in enumerate(selected, 1):
        print(f"[{idx}/{len(selected)}] {cand.kind.upper()} {cand.package_id} ({cand.file_name})...", flush=True)
        max_tex = args.max_room_tex if cand.kind == "room" else args.max_midground_tex
        recipe = ".dial14" if cand.sha256 in CAB_DIALS else ""
        if cand.sha256 in FIREWOOD:
            recipe = ".fuel1"
        if cand.sha256 == PAINTED_COAST:
            recipe = ".harbour2"
        if cand.sha256 == ATELIER_SOURCE:
            recipe += ".folio1.botanical2.lantern2"
        if cand.sha256 in FESCUE:
            recipe = ".field3"
        if cand.sha256 == PALM_ATLAS:
            recipe = ".palm3"
        if cand.kind == "room":
            recipe += ".geo1"
            if "repeatable-modules" in cand.features:
                recipe += ".modules2"
        cache_file = cache_meta_dir / f"{cand.package_id}.{cand.sha256[:12]}.{max_tex}{recipe}.json"
        if cache_file.exists():
            try:
                cached = json.loads(cache_file.read_text(encoding="utf-8"))
                motion = cached["entry"].get("flexibleMotion") or {}
                if motion.get("triangles", 0) > 500000 and not motion.get("compact"):
                    raise ValueError("Rebuild to include the handheld motion profile")
                refs = collect_asset_refs(cached["entry"])
                cached_hashes = cached.get("assetHashes")
                if isinstance(cached_hashes, dict) and store.mark_existing(refs, expected_hashes=cached_hashes):
                    if cand.kind == "room":
                        rooms_out.append(cached["entry"])
                    else:
                        views_out.append(cached["entry"])
                    attributions_out.append(cached["prov"])
                    matrix_entries.append(cached["mat"])
                    print(f"  CACHED {cand.package_id} ({len(refs)} assets verified)", flush=True)
                    continue
            except Exception:
                pass
        try:
            archive_path = download_package(cand, args.cache_dir)
            if cand.kind == "room":
                entry, prov, mat = convert_room(cand, archive_path, store, max_tex=args.max_room_tex)
                rooms_out.append(entry)
            else:
                entry, prov, mat = convert_view(cand, archive_path, store, max_midground_tex=args.max_midground_tex)
                views_out.append(entry)
            attributions_out.append(prov)
            matrix_entries.append(mat)
            entry_refs = collect_asset_refs(entry)
            asset_hashes = {rel: store.hashes[rel] for rel in entry_refs if rel in store.hashes}
            cache_file.write_text(
                json.dumps(
                    {"entry": entry, "prov": prov, "mat": mat, "assetHashes": asset_hashes},
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            print(f"  OK {cand.package_id}: supported={mat['supported']}", flush=True)
        except Exception as exc:
            print(f"  SKIP {cand.package_id}: {exc}", flush=True)
            skipped.append({"packageID": cand.package_id, "reason": str(exc)})

    # Prefer Horizon Atelier + Tropical Shallow Bay as default showcase pair when available
    # (crystal-clear architectural glass, warm timber deck + Adirondack chairs, seamless ocean water
    # horizon, 24h day/night sunPath, spatial ambient surf audio, 9 grouped seats, 7 luminaire groups,
    # interactive hearth fire, and fast <5 MB GLB load across desktop, mobile, and Quest 3).
    default_room = (
        "space.horizon-atelier"
        if any(r["id"] == "space.horizon-atelier" for r in rooms_out)
        else (rooms_out[0]["id"] if rooms_out else "")
    )
    default_view = (
        "destination.tropical-shallow-bay"
        if any(v["id"] == "destination.tropical-shallow-bay" for v in views_out)
        else (
            "destination.alpine-ridge"
            if any(v["id"] == "destination.alpine-ridge" for v in views_out)
            else (views_out[0]["id"] if views_out else "")
        )
    )

    # A delivery transform after the asset cache, including cache hits.
    for room in rooms_out:
        add_model_transfer(room, "sceneUrl", store)
    for view in views_out:
        if view.get("midground"):
            add_model_transfer(view["midground"], "glbUrl", store)
        if view.get("flexibleMotion"):
            add_field_transfer(view["flexibleMotion"], store)

    # Editorial shortcuts only. Loading and rendering always use the two
    # independent manifests, just as if the user had selected them manually.
    journeys = [
        {"roomId": rid, "viewId": vid}
        for rid, vid in [("space.ocean-line-car", "destination.ocean-line")]
        if any(r["id"] == rid for r in rooms_out)
        and any(v["id"] == vid and (v.get("midground") or {}).get("animationNames") for v in views_out)
    ]
    catalog = {
        "journeys": journeys,
        "schemaVersion": 1,
        "profile": args.profile,
        "defaultRoomId": default_room,
        "defaultViewId": default_view,
        "rooms": rooms_out,
        "views": views_out,
    }
    if args.sky_sources:
        catalog["sharedSky"], sky_notes = convert_maps(args.sky_sources, store, encode_image_bytes)
    (args.out_dir / "catalog.json").write_text(json.dumps(catalog, indent=2, ensure_ascii=False), encoding="utf-8")

    attributions = {
        "schemaVersion": 1,
        "codeLicense": "Apache-2.0",
        "notice": "Source code is Apache-2.0. Place content assets retain their respective CC BY 4.0, Locus Example License v1.1, and third-party terms.",
        "licenses": {
            "code": {
                "identifier": "Apache-2.0",
                "url": "https://www.apache.org/licenses/LICENSE-2.0",
            },
            "content": DISTRIBUTION_LICENSE_METADATA,
            "assetRightsURL": "https://enterlocus.com/asset-rights/",
        },
        "items": attributions_out,
    }
    if args.sky_sources:
        attributions["sharedSky"] = sky_notes
    (args.out_dir / "attributions.json").write_text(
        json.dumps(attributions, indent=2, ensure_ascii=False), encoding="utf-8"
    )

    support_matrix = {
        "schemaVersion": 1,
        "profile": args.profile,
        "eligiblePoolCounts": {
            "rooms": sum(1 for c in filtered.eligible if c.kind == "room"),
            "views": sum(1 for c in filtered.eligible if c.kind == "view"),
        },
        "builtCounts": {
            "rooms": len(rooms_out),
            "views": len(views_out),
        },
        "totalAssetBytes": sum(store.written.values()),
        "entries": matrix_entries,
        "skipped": skipped,
        "boundaryExcludedCount": len(filtered.excluded),
    }
    (args.out_dir / "support-matrix.json").write_text(
        json.dumps(support_matrix, indent=2, ensure_ascii=False), encoding="utf-8"
    )

    pruned = store.prune_unreferenced()
    total_mb = sum(store.written.values()) / 1048576.0
    print(
        f"\nDone! Built {len(rooms_out)} Rooms × {len(views_out)} Views "
        f"({len(store.written)} content-hashed assets, {total_mb:.1f} MB total, {len(skipped)} skipped, {pruned} pruned)."
    )


if __name__ == "__main__":
    main()
