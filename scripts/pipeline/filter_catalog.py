#!/usr/bin/env python3
"""Strict hard-boundary filter and Package-v2 integrity verifier for Locus Web.

Enforces the open-distribution asset boundary:
  1. Listed in gallery.json with access == "free" (excludes Supporter/paid/unlisted).
  2. Listed in place-examples.json matching packageID (excludes upcoming & native app builds).
  3. Recorded in place-redistribution.json with matching role, license, byteCount, sha256,
     canonical public URL, and non-empty review evidence.
  4. Verifies archive bytes (size + SHA-256), locusplace.json envelope + per-file SHA-256
     + canonical contentHash, path confinement (no zip-slip), provenance.json, restricted
     asset markers, and excludes all Room music tracks.
"""

from __future__ import annotations

import dataclasses
import hashlib
import json
import pathlib
import re
import subprocess
import urllib.request
import zipfile
from typing import Any, Dict, List, Optional, Tuple

PUBLIC_EXAMPLES_PREFIX = "https://media.enterlocus.net/examples/"
KEY_PATTERN = re.compile(r"^(?:space|destination)\.[a-z0-9.-]+/[A-Za-z0-9][A-Za-z0-9._-]*$")
VERSION_RE = re.compile(r"-(\d+\.\d+\.\d+)\.locusplace$")
MUSIC_STEM_RE = re.compile(r"(?:^|[-_.])music(?:$|[-_.])", re.IGNORECASE)

# Known third-party restricted markers that must never appear in open-web packages
RESTRICTED_MARKERS = (
    b"megascans",
    b"quixel",
    b"cgtrader",
    b"everyplant",
    b"fab.com",
    b"fab standard",
    b"asset library/fab",
    b"asset library\\fab",
    b"wetlandplantsset",
    b"freshwater_plant",
)

APPROVED_LICENSES = {
    "CC-BY-4.0",
    "LicenseRef-EnterLocus-Example",
}


@dataclasses.dataclass(frozen=True)
class CandidatePackage:
    package_id: str
    kind: str  # "room" | "view"
    title: str
    description: str
    license_id: str
    file_name: str
    url: str
    byte_count: int
    sha256: str
    features: Tuple[str, ...]
    download_version: str
    app_version: str
    differs_from_app: bool
    review_evidence: str
    gallery_localizations: Dict[str, Any]
    gallery_slug: str = ""


@dataclasses.dataclass
class FilterResult:
    eligible: List[CandidatePackage]
    excluded: List[Dict[str, Any]]


@dataclasses.dataclass
class VerifiedArchive:
    envelope: Dict[str, Any]
    internal_id: str
    manifest_dir: str
    manifest: Dict[str, Any]
    provenance: Dict[str, Any]
    teleport_catalog: Optional[Dict[str, Any]]
    sound_manifest: Optional[Dict[str, Any]]
    excluded_audio_reasons: List[str]
    warnings: List[str]


def load_json_from_git(repo_path: pathlib.Path, ref_path: str) -> Dict[str, Any]:
    raw = subprocess.check_output(
        ["git", "-C", str(repo_path), "show", ref_path],
        stderr=subprocess.PIPE,
    )
    return json.loads(raw.decode("utf-8"))


def load_json_from_url(url: str, timeout: int = 30) -> Dict[str, Any]:
    req = urllib.request.Request(url, headers={"User-Agent": "locus-web-pipeline/1.0"})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8"))


def filter_eligible_packages(
    gallery: Dict[str, Any],
    place_examples: Dict[str, Any],
    redistribution_reviews: Dict[str, Any],
) -> FilterResult:
    """Intersect gallery (access=free), place-examples (main package only), and redistribution reviews."""
    places = gallery.get("places")
    examples = place_examples.get("examples")
    if not isinstance(places, list) or not isinstance(examples, list):
        raise ValueError("Invalid gallery.json or place-examples.json structure")
    if not isinstance(redistribution_reviews, dict):
        raise ValueError("Invalid place-redistribution.json structure")

    gallery_by_id: Dict[str, Dict[str, Any]] = {}
    for entry in places:
        if isinstance(entry, dict) and isinstance(entry.get("id"), str):
            gallery_by_id[entry["id"]] = entry

    eligible: List[CandidatePackage] = []
    excluded: List[Dict[str, Any]] = []
    seen_ids = set()
    seen_keys = set()

    for ex in examples:
        if not isinstance(ex, dict):
            continue
        pkg_id = str(ex.get("packageID") or "").strip()
        if not pkg_id:
            excluded.append({"packageID": "<missing>", "reason": "missing packageID"})
            continue
        if pkg_id in seen_ids:
            excluded.append({"packageID": pkg_id, "reason": "duplicate packageID in place-examples"})
            continue
        seen_ids.add(pkg_id)

        kind = ex.get("kind")
        if kind not in ("room", "view"):
            excluded.append({"packageID": pkg_id, "reason": f"unsupported kind={kind!r}"})
            continue

        expected_prefix = "space." if kind == "room" else "destination."
        if not pkg_id.startswith(expected_prefix):
            excluded.append(
                {
                    "packageID": pkg_id,
                    "reason": f"packageID prefix does not match kind={kind!r}",
                }
            )
            continue

        g = gallery_by_id.get(pkg_id)
        if g is None:
            excluded.append({"packageID": pkg_id, "reason": "not listed in gallery.json"})
            continue

        gallery_type = g.get("type")
        if gallery_type is not None and gallery_type != kind:
            excluded.append(
                {
                    "packageID": pkg_id,
                    "reason": f"gallery type={gallery_type!r} disagrees with example kind={kind!r}",
                }
            )
            continue

        access = g.get("access")
        if access != "free":
            excluded.append({"packageID": pkg_id, "reason": f"gallery access={access!r} (non-free)"})
            continue

        # Never ingest `upcoming` revisions; only inspect the main published `package` record.
        pkg = ex.get("package")
        if not isinstance(pkg, dict):
            excluded.append({"packageID": pkg_id, "reason": "missing main published package record"})
            continue

        license_id = str(ex.get("license") or "").strip()
        if license_id not in APPROVED_LICENSES:
            excluded.append({"packageID": pkg_id, "reason": f"unapproved license={license_id!r}"})
            continue

        file_name = str(pkg.get("fileName") or "").strip()
        url = str(pkg.get("url") or "").strip()
        sha256 = str(pkg.get("sha256") or "").strip().lower()
        byte_count = pkg.get("byteCount")

        key = f"{pkg_id}/{file_name}"
        if not KEY_PATTERN.fullmatch(key):
            excluded.append({"packageID": pkg_id, "reason": f"invalid package key={key!r}"})
            continue
        if key in seen_keys:
            excluded.append({"packageID": pkg_id, "reason": f"duplicate download key={key!r}"})
            continue
        seen_keys.add(key)

        expected_url = PUBLIC_EXAMPLES_PREFIX + key
        if url != expected_url:
            excluded.append({"packageID": pkg_id, "reason": f"unexpected download URL={url!r}"})
            continue

        if isinstance(byte_count, bool) or not isinstance(byte_count, int) or byte_count <= 0:
            excluded.append({"packageID": pkg_id, "reason": "invalid byteCount"})
            continue
        if not re.fullmatch(r"[0-9a-f]{64}", sha256):
            excluded.append({"packageID": pkg_id, "reason": "invalid sha256 format"})
            continue

        rev = redistribution_reviews.get(key)
        if not isinstance(rev, dict):
            excluded.append({"packageID": pkg_id, "reason": f"no redistribution review record for {key}"})
            continue

        evidence = str(rev.get("evidence") or "").strip()
        rev_sha = str(rev.get("sha256") or "").strip().lower()
        rev_bc = rev.get("byteCount")
        if (
            rev.get("role") != "package"
            or rev.get("license") != license_id
            or rev_sha != sha256
            or isinstance(rev_bc, bool)
            or rev_bc != byte_count
            or not evidence
        ):
            excluded.append(
                {
                    "packageID": pkg_id,
                    "reason": f"redistribution review mismatch for {key}",
                }
            )
            continue

        m = VERSION_RE.search(file_name)
        pkg_cv = str(pkg.get("contentVersion") or "").strip()
        if m and pkg_cv and m.group(1) != pkg_cv:
            excluded.append(
                {
                    "packageID": pkg_id,
                    "reason": f"package contentVersion mismatch ({pkg_cv!r} != {m.group(1)!r})",
                }
            )
            continue
        dl_ver = m.group(1) if m else (pkg_cv or "unknown")
        app_ver = str(g.get("contentVersion") or "unknown")

        eligible.append(
            CandidatePackage(
                package_id=pkg_id,
                kind=kind,
                title=str(ex.get("title") or g.get("title") or pkg_id),
                description=str(g.get("description") or ""),
                license_id=license_id,
                file_name=file_name,
                url=url,
                byte_count=byte_count,
                sha256=sha256,
                features=tuple(str(f) for f in (ex.get("features") or [])),
                download_version=dl_ver,
                app_version=app_ver,
                differs_from_app=(dl_ver != app_ver),
                review_evidence=evidence,
                gallery_localizations=g.get("localizations") if isinstance(g.get("localizations"), dict) else {},
                gallery_slug=str(g.get("slug") or "").strip(),
            )
        )

    # Also log any free gallery entries that were NOT in place-examples (e.g. non-downloadable)
    example_ids = {str(ex.get("packageID") or "") for ex in examples if isinstance(ex, dict)}
    for entry in places:
        if not isinstance(entry, dict):
            continue
        pid = str(entry.get("id") or "")
        if pid and pid not in example_ids:
            access = entry.get("access")
            reason = (
                "free in gallery but not published in place-examples.json"
                if access == "free"
                else f"gallery access={access!r} (excluded)"
            )
            excluded.append({"packageID": pid, "reason": reason})

    return FilterResult(eligible=eligible, excluded=excluded)


def compute_content_hash(file_records: List[Dict[str, Any]]) -> str:
    """Compute canonical Locus Package v2 contentHash."""
    hasher = hashlib.sha256()
    for rec in sorted(file_records, key=lambda r: r["path"]):
        token = f"{rec['path']}\0{rec['byteCount']}\0{rec['sha256']}\0".encode("utf-8")
        hasher.update(token)
    return hasher.hexdigest()


def _is_safe_member_path(name: str) -> bool:
    if not name or name.startswith("/") or "\\" in name:
        return False
    parts = pathlib.PurePosixPath(name).parts
    if any(p in ("", ".", "..") for p in parts):
        return False
    return True


def is_music_clip_path(clip_path: str) -> bool:
    """Return True if a clip path or filename identifies a Room music track."""
    posix = pathlib.PurePosixPath(clip_path)
    if any(part.lower() == "music" for part in posix.parts[:-1]):
        return True
    return bool(MUSIC_STEM_RE.search(posix.stem))


def _scan_restricted_markers(name: str, data: bytes) -> Optional[str]:
    lowered = name.lower().encode("utf-8", errors="ignore") + b"\n" + data.lower()
    for marker in RESTRICTED_MARKERS:
        if marker in lowered:
            return marker.decode("utf-8", errors="ignore")
    return None


def _filter_ambient_sound(
    sound_obj: Optional[Dict[str, Any]],
    provenance: Dict[str, Any],
    manifest: Dict[str, Any],
) -> Tuple[Optional[Dict[str, Any]], List[str]]:
    """Keep only explicitly permitted sound sources (background, effect, music) without restricted markers."""
    if not isinstance(sound_obj, dict):
        return None, []
    sources = sound_obj.get("sources")
    if not isinstance(sources, list) or not sources:
        return None, []

    kept = []
    reasons: List[str] = []

    # Check if provenance explicitly flags audio rights as restricted/unclear
    prov_text = json.dumps(
        {
            "provenance": provenance,
            "provenanceDetail": manifest.get("provenanceDetail"),
        },
        ensure_ascii=False,
    ).lower()

    for src in sources:
        if not isinstance(src, dict):
            continue
        role = str(src.get("role") or "").strip().lower()
        sid = str(src.get("id") or "unknown")
        clips: List[str] = []
        if isinstance(src.get("clips"), list):
            clips = [str(c) for c in src["clips"] if isinstance(c, str)]
        elif isinstance(src.get("path"), str):
            clips = [src["path"]]

        if role not in ("background", "effect", "music"):
            reasons.append(f"Excluded unsupported sound role '{role}' on source '{sid}'")
            continue
        if any(m.decode() in prov_text for m in RESTRICTED_MARKERS):
            reasons.append(f"Excluded sound '{sid}' due to restricted marker in provenance")
            continue
        if not clips:
            reasons.append(f"Excluded sound '{sid}' with no clip files")
            continue
        kept.append(src)

    if not kept:
        return None, reasons

    filtered = dict(sound_obj)
    filtered["sources"] = kept
    return filtered, reasons


def verify_locusplace_archive(
    archive_path: pathlib.Path,
    expected_sha256: Optional[str] = None,
    expected_byte_count: Optional[int] = None,
    expected_kind: Optional[str] = None,
) -> VerifiedArchive:
    """Strictly verify outer hash, ZIP confinement, locusplace.json envelope, files, and provenance."""
    raw_bytes = archive_path.read_bytes()
    actual_size = len(raw_bytes)
    actual_sha = hashlib.sha256(raw_bytes).hexdigest()

    if expected_byte_count is not None and actual_size != expected_byte_count:
        raise ValueError(
            f"{archive_path.name}: archive byteCount mismatch ({actual_size} != {expected_byte_count})"
        )
    if expected_sha256 is not None and actual_sha != expected_sha256.lower():
        raise ValueError(
            f"{archive_path.name}: archive sha256 mismatch ({actual_sha} != {expected_sha256})"
        )

    with zipfile.ZipFile(archive_path, "r") as zf:
        members = [m for m in zf.infolist() if not m.is_dir()]
        member_names = set()
        for info in members:
            if not _is_safe_member_path(info.filename):
                raise ValueError(f"{archive_path.name}: unsafe ZIP member path {info.filename!r}")
            if info.filename in member_names:
                raise ValueError(f"{archive_path.name}: duplicate ZIP member {info.filename!r}")
            member_names.add(info.filename)

        if "locusplace.json" not in member_names:
            raise ValueError(f"{archive_path.name}: missing root locusplace.json")

        envelope = json.loads(zf.read("locusplace.json").decode("utf-8"))
        if envelope.get("formatVersion") != 1:
            raise ValueError(f"{archive_path.name}: unsupported envelope formatVersion={envelope.get('formatVersion')!r}")

        files = envelope.get("files")
        if not isinstance(files, list) or not files:
            raise ValueError(f"{archive_path.name}: empty or invalid files inventory")

        declared_paths = set()
        for rec in files:
            p = rec.get("path")
            bc = rec.get("byteCount")
            sh = rec.get("sha256")
            if not isinstance(p, str) or not p.startswith("catalog/") or not _is_safe_member_path(p):
                raise ValueError(f"{archive_path.name}: invalid declared file path {p!r}")
            if isinstance(bc, bool) or not isinstance(bc, int) or bc < 0:
                raise ValueError(f"{archive_path.name}: invalid declared byteCount for {p}")
            if not isinstance(sh, str) or not re.fullmatch(r"[0-9a-f]{64}", sh):
                raise ValueError(f"{archive_path.name}: invalid declared sha256 for {p}")
            if p in declared_paths:
                raise ValueError(f"{archive_path.name}: duplicate declared file {p!r}")
            if p not in member_names:
                raise ValueError(f"{archive_path.name}: declared file missing from ZIP: {p}")
            data = zf.read(p)
            if len(data) != bc:
                raise ValueError(f"{archive_path.name}: byteCount mismatch for {p} ({len(data)} != {bc})")
            got_sha = hashlib.sha256(data).hexdigest()
            if got_sha != sh:
                raise ValueError(f"{archive_path.name}: sha256 mismatch for {p}")

            # Scan all member paths and JSON manifest bodies for restricted markers
            hit = _scan_restricted_markers(p, data if p.endswith(".json") else b"")
            if hit:
                raise ValueError(f"{archive_path.name}: restricted asset marker {hit!r} found in {p}")
            declared_paths.add(p)

        undeclared = member_names - declared_paths - {"locusplace.json"}
        if undeclared:
            raise ValueError(f"{archive_path.name}: undeclared ZIP members: {sorted(undeclared)[:5]}")

        expected_content_hash = compute_content_hash(files)
        if envelope.get("contentHash") != expected_content_hash:
            raise ValueError(
                f"{archive_path.name}: contentHash mismatch ({envelope.get('contentHash')} != {expected_content_hash})"
            )

        contents = envelope.get("contents") or {}
        space_ids = contents.get("spaceIDs") or []
        dest_ids = contents.get("destinationIDs") or []

        if expected_kind == "room" or (expected_kind is None and space_ids and not dest_ids):
            if len(space_ids) != 1:
                raise ValueError(f"{archive_path.name}: expected 1 spaceID, got {space_ids}")
            internal_id = space_ids[0]
            manifest_dir = f"catalog/spaces/{internal_id}"
            manifest_path = f"{manifest_dir}/space.json"
        elif expected_kind == "view" or (expected_kind is None and dest_ids and not space_ids):
            if len(dest_ids) != 1:
                raise ValueError(f"{archive_path.name}: expected 1 destinationID, got {dest_ids}")
            internal_id = dest_ids[0]
            manifest_dir = f"catalog/destinations/{internal_id}"
            manifest_path = f"{manifest_dir}/destination.json"
        else:
            raise ValueError(f"{archive_path.name}: unsupported contents={contents}")

        if manifest_path not in member_names:
            raise ValueError(f"{archive_path.name}: missing {manifest_path}")

        manifest = json.loads(zf.read(manifest_path).decode("utf-8"))
        if manifest.get("formatVersion") != 2:
            raise ValueError(f"{archive_path.name}: expected manifest formatVersion=2, got {manifest.get('formatVersion')!r}")

        prov_rel = manifest.get("provenance") or "provenance.json"
        if not isinstance(prov_rel, str) or not _is_safe_member_path(prov_rel):
            raise ValueError(f"{archive_path.name}: invalid provenance path {prov_rel!r}")
        prov_path = f"{manifest_dir}/{prov_rel}"
        if prov_path not in member_names:
            raise ValueError(f"{archive_path.name}: missing required provenance file {prov_path}")
        provenance = json.loads(zf.read(prov_path).decode("utf-8"))
        if provenance.get("formatVersion") != 1:
            raise ValueError(f"{archive_path.name}: invalid provenance formatVersion")
        prov_license = provenance.get("license")
        prov_rights = provenance.get("rights")
        has_valid_license = (
            isinstance(prov_license, dict)
            and bool(str(prov_license.get("identifier") or "").strip())
            and bool(str(prov_license.get("url") or "").strip())
        )
        has_valid_rights = (
            isinstance(prov_rights, dict)
            and bool(str(prov_rights.get("statement") or "").strip())
            and bool(str(prov_rights.get("url") or "").strip())
        )
        if not has_valid_license and not has_valid_rights:
            raise ValueError(f"{archive_path.name}: provenance missing valid license or rights")

        teleport_catalog = None
        if expected_kind == "room" or (expected_kind is None and space_ids):
            tp = manifest.get("teleportCatalog") or {}
            tp_rel = tp.get("path")
            if not isinstance(tp_rel, str) or not _is_safe_member_path(tp_rel):
                raise ValueError(f"{archive_path.name}: Room missing valid teleportCatalog.path")
            tp_path = f"{manifest_dir}/{tp_rel}"
            if tp_path not in member_names:
                raise ValueError(f"{archive_path.name}: missing teleport catalog {tp_path}")
            teleport_catalog = json.loads(zf.read(tp_path).decode("utf-8"))

        # Sound may be inline inside manifest["sound"] or in sibling sound.json
        raw_sound = manifest.get("sound")
        if raw_sound is None and f"{manifest_dir}/sound.json" in member_names:
            raw_sound = json.loads(zf.read(f"{manifest_dir}/sound.json").decode("utf-8"))

        filtered_sound, excluded_audio = _filter_ambient_sound(raw_sound, provenance, manifest)

        warnings: List[str] = []

        return VerifiedArchive(
            envelope=envelope,
            internal_id=internal_id,
            manifest_dir=manifest_dir,
            manifest=manifest,
            provenance=provenance,
            teleport_catalog=teleport_catalog,
            sound_manifest=filtered_sound,
            excluded_audio_reasons=excluded_audio,
            warnings=warnings,
        )


def main() -> None:
    import argparse

    parser = argparse.ArgumentParser(description="List eligible free Locus packages matching hard asset boundary.")
    parser.add_argument("--support-repo", type=pathlib.Path, default=pathlib.Path("../locus-support"))
    parser.add_argument("--live", action="store_true", help="Fetch gallery.json and place-examples.json over HTTPS")
    parser.add_argument("--json", action="store_true", help="Emit JSON output")
    args = parser.parse_args()

    if args.live:
        gallery = load_json_from_url("https://enterlocus.com/data/gallery.json")
        examples = load_json_from_url("https://enterlocus.com/data/place-examples.json")
    else:
        gallery = load_json_from_git(args.support_repo, "origin/main:data/gallery.json")
        examples = load_json_from_git(args.support_repo, "origin/main:data/place-examples.json")
    reviews = load_json_from_git(args.support_repo, "origin/main:.github/place-redistribution.json")

    res = filter_eligible_packages(gallery, examples, reviews)
    if args.json:
        print(
            json.dumps(
                {
                    "eligible": [dataclasses.asdict(c) for c in res.eligible],
                    "excluded": res.excluded,
                },
                indent=2,
                ensure_ascii=False,
            )
        )
    else:
        rooms = [c for c in res.eligible if c.kind == "room"]
        views = [c for c in res.eligible if c.kind == "view"]
        print(f"Eligible: {len(rooms)} Rooms + {len(views)} Views (excluded: {len(res.excluded)})")
        for c in res.eligible:
            diff = f" [app={c.app_version} != dl={c.download_version}]" if c.differs_from_app else ""
            print(f"  {c.kind.upper():4s} {c.package_id:38s} {c.license_id:30s}{diff}")


if __name__ == "__main__":
    main()
