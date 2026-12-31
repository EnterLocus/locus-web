#!/usr/bin/env python3
"""Unit and upstream boundary tests for Locus Web asset filtering, archive integrity, audio exclusion, and provenance."""

from __future__ import annotations

import gzip
import hashlib
import io
import json
import pathlib
import random
import struct
import subprocess
import sys
import tempfile
import unittest
import unittest.mock
import zipfile

ROOT = pathlib.Path(__file__).resolve().parents[2]
SUPPORT_REPO = ROOT.parent / "locus-support"
CDN_DIR = ROOT / "public" / "cdn"

sys.path.insert(0, str(ROOT / "scripts" / "pipeline"))

import build_cdn  # noqa: E402
from filter_catalog import (  # noqa: E402
    CandidatePackage,
    compute_content_hash,
    filter_eligible_packages,
    is_music_clip_path,
    load_json_from_git,
    verify_locusplace_archive,
)


def _sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _has_support_origin_main() -> bool:
    if not SUPPORT_REPO.is_dir():
        return False
    res = subprocess.run(
        ["git", "-C", str(SUPPORT_REPO), "rev-parse", "--verify", "origin/main"],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    return res.returncode == 0


def _make_valid_room_zip(
    dest: pathlib.Path,
    *,
    pkg_id: str = "space.test-room",
    extra_files: dict[str, bytes] | None = None,
    sound_obj: dict | None = None,
    sibling_sound_obj: dict | None = None,
    tamper_content_hash: bool = False,
    tamper_file_bytes: bool = False,
    tamper_same_length_sha: bool = False,
    undeclared_member: tuple[str, bytes] | None = None,
    omit_provenance: bool = False,
    provenance_override: dict | None = None,
    restricted_provenance: bool = False,
    restricted_manifest_detail: bool = False,
    zip_slip_path: str | None = None,
) -> tuple[str, int]:
    mdir = f"catalog/spaces/{pkg_id}"
    space_json: dict = {
        "formatVersion": 2,
        "id": pkg_id,
        "title": "Test Room",
        "scene": "scene.usdz",
        "seatedOrigin": {"translationMeters": [0, 0, 0], "orientationXYZW": [0, 0, 0, 1]},
        "safeHeadVolume": {"centerMeters": [0, 1.2, 0], "sizeMeters": [2, 2, 2]},
        "collision": {"mode": "embedded"},
        "teleportCatalog": {"path": "teleport-points.json", "houseID": "test"},
        "provenance": "provenance.json",
    }
    if sound_obj is not None:
        space_json["sound"] = sound_obj
    if restricted_manifest_detail:
        space_json["provenanceDetail"] = {
            "formatVersion": 1,
            "components": [
                {
                    "component": "picture",
                    "aiGenerated": False,
                    "notes": "Imported from Asset Library/Fab Standard pack",
                }
            ],
        }

    provenance = (
        provenance_override
        if provenance_override is not None
        else {
            "formatVersion": 1,
            "creatorOrAgency": "Quixel Megascans" if restricted_provenance else "EnterLocus.com",
            "license": {
                "identifier": "CC-BY-4.0",
                "name": "Creative Commons Attribution 4.0 International",
                "url": "https://creativecommons.org/licenses/by/4.0/",
            },
            "requestedCredit": "Test Room by EnterLocus.com",
            "modificationNotes": "Synthetic test fixture.",
            "aiGenerated": False,
        }
    )
    teleports = {
        "houses": {
            "test": [
                {
                    "id": "seat-1",
                    "title": "Desk",
                    "anchorXZ": [0.5, 0.5],
                    "sourceFloorOffset": 0.0,
                    "eyeHeight": 1.15,
                    "yawRadians": 0.0,
                }
            ]
        }
    }

    payload: dict[str, bytes] = {
        f"{mdir}/space.json": json.dumps(space_json).encode(),
        f"{mdir}/teleport-points.json": json.dumps(teleports).encode(),
        f"{mdir}/scene.usdz": b"PK\x03\x04fake-usdz",
    }
    if not omit_provenance:
        payload[f"{mdir}/provenance.json"] = json.dumps(provenance).encode()
    if sibling_sound_obj is not None:
        payload[f"{mdir}/sound.json"] = json.dumps(sibling_sound_obj).encode()
    if extra_files:
        payload.update(extra_files)

    file_records = [
        {"path": p, "byteCount": len(b), "sha256": _sha(b)}
        for p, b in sorted(payload.items())
    ]
    content_hash = compute_content_hash(file_records)
    if tamper_content_hash:
        content_hash = "0" * 64

    envelope = {
        "formatVersion": 1,
        "packageID": pkg_id,
        "contentVersion": "1.0.0",
        "minimumAppVersion": "1.2.1",
        "contents": {"destinationIDs": [], "spaceIDs": [pkg_id], "experienceIDs": []},
        "files": file_records,
        "contentHash": content_hash,
    }

    with zipfile.ZipFile(dest, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("locusplace.json", json.dumps(envelope).encode())
        for p, b in payload.items():
            if tamper_file_bytes and p.endswith("scene.usdz"):
                zf.writestr(p, b + b"X")
            elif tamper_same_length_sha and p.endswith("scene.usdz"):
                zf.writestr(p, b[:-1] + b"Z")
            else:
                zf.writestr(p, b)
        if undeclared_member is not None:
            zf.writestr(undeclared_member[0], undeclared_member[1])
        if zip_slip_path is not None:
            zf.writestr(zip_slip_path, b"bad")

    raw = dest.read_bytes()
    return _sha(raw), len(raw)


def _example_entry(
    pkg_id: str,
    kind: str,
    file_name: str,
    sha256: str,
    *,
    license_id: str = "LicenseRef-EnterLocus-Example",
    byte_count: int = 5000,
    url: str | None = None,
    content_version: str | None = None,
    upcoming: dict | None = None,
) -> dict:
    pkg: dict = {
        "fileName": file_name,
        "url": url if url is not None else f"https://media.enterlocus.net/examples/{pkg_id}/{file_name}",
        "byteCount": byte_count,
        "sha256": sha256,
    }
    if content_version is not None:
        pkg["contentVersion"] = content_version
    ex: dict = {
        "packageID": pkg_id,
        "kind": kind,
        "title": pkg_id,
        "license": license_id,
        "package": pkg,
    }
    if upcoming is not None:
        ex["upcoming"] = upcoming
    return ex


class FilterCatalogTests(unittest.TestCase):
    def _sample_inputs(self):
        sha_ok = "a" * 64
        sha_supporter = "b" * 64
        sha_paid = "1" * 64
        sha_unreviewed = "c" * 64
        sha_mismatch = "d" * 64
        sha_upcoming = "e" * 64
        sha_spoof = "2" * 64
        sha_lic_bad = "3" * 64
        sha_lic_mismatch = "4" * 64
        sha_empty_ev = "5" * 64
        sha_size_bad = "6" * 64
        sha_role_src = "7" * 64
        sha_cv_mismatch = "8" * 64
        sha_type_mismatch = "9" * 64

        gallery = {
            "places": [
                {"id": "space.free-ok", "slug": "free-ok", "type": "room", "access": "free", "title": "Free OK", "contentVersion": "1.2.0"},
                {"id": "space.supporter-no", "slug": "supporter-no", "type": "room", "access": "supporter", "title": "Supporter Only", "contentVersion": "1.0.0"},
                {"id": "space.paid-no", "slug": "paid-no", "type": "room", "access": "paid", "title": "Paid Only", "contentVersion": "1.0.0"},
                {"id": "space.unreviewed", "slug": "unreviewed", "type": "room", "access": "free", "title": "Unreviewed", "contentVersion": "1.0.0"},
                {"id": "space.hash-bad", "slug": "hash-bad", "type": "room", "access": "free", "title": "Hash Mismatch", "contentVersion": "1.0.0"},
                {"id": "space.url-spoof", "slug": "url-spoof", "type": "room", "access": "free", "title": "URL Spoof", "contentVersion": "1.0.0"},
                {"id": "space.lic-unapproved", "slug": "lic-unapproved", "type": "room", "access": "free", "title": "Unapproved Lic", "contentVersion": "1.0.0"},
                {"id": "space.lic-mismatch", "slug": "lic-mismatch", "type": "room", "access": "free", "title": "Lic Mismatch", "contentVersion": "1.0.0"},
                {"id": "space.empty-evidence", "slug": "empty-evidence", "type": "room", "access": "free", "title": "Empty Evidence", "contentVersion": "1.0.0"},
                {"id": "space.size-mismatch", "slug": "size-mismatch", "type": "room", "access": "free", "title": "Size Mismatch", "contentVersion": "1.0.0"},
                {"id": "space.role-source", "slug": "role-source", "type": "room", "access": "free", "title": "Source Role", "contentVersion": "1.0.0"},
                {"id": "space.cv-mismatch", "slug": "cv-mismatch", "type": "room", "access": "free", "title": "CV Mismatch", "contentVersion": "1.0.0"},
                {"id": "space.type-mismatch", "slug": "type-mismatch", "type": "view", "access": "free", "title": "Type Mismatch", "contentVersion": "1.0.0"},
                {"id": "destination.free-diff", "slug": "free-diff", "type": "view", "access": "free", "title": "Version Diff", "contentVersion": "2.0.9"},
                {"id": "destination.free-not-example", "slug": "free-not-example", "type": "view", "access": "free", "title": "No Example", "contentVersion": "1.0.0"},
                {"id": "destination.supporter-gallery-only", "slug": "supporter-gallery-only", "type": "view", "access": "supporter", "title": "Supporter View", "contentVersion": "1.0.0"},
            ]
        }
        examples = {
            "examples": [
                _example_entry(
                    "space.free-ok",
                    "room",
                    "space.free-ok-1.2.0.locusplace",
                    sha_ok,
                    license_id="CC-BY-4.0",
                    byte_count=12345,
                    content_version="1.2.0",
                    upcoming={
                        "appVersion": "9.9.9",
                        "package": {
                            "fileName": "space.free-ok-9.9.9.locusplace",
                            "url": "https://media.enterlocus.net/examples/space.free-ok/space.free-ok-9.9.9.locusplace",
                            "byteCount": 99999,
                            "sha256": sha_upcoming,
                        },
                    },
                ),
                _example_entry("space.supporter-no", "room", "space.supporter-no-1.0.0.locusplace", sha_supporter),
                _example_entry("space.paid-no", "room", "space.paid-no-1.0.0.locusplace", sha_paid),
                _example_entry("space.unreviewed", "room", "space.unreviewed-1.0.0.locusplace", sha_unreviewed, license_id="CC-BY-4.0"),
                _example_entry("space.hash-bad", "room", "space.hash-bad-1.0.0.locusplace", sha_mismatch, license_id="CC-BY-4.0"),
                _example_entry(
                    "space.url-spoof",
                    "room",
                    "space.url-spoof-1.0.0.locusplace",
                    sha_spoof,
                    url="https://evil.example.com/examples/space.url-spoof/space.url-spoof-1.0.0.locusplace",
                ),
                _example_entry(
                    "space.lic-unapproved",
                    "room",
                    "space.lic-unapproved-1.0.0.locusplace",
                    sha_lic_bad,
                    license_id="LicenseRef-EnterLocus-Proprietary",
                ),
                _example_entry("space.lic-mismatch", "room", "space.lic-mismatch-1.0.0.locusplace", sha_lic_mismatch, license_id="CC-BY-4.0"),
                _example_entry("space.empty-evidence", "room", "space.empty-evidence-1.0.0.locusplace", sha_empty_ev),
                _example_entry("space.size-mismatch", "room", "space.size-mismatch-1.0.0.locusplace", sha_size_bad, byte_count=5000),
                _example_entry("space.role-source", "room", "space.role-source-1.0.0.locusplace", sha_role_src),
                _example_entry(
                    "space.cv-mismatch",
                    "room",
                    "space.cv-mismatch-1.0.0.locusplace",
                    sha_cv_mismatch,
                    content_version="1.0.1",
                ),
                _example_entry("space.type-mismatch", "room", "space.type-mismatch-1.0.0.locusplace", sha_type_mismatch),
                _example_entry("space.unlisted-in-gallery", "room", "space.unlisted-in-gallery-1.0.0.locusplace", sha_ok),
                _example_entry("destination.free-diff", "view", "destination.free-diff-1.1.1.locusplace", sha_ok, byte_count=7777, content_version="1.1.1"),
            ]
        }
        reviews = {
            "space.free-ok/space.free-ok-1.2.0.locusplace": {
                "role": "package",
                "license": "CC-BY-4.0",
                "byteCount": 12345,
                "sha256": sha_ok,
                "evidence": "2026-12-18 audit",
            },
            "space.supporter-no/space.supporter-no-1.0.0.locusplace": {
                "role": "package",
                "license": "LicenseRef-EnterLocus-Example",
                "byteCount": 5000,
                "sha256": sha_supporter,
                "evidence": "2026-12-18 audit",
            },
            "space.paid-no/space.paid-no-1.0.0.locusplace": {
                "role": "package",
                "license": "LicenseRef-EnterLocus-Example",
                "byteCount": 5000,
                "sha256": sha_paid,
                "evidence": "2026-12-18 audit",
            },
            "space.hash-bad/space.hash-bad-1.0.0.locusplace": {
                "role": "package",
                "license": "CC-BY-4.0",
                "byteCount": 5000,
                "sha256": "f" * 64,
                "evidence": "2026-12-18 audit",
            },
            "space.url-spoof/space.url-spoof-1.0.0.locusplace": {
                "role": "package",
                "license": "LicenseRef-EnterLocus-Example",
                "byteCount": 5000,
                "sha256": sha_spoof,
                "evidence": "2026-12-18 audit",
            },
            "space.lic-unapproved/space.lic-unapproved-1.0.0.locusplace": {
                "role": "package",
                "license": "LicenseRef-EnterLocus-Proprietary",
                "byteCount": 5000,
                "sha256": sha_lic_bad,
                "evidence": "2026-12-18 audit",
            },
            "space.lic-mismatch/space.lic-mismatch-1.0.0.locusplace": {
                "role": "package",
                "license": "LicenseRef-EnterLocus-Example",
                "byteCount": 5000,
                "sha256": sha_lic_mismatch,
                "evidence": "2026-12-18 audit",
            },
            "space.empty-evidence/space.empty-evidence-1.0.0.locusplace": {
                "role": "package",
                "license": "LicenseRef-EnterLocus-Example",
                "byteCount": 5000,
                "sha256": sha_empty_ev,
                "evidence": "   ",
            },
            "space.size-mismatch/space.size-mismatch-1.0.0.locusplace": {
                "role": "package",
                "license": "LicenseRef-EnterLocus-Example",
                "byteCount": 5001,
                "sha256": sha_size_bad,
                "evidence": "2026-12-18 audit",
            },
            "space.role-source/space.role-source-1.0.0.locusplace": {
                "role": "source",
                "license": "LicenseRef-EnterLocus-Example",
                "byteCount": 5000,
                "sha256": sha_role_src,
                "evidence": "2026-12-18 audit",
            },
            "space.cv-mismatch/space.cv-mismatch-1.0.0.locusplace": {
                "role": "package",
                "license": "LicenseRef-EnterLocus-Example",
                "byteCount": 5000,
                "sha256": sha_cv_mismatch,
                "evidence": "2026-12-18 audit",
            },
            "space.type-mismatch/space.type-mismatch-1.0.0.locusplace": {
                "role": "package",
                "license": "LicenseRef-EnterLocus-Example",
                "byteCount": 5000,
                "sha256": sha_type_mismatch,
                "evidence": "2026-12-18 audit",
            },
            "destination.free-diff/destination.free-diff-1.1.1.locusplace": {
                "role": "package",
                "license": "LicenseRef-EnterLocus-Example",
                "byteCount": 7777,
                "sha256": sha_ok,
                "evidence": "2026-12-18 audit",
            },
        }
        return gallery, examples, reviews

    def test_enforces_all_hard_boundary_rules_and_keeps_download_version(self):
        gallery, examples, reviews = self._sample_inputs()
        res = filter_eligible_packages(gallery, examples, reviews)
        ids = [c.package_id for c in res.eligible]
        self.assertEqual(ids, ["space.free-ok", "destination.free-diff"])

        # Upcoming revision was ignored; main package 1.2.0 retained with gallery slug
        free_ok = res.eligible[0]
        self.assertEqual(free_ok.download_version, "1.2.0")
        self.assertEqual(free_ok.gallery_slug, "free-ok")
        self.assertFalse(free_ok.differs_from_app)

        # Download version differs from app version and is strictly NOT replaced
        diff = res.eligible[1]
        self.assertEqual(diff.download_version, "1.1.1")
        self.assertEqual(diff.app_version, "2.0.9")
        self.assertTrue(diff.differs_from_app)

        excl_map = {e["packageID"]: e["reason"] for e in res.excluded}
        self.assertIn("non-free", excl_map["space.supporter-no"])
        self.assertIn("non-free", excl_map["space.paid-no"])
        self.assertIn("no redistribution review", excl_map["space.unreviewed"])
        self.assertIn("mismatch", excl_map["space.hash-bad"])
        self.assertIn("unexpected download URL", excl_map["space.url-spoof"])
        self.assertIn("unapproved license", excl_map["space.lic-unapproved"])
        self.assertIn("mismatch", excl_map["space.lic-mismatch"])
        self.assertIn("mismatch", excl_map["space.empty-evidence"])
        self.assertIn("mismatch", excl_map["space.size-mismatch"])
        self.assertIn("mismatch", excl_map["space.role-source"])
        self.assertIn("contentVersion mismatch", excl_map["space.cv-mismatch"])
        self.assertIn("disagrees with example kind", excl_map["space.type-mismatch"])
        self.assertIn("not listed in gallery", excl_map["space.unlisted-in-gallery"])
        self.assertIn("not published in place-examples", excl_map["destination.free-not-example"])
        self.assertIn("supporter", excl_map["destination.supporter-gallery-only"])

    def test_rejects_kind_namespace_spoofing_and_boolean_byte_count(self):
        sha = "a" * 64
        gallery = {
            "places": [
                {"id": "destination.wrong-kind", "type": "room", "access": "free", "contentVersion": "1.0.0"},
                {"id": "space.bool-size", "type": "room", "access": "free", "contentVersion": "1.0.0"},
            ]
        }
        examples = {
            "examples": [
                _example_entry("destination.wrong-kind", "room", "destination.wrong-kind-1.0.0.locusplace", sha),
                _example_entry("space.bool-size", "room", "space.bool-size-1.0.0.locusplace", sha, byte_count=True),  # type: ignore[arg-type]
            ]
        }
        reviews = {
            "destination.wrong-kind/destination.wrong-kind-1.0.0.locusplace": {
                "role": "package",
                "license": "LicenseRef-EnterLocus-Example",
                "byteCount": 5000,
                "sha256": sha,
                "evidence": "audit",
            },
            "space.bool-size/space.bool-size-1.0.0.locusplace": {
                "role": "package",
                "license": "LicenseRef-EnterLocus-Example",
                "byteCount": True,
                "sha256": sha,
                "evidence": "audit",
            },
        }
        res = filter_eligible_packages(gallery, examples, reviews)
        self.assertEqual(res.eligible, [])
        excl = {e["packageID"]: e["reason"] for e in res.excluded}
        self.assertIn("prefix does not match kind", excl["destination.wrong-kind"])
        self.assertIn("invalid byteCount", excl["space.bool-size"])


class ArchiveVerificationTests(unittest.TestCase):
    def test_sound_v2_preserves_music_ambient_and_effect_and_rejects_unknown_roles(self):
        with tempfile.TemporaryDirectory() as td:
            zp = pathlib.Path(td) / "room-v2.locusplace"
            sound = {
                "version": 2,
                "backgroundPriority": 20,
                "sources": [
                    {
                        "id": "bgm",
                        "title": "Lounge Music",
                        "role": "music",
                        "gain": 0.4,
                        "clips": ["bgm.m4a"],
                        "placement": {"type": "ambient"},
                        "playback": {"type": "loop"},
                    },
                    {
                        "id": "unknown-role",
                        "title": "Unsupported Role",
                        "role": "dialogue",
                        "gain": 0.2,
                        "clips": ["voice.m4a"],
                        "placement": {"type": "ambient"},
                        "playback": {"type": "loop"},
                    },
                    {
                        "id": "wind",
                        "title": "Gentle Breeze",
                        "role": "background",
                        "gain": 0.25,
                        "clips": ["wind.m4a"],
                        "placement": {"type": "ambient"},
                        "playback": {"type": "loop"},
                    },
                    {
                        "id": "fire-pops",
                        "title": "Hearth Crackle",
                        "role": "effect",
                        "gain": 0.15,
                        "clips": ["fire-pop-1.m4a"],
                        "placement": {"type": "ambient"},
                        "playback": {"type": "loop"},
                    },
                ],
            }
            sha, size = _make_valid_room_zip(
                zp,
                extra_files={
                    "catalog/spaces/space.test-room/bgm.m4a": b"music-data",
                    "catalog/spaces/space.test-room/voice.m4a": b"voice-data",
                    "catalog/spaces/space.test-room/wind.m4a": b"wind-data",
                    "catalog/spaces/space.test-room/fire-pop-1.m4a": b"pop-data",
                },
                sound_obj=sound,
            )
            verified = verify_locusplace_archive(zp, expected_sha256=sha, expected_byte_count=size, expected_kind="room")
            self.assertEqual(verified.internal_id, "space.test-room")
            self.assertIsNotNone(verified.sound_manifest)
            assert verified.sound_manifest is not None
            self.assertEqual([s["id"] for s in verified.sound_manifest["sources"]], ["bgm", "wind", "fire-pops"])
            self.assertEqual(len(verified.excluded_audio_reasons), 1)
            self.assertTrue(any("unknown-role" in r for r in verified.excluded_audio_reasons))

    def test_sound_v1_sibling_preserves_valid_roles_and_rejects_empty_clips(self):
        with tempfile.TemporaryDirectory() as td:
            zp = pathlib.Path(td) / "room-v1.locusplace"
            sibling_v1 = {
                "version": 1,
                "backgroundPriority": 50,
                "sources": [
                    {
                        "id": "legacy-music",
                        "title": "Legacy Track",
                        "path": "music.m4a",
                        "role": "music",
                        "gain": 0.3,
                    },
                    {
                        "id": "empty-source",
                        "title": "Missing Clips",
                        "role": "background",
                        "gain": 0.2,
                    },
                    {
                        "id": "rain",
                        "title": "Soft Rain",
                        "path": "rain.wav",
                        "role": "background",
                        "gain": 0.4,
                    },
                ],
            }
            sha, size = _make_valid_room_zip(
                zp,
                extra_files={
                    "catalog/spaces/space.test-room/music.m4a": b"music-bytes",
                    "catalog/spaces/space.test-room/rain.wav": b"rain-bytes",
                },
                sibling_sound_obj=sibling_v1,
            )
            verified = verify_locusplace_archive(zp, expected_sha256=sha, expected_byte_count=size, expected_kind="room")
            self.assertIsNotNone(verified.sound_manifest)
            assert verified.sound_manifest is not None
            self.assertEqual([s["id"] for s in verified.sound_manifest["sources"]], ["legacy-music", "rain"])
            self.assertEqual(len(verified.excluded_audio_reasons), 1)

    def test_music_only_room_preserves_music_sound_manifest(self):
        with tempfile.TemporaryDirectory() as td:
            zp = pathlib.Path(td) / "music-only.locusplace"
            sound = {
                "version": 2,
                "backgroundPriority": 10,
                "sources": [
                    {
                        "id": "piano",
                        "title": "Piano Loop",
                        "role": "music",
                        "gain": 0.4,
                        "clips": ["piano.m4a"],
                        "placement": {"type": "ambient"},
                        "playback": {"type": "loop"},
                    }
                ],
            }
            sha, size = _make_valid_room_zip(
                zp,
                extra_files={"catalog/spaces/space.test-room/piano.m4a": b"music"},
                sound_obj=sound,
            )
            verified = verify_locusplace_archive(zp, expected_sha256=sha, expected_byte_count=size, expected_kind="room")
            self.assertIsNotNone(verified.sound_manifest)
            assert verified.sound_manifest is not None
            self.assertEqual([s["id"] for s in verified.sound_manifest["sources"]], ["piano"])
            self.assertEqual(verified.excluded_audio_reasons, [])

    def test_rejects_outer_hash_outer_size_undeclared_member_file_tamper_and_content_hash(self):
        with tempfile.TemporaryDirectory() as td:
            zp_ok = pathlib.Path(td) / "ok.locusplace"
            sha, size = _make_valid_room_zip(zp_ok)

            with self.assertRaisesRegex(ValueError, "archive sha256 mismatch"):
                verify_locusplace_archive(zp_ok, expected_sha256="0" * 64, expected_byte_count=size)

            with self.assertRaisesRegex(ValueError, "archive byteCount mismatch"):
                verify_locusplace_archive(zp_ok, expected_sha256=sha, expected_byte_count=size + 1)

            zp_ch = pathlib.Path(td) / "bad-ch.locusplace"
            sha, size = _make_valid_room_zip(zp_ch, tamper_content_hash=True)
            with self.assertRaisesRegex(ValueError, "contentHash mismatch"):
                verify_locusplace_archive(zp_ch, expected_sha256=sha, expected_byte_count=size)

            zp_ft = pathlib.Path(td) / "bad-file-size.locusplace"
            sha, size = _make_valid_room_zip(zp_ft, tamper_file_bytes=True)
            with self.assertRaisesRegex(ValueError, "byteCount mismatch"):
                verify_locusplace_archive(zp_ft, expected_sha256=sha, expected_byte_count=size)

            zp_fsha = pathlib.Path(td) / "bad-file-sha.locusplace"
            sha, size = _make_valid_room_zip(zp_fsha, tamper_same_length_sha=True)
            with self.assertRaisesRegex(ValueError, "sha256 mismatch for"):
                verify_locusplace_archive(zp_fsha, expected_sha256=sha, expected_byte_count=size)

            zp_undecl = pathlib.Path(td) / "undeclared.locusplace"
            sha, size = _make_valid_room_zip(
                zp_undecl,
                undeclared_member=("catalog/spaces/space.test-room/sneaky.bin", b"extra"),
            )
            with self.assertRaisesRegex(ValueError, "undeclared ZIP members"):
                verify_locusplace_archive(zp_undecl, expected_sha256=sha, expected_byte_count=size)

    def test_rejects_zip_slip_restricted_markers_and_missing_or_invalid_provenance(self):
        with tempfile.TemporaryDirectory() as td:
            for idx, bad_path in enumerate(["../escape.txt", "/abs/path.txt", "catalog\\win\\escape.txt"]):
                zp_slip = pathlib.Path(td) / f"slip-{idx}.locusplace"
                sha, size = _make_valid_room_zip(zp_slip, zip_slip_path=bad_path)
                with self.assertRaisesRegex(ValueError, "unsafe ZIP member path"):
                    verify_locusplace_archive(zp_slip, expected_sha256=sha, expected_byte_count=size)

            zp_res = pathlib.Path(td) / "restricted-prov.locusplace"
            sha, size = _make_valid_room_zip(zp_res, restricted_provenance=True)
            with self.assertRaisesRegex(ValueError, "restricted asset marker"):
                verify_locusplace_archive(zp_res, expected_sha256=sha, expected_byte_count=size)

            zp_res_manifest = pathlib.Path(td) / "restricted-manifest.locusplace"
            sha, size = _make_valid_room_zip(zp_res_manifest, restricted_manifest_detail=True)
            with self.assertRaisesRegex(ValueError, "restricted asset marker"):
                verify_locusplace_archive(zp_res_manifest, expected_sha256=sha, expected_byte_count=size)

            zp_res_filename = pathlib.Path(td) / "restricted-filename.locusplace"
            sha, size = _make_valid_room_zip(
                zp_res_filename,
                extra_files={"catalog/spaces/space.test-room/quixel_bark.png": b"\x89PNG\r\n"},
            )
            with self.assertRaisesRegex(ValueError, "restricted asset marker"):
                verify_locusplace_archive(zp_res_filename, expected_sha256=sha, expected_byte_count=size)

            zp_no_prov = pathlib.Path(td) / "missing-prov.locusplace"
            sha, size = _make_valid_room_zip(zp_no_prov, omit_provenance=True)
            with self.assertRaisesRegex(ValueError, "missing required provenance file"):
                verify_locusplace_archive(zp_no_prov, expected_sha256=sha, expected_byte_count=size)

            zp_empty_rights = pathlib.Path(td) / "empty-rights.locusplace"
            sha, size = _make_valid_room_zip(
                zp_empty_rights,
                provenance_override={
                    "formatVersion": 1,
                    "creatorOrAgency": "Someone",
                    "requestedCredit": "Someone",
                    "license": {},
                },
            )
            with self.assertRaisesRegex(ValueError, "provenance missing valid license or rights"):
                verify_locusplace_archive(zp_empty_rights, expected_sha256=sha, expected_byte_count=size)


class BuildCdnHardeningTests(unittest.TestCase):
    @unittest.skipIf(build_cdn.Image is None, "Pillow not installed")
    def test_bed_preserves_row_order_and_the_low_byte(self):
        pixels = bytes.fromhex("00000001 00ff0100 8001ffff")
        image = build_cdn.Image.frombytes("I", (2, 3), pixels, "raw", "I;16B")
        encoded = io.BytesIO()
        image.convert("I;16").save(encoded, format="PNG")
        self.assertEqual(build_cdn.encode_shore_bed(encoded.getvalue()), (pixels, 2, 3))
        eight_bit = io.BytesIO()
        image.convert("L").save(eight_bit, format="PNG")
        with self.assertRaisesRegex(ValueError, "16-bit"):
            build_cdn.encode_shore_bed(eight_bit.getvalue())

    def test_build_provenance_record_preserves_license_urls_gallery_url_third_party_notices_and_detail(self):
        cand = CandidatePackage(
            package_id="destination.earth-from-space",
            kind="view",
            title="Earth from Space",
            description="Earth from orbit",
            license_id="LicenseRef-EnterLocus-Example",
            file_name="destination.earth-from-space-1.1.7.locusplace",
            url="https://media.enterlocus.net/examples/destination.earth-from-space/destination.earth-from-space-1.1.7.locusplace",
            byte_count=1000,
            sha256="5" * 64,
            features=(),
            download_version="1.1.7",
            app_version="1.1.7",
            differs_from_app=False,
            review_evidence="2026-12-18 audit",
            gallery_localizations={},
            gallery_slug="earth-from-space",
        )
        provenance = {
            "formatVersion": 1,
            "creatorOrAgency": "NASA; Blauw Films; EnterLocus",
            "requestedCredit": "Day: NASA Blue Marble. Clouds: Blauw Films (MIT).",
            "sourcePageURL": "https://earthobservatory.nasa.gov/features/BlueMarble/BlueMarble_2002.php",
            "originalAssetURL": "https://visibleearth.nasa.gov/images/73909/december-blue-marble-next-generation",
            "rights": {
                "statement": "NASA Media Guidelines, no NASA endorsement; Blauw Films MIT.",
                "url": "https://www.nasa.gov/nasa-brand-center/images-and-media/",
            },
            "modificationNotes": "MIT NOTICE: Copyright (c) 2023 Blauw Films.",
            "aiGenerated": False,
        }
        manifest = {
            "provenanceDetail": {
                "formatVersion": 1,
                "components": [
                    {
                        "component": "picture",
                        "aiGenerated": False,
                        "credit": "NASA Blue Marble",
                        "sourcePageURL": "https://earthobservatory.nasa.gov/features/BlueMarble/BlueMarble_2002.php",
                    }
                ],
            }
        }
        rec = build_cdn.build_provenance_record(cand, provenance, manifest, [])
        self.assertEqual(rec["distributionLicenseName"], "Locus Example License v1.1")
        self.assertEqual(rec["distributionLicenseURL"], "https://enterlocus.com/asset-rights/#example-license")
        self.assertEqual(rec["galleryPageURL"], "https://enterlocus.com/gallery/place/earth-from-space/")
        self.assertEqual(rec["originalAssetURL"], provenance["originalAssetURL"])
        self.assertEqual(rec["provenanceDetail"], manifest["provenanceDetail"])
        self.assertTrue(rec["hasProvenanceDetail"])

        notice_urls = {n["noticeURL"] for n in rec["thirdPartyNotices"]}
        self.assertIn("https://heasarc.gsfc.nasa.gov/W3Browse/star-catalog/bsc5p.html", notice_urls)
        self.assertIn("https://www.blauwfilms.com/mit-license-agreement", notice_urls)

        # CC BY 4.0 Room includes demo-room-notices Poly Haven link and CC BY 4.0 URL
        cc_cand = CandidatePackage(
            package_id="space.horizon-atelier",
            kind="room",
            title="Horizon Atelier",
            description="",
            license_id="CC-BY-4.0",
            file_name="space.horizon-atelier-example-1.2.4.locusplace",
            url="https://media.enterlocus.net/examples/space.horizon-atelier/space.horizon-atelier-example-1.2.4.locusplace",
            byte_count=1000,
            sha256="2" * 64,
            features=(),
            download_version="1.2.4",
            app_version="1.2.4",
            differs_from_app=False,
            review_evidence="2026-12-18 audit",
            gallery_localizations={},
            gallery_slug="horizon-atelier",
        )
        cc_rec = build_cdn.build_provenance_record(
            cc_cand,
            {
                "formatVersion": 1,
                "creatorOrAgency": "EnterLocus.com",
                "requestedCredit": "Horizon Atelier by EnterLocus.com",
                "license": {
                    "identifier": "CC-BY-4.0",
                    "name": "Creative Commons Attribution 4.0 International",
                    "url": "https://creativecommons.org/licenses/by/4.0/",
                },
                "modificationNotes": "Original Room.",
                "aiGenerated": True,
                "aiProvider": "OpenAI Codex",
            },
            {},
            [],
        )
        self.assertEqual(cc_rec["distributionLicenseURL"], "https://creativecommons.org/licenses/by/4.0/")
        self.assertTrue(
            any(n["noticeURL"] == "https://enterlocus.com/asset-rights/#demo-room-notices" for n in cc_rec["thirdPartyNotices"])
        )

    def test_convert_sound_block_converts_music_and_skips_unsupported_roles(self):
        with tempfile.TemporaryDirectory() as td:
            out_dir = pathlib.Path(td) / "cdn"
            store = build_cdn.AssetStore(out_dir)
            zp = pathlib.Path(td) / "snd.zip"
            with zipfile.ZipFile(zp, "w") as zf:
                zf.writestr("catalog/spaces/space.x/music.m4a", b"fake-audio")
                zf.writestr("catalog/spaces/space.x/voice.m4a", b"not-used")
            with unittest.mock.patch.object(build_cdn, "transcode_audio_m4a", return_value=b"aac-bytes") as mock_tc:
                with zipfile.ZipFile(zp, "r") as zf:
                    res = build_cdn.convert_sound_block(
                        {
                            "version": 2,
                            "backgroundPriority": 10,
                            "sources": [
                                {"id": "m1", "title": "Theme", "role": "music", "gain": 0.3, "clips": ["music.m4a"]},
                                {"id": "v1", "role": "dialogue", "clips": ["voice.m4a"]},
                            ],
                        },
                        zf,
                        "catalog/spaces/space.x",
                        "room-x",
                        store,
                    )
            self.assertIsNotNone(res)
            assert res is not None
            self.assertEqual(len(res["sources"]), 1)
            self.assertEqual(res["sources"][0]["role"], "music")
            mock_tc.assert_called_once_with(b"fake-audio", ".m4a", mono=False, bitrate="128k")

    def test_compact_room_keeps_off_material_uvs_and_instrument_bindings(self):
        with tempfile.TemporaryDirectory() as td:
            glb = pathlib.Path(td) / "room.glb"
            blob = struct.pack("<15f", 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1)
            doc = {
                "asset": {"version": "2.0"}, "scene": 0, "scenes": [{"nodes": [0]}],
                "nodes": [{"name": "Gauge", "mesh": 0, "extras": {"locusSpeedometer": {"startAngle": -135}}}],
                "meshes": [{"primitives": [{"attributes": {"POSITION": 0, "TEXCOORD_0": 1,
                                                           "TEXCOORD_1": 1}, "material": 0}]}],
                "materials": [{"name": "Dial", "extras": {"locusBakedIndirect": True}}],
                "accessors": [{"bufferView": 0, "count": 3, "type": "VEC3", "componentType": 5126,
                               "min": [0, 0, 0], "max": [1, 1, 0]},
                              {"bufferView": 1, "count": 3, "type": "VEC2", "componentType": 5126}],
                "bufferViews": [{"buffer": 0, "byteLength": 36}, {"buffer": 0, "byteOffset": 36, "byteLength": 24}],
                "buffers": [{"byteLength": len(blob)}],
            }
            text = json.dumps(doc).encode()
            text += b" " * (-len(text) % 4)
            glb.write_bytes(struct.pack("<4sIII4s", b"glTF", 2, 28 + len(text) + len(blob), len(text),
                                        b"JSON") + text + struct.pack("<I", len(blob)) + b"BIN\x00" + blob)
            metadata = {"stats": {}, "animationNames": []}
            build_cdn.compress_model(glb, metadata, room=True)
            packed = build_cdn.glb_header(glb)
            self.assertEqual(metadata["stats"]["triangleCount"], 1)
            self.assertIn("EXT_meshopt_compression", packed["extensionsUsed"])
            self.assertEqual(build_cdn.room_bindings(doc), build_cdn.room_bindings(packed))
            del packed["meshes"][0]["primitives"][0]["attributes"]["TEXCOORD_1"]
            self.assertNotEqual(build_cdn.room_bindings(doc), build_cdn.room_bindings(packed))

    def test_field_transfer_retains_batch_order_for_each_profile(self):
        with tempfile.TemporaryDirectory() as td:
            store = build_cdn.AssetStore(pathlib.Path(td))
            buffers = [bytes([i]) * (3 * 1024**2) for i in (1, 2, 3)]
            paths = [store.put_bytes("motion-" + str(i), "bin", data)
                     for i, data in enumerate(buffers)]
            full = {"urls": paths, "compact": {"urls": paths[1:]}}
            build_cdn.add_field_transfer(full, store)
            for profile, originals in [(full, buffers), (full["compact"], buffers[1:])]:
                self.assertEqual(profile["byteCounts"], list(map(len, originals)))
                parts = profile["gzipParts"]
                encoded = b"".join((store.out_dir / part["url"]).read_bytes() for part in parts)
                self.assertEqual(gzip.decompress(encoded), b"".join(originals))

    def test_transfer_parts_are_lossless_stable_and_optional(self):
        with tempfile.TemporaryDirectory() as td:
            store = build_cdn.AssetStore(pathlib.Path(td))
            glb = random.Random(72).randbytes(5 * 1024**2) + bytes(8 * 1024**2)
            path = store.put_bytes("view-example", "glb", glb)
            exports = []
            for _ in range(2):
                entry = {"glbUrl": path, "stats": {"glbByteCount": 12}}
                build_cdn.add_model_transfer(entry, "glbUrl", store)
                self.assertEqual(entry["stats"]["glbByteCount"], len(glb))
                parts = entry["gzipParts"]
                self.assertEqual(len(parts), 2)
                self.assertTrue(all(p["bytes"] <= 4 * 1024**2 for p in parts))
                encoded = b"".join((pathlib.Path(td) / p["url"]).read_bytes() for p in parts)
                self.assertEqual(len(encoded), sum(p["bytes"] for p in parts))
                self.assertEqual(gzip.decompress(encoded), glb)
                exports.append(parts)
            self.assertEqual(*exports)
            small = {"sceneUrl": store.put_bytes("small", "glb", glb[:120])}
            build_cdn.add_model_transfer(small, "sceneUrl", store)
            self.assertNotIn("gzipParts", small)

    def test_mixed_geometry_and_image_model_uses_bounded_parts(self):
        with tempfile.TemporaryDirectory() as td:
            store = build_cdn.AssetStore(pathlib.Path(td))
            images = random.Random(324).randbytes(6 * 1024**2)
            terrain = {"glbUrl": store.put_bytes("terrain", "glb", images + bytes(1024**2)),
                       "stats": {"compression": "EXT_meshopt_compression"}}
            build_cdn.add_model_transfer(terrain, "glbUrl", store)
            self.assertEqual(len(terrain["gzipParts"]), 2)
            packed = {"sceneUrl": store.put_bytes("packed", "glb", images)}
            build_cdn.add_model_transfer(packed, "sceneUrl", store)
            self.assertNotIn("gzipParts", packed)

    @unittest.skipIf(build_cdn.Image is None, "Pillow not installed")
    def test_irradiance_webp_preserves_subtle_chroma_across_neighbours(self):
        # A shift of one code value in the toe is visible at 64x gain.
        image = build_cdn.Image.new("RGB", (32, 24))
        image.putdata([(5 + x % 3, 8 + y % 4, 9 - x % 2)
                       for y in range(24) for x in range(32)])
        src = io.BytesIO()
        image.save(src, "PNG")
        packed, width, height = build_cdn.encode_image_bytes(
            src.getvalue(), 1024, 1024, quality=92, lossless=True)
        self.assertEqual((width, height), image.size)
        with build_cdn.Image.open(io.BytesIO(packed)) as result:
            self.assertEqual(result.convert("RGB").tobytes(), image.tobytes())

    def test_asset_store_put_bytes_repairs_same_length_corruption(self):
        with tempfile.TemporaryDirectory() as td:
            out_dir = pathlib.Path(td) / "cdn"
            store = build_cdn.AssetStore(out_dir)
            original = b"LOCUS-VALID-PAYLOAD-BYTES-1234567890"
            rel = store.put_bytes("room-test-scene", "glb", original)
            dest = out_dir / rel
            self.assertEqual(dest.read_bytes(), original)

            # Corrupt a single byte while keeping the EXACT same file length
            corrupted = bytearray(original)
            corrupted[0] ^= 0xFF
            dest.write_bytes(bytes(corrupted))
            self.assertEqual(dest.stat().st_size, len(original))
            self.assertNotEqual(dest.read_bytes(), original)

            # Re-emitting via put_bytes must detect hash mismatch and overwrite corrupted bytes
            rel2 = store.put_bytes("room-test-scene", "glb", original)
            self.assertEqual(rel2, rel)
            self.assertEqual(dest.read_bytes(), original)
            self.assertEqual(store.hashes[rel], hashlib.sha256(original).hexdigest())

    def test_asset_store_mark_existing_rejects_same_length_corruption_and_stale_cache(self):
        with tempfile.TemporaryDirectory() as td:
            out_dir = pathlib.Path(td) / "cdn"
            writer = build_cdn.AssetStore(out_dir)
            a_bytes = b"ASSET-A-CONTENT-0001"
            b_bytes = b"ASSET-B-CONTENT-0002"
            rel_a = writer.put_bytes("view-a-pano", "webp", a_bytes)
            rel_b = writer.put_bytes("view-b-ibl", "webp", b_bytes)
            expected_hashes = {rel_a: writer.hashes[rel_a], rel_b: writer.hashes[rel_b]}

            # 1. Clean cache hit passes with both filename prefix and full SHA-256 verification
            reader_ok = build_cdn.AssetStore(out_dir)
            self.assertTrue(reader_ok.mark_existing([rel_a, rel_b], expected_hashes=expected_hashes))
            self.assertEqual(reader_ok.written, {rel_a: len(a_bytes), rel_b: len(b_bytes)})

            # 2. Stale / mismatched expected_hashes fails atomically without polluting store.written
            stale_hashes = {rel_a: writer.hashes[rel_a], rel_b: "0" * 64}
            reader_stale = build_cdn.AssetStore(out_dir)
            self.assertFalse(reader_stale.mark_existing([rel_a, rel_b], expected_hashes=stale_hashes))
            self.assertEqual(reader_stale.written, {})

            # 3. Same-length byte corruption on disk fails BOTH with and without expected_hashes
            corrupted_b = bytearray(b_bytes)
            corrupted_b[-1] ^= 0x01
            (out_dir / rel_b).write_bytes(bytes(corrupted_b))
            self.assertEqual((out_dir / rel_b).stat().st_size, len(b_bytes))

            reader_corrupt_no_map = build_cdn.AssetStore(out_dir)
            self.assertFalse(reader_corrupt_no_map.mark_existing([rel_a, rel_b]))
            self.assertEqual(reader_corrupt_no_map.written, {})

            reader_corrupt_with_map = build_cdn.AssetStore(out_dir)
            self.assertFalse(reader_corrupt_with_map.mark_existing([rel_a, rel_b], expected_hashes=expected_hashes))
            self.assertEqual(reader_corrupt_with_map.written, {})


@unittest.skipUnless(_has_support_origin_main(), "../locus-support origin/main not available")
class UpstreamCatalogBoundaryTests(unittest.TestCase):
    EXPECTED_VERSION_DIFFS = {
        "space.hilltop-villa": ("1.1.2", "1.1.3"),
        "space.alpine-scriptorium": ("1.1.9", "1.1.10"),
        "space.christmas-cabin-living-room": ("1.4.3", "1.4.5"),
        "space.cloud-promenade-terrace": ("2.0.10", "2.0.11"),
        "destination.tropical-shallow-bay": ("1.1.1", "2.0.13"),
        "destination.chalk-dune-dawn": ("1.4.0", "1.4.1"),
        "destination.alpine-ridge": ("1.5.0", "1.5.1"),
        "destination.celestial-cloud-sea": ("1.0.4", "1.0.14"),
    }

    def test_real_locus_support_origin_main_boundary_counts_and_diffs(self):
        gallery = load_json_from_git(SUPPORT_REPO, "origin/main:data/gallery.json")
        examples = load_json_from_git(SUPPORT_REPO, "origin/main:data/place-examples.json")
        reviews = load_json_from_git(SUPPORT_REPO, "origin/main:.github/place-redistribution.json")

        res = filter_eligible_packages(gallery, examples, reviews)
        rooms = [c for c in res.eligible if c.kind == "room"]
        views = [c for c in res.eligible if c.kind == "view"]

        self.assertEqual(len(rooms), 20)
        self.assertEqual(len(views), 20)
        self.assertEqual(len(res.eligible), 40)

        # Verify every eligible item is strictly free in gallery and has exact review SHA-256
        gallery_by_id = {p["id"]: p for p in gallery["places"]}
        for cand in res.eligible:
            self.assertEqual(gallery_by_id[cand.package_id]["access"], "free")
            self.assertTrue(cand.gallery_slug)
            rev = reviews[f"{cand.package_id}/{cand.file_name}"]
            self.assertEqual(cand.sha256, rev["sha256"])
            self.assertEqual(cand.byte_count, rev["byteCount"])

        # Verify exact 8 download-vs-App version diffs
        actual_diffs = {
            c.package_id: (c.download_version, c.app_version)
            for c in res.eligible
            if c.differs_from_app
        }
        self.assertEqual(actual_diffs, self.EXPECTED_VERSION_DIFFS)

        # Verify unlisted technical previews, withdrawn entries, and all supporter entries are excluded
        excluded_ids = {e["packageID"] for e in res.excluded}
        self.assertIn("space.sakura-express", excluded_ids)
        self.assertIn("destination.sakura-coast", excluded_ids)
        self.assertIn("space.coastal-pergola-patio", excluded_ids)
        supporter_ids = {p["id"] for p in gallery["places"] if p.get("access") != "free"}
        eligible_ids = {c.package_id for c in res.eligible}
        self.assertEqual(eligible_ids & supporter_ids, set())

    @unittest.skipUnless((CDN_DIR / "catalog.json").is_file(), "public/cdn/catalog.json not built")
    def test_built_cdn_matches_upstream_boundary_and_audio_roles(self):
        gallery = load_json_from_git(SUPPORT_REPO, "origin/main:data/gallery.json")
        examples = load_json_from_git(SUPPORT_REPO, "origin/main:data/place-examples.json")
        reviews = load_json_from_git(SUPPORT_REPO, "origin/main:.github/place-redistribution.json")
        expected = {c.package_id: c for c in filter_eligible_packages(gallery, examples, reviews).eligible}

        catalog = json.loads((CDN_DIR / "catalog.json").read_text(encoding="utf-8"))
        attributions = json.loads((CDN_DIR / "attributions.json").read_text(encoding="utf-8"))
        matrix = json.loads((CDN_DIR / "support-matrix.json").read_text(encoding="utf-8"))

        built_items = catalog["rooms"] + catalog["views"]
        self.assertEqual(len(catalog["rooms"]), 20)
        attr_by_id = {i["packageID"]: i for i in attributions["items"]}
        approved = set(expected)
        # A Gallery sync contains every eligible asset. The dedicated site
        # has an editorial selection and adds two separately audited editions.
        if matrix.get("webEditions"):
            beach, ridge = "destination.sunlit-bay", "destination.snowy-alpine-ridge"
            editions = {beach: "crescent", ridge: "winter"}
            self.assertEqual(matrix["webEditions"], list(editions))
            approved.remove("destination.bioluminescent-mangrove-lagoon")
            free = {p["id"] for p in gallery["places"] if p["access"] == "free"}
            for pid, folder in editions.items():
                self.assertNotIn(pid, expected)
                self.assertIn(pid, free)
                approved.add(pid)
                receipt = json.loads((ROOT / "scripts" / folder / "reviewed.json").read_bytes())
                self.assertEqual(attr_by_id[pid]["packageSHA256"], receipt["packageSHA256"])
                self.assertEqual(attr_by_id[pid]["distributionLicense"], "LicenseRef-EnterLocus-Web")
                self.assertEqual(attr_by_id[pid]["downloadVersion"], receipt["version"])
                web = next(v for v in catalog["views"] if v["id"] == pid)
                for path, sha in receipt["webHashes"].items():
                    self.assertIn(path, json.dumps(web))
                    self.assertEqual(hashlib.sha256((CDN_DIR / path).read_bytes()).hexdigest(), sha)
        self.assertEqual(len(built_items), len(approved))
        self.assertEqual({i["id"] for i in built_items}, approved)
        self.assertEqual(set(attr_by_id), approved)
        self.assertEqual({i["id"] for i in matrix["entries"]}, approved)

        for pid in expected.keys() & approved:
            cand = expected[pid]
            a = attr_by_id[pid]
            self.assertEqual(a["packageSHA256"], cand.sha256)
            self.assertEqual(a["downloadVersion"], cand.download_version)
            self.assertEqual(a["distributionLicense"], cand.license_id)
            self.assertIsInstance(a["thirdPartyNotices"], list, pid)
            if a["hasProvenanceDetail"]:
                self.assertTrue(a["provenanceDetail"], pid)
            for required in build_cdn.PACKAGE_THIRD_PARTY_NOTICES.get(pid, []):
                self.assertIn(required, a["thirdPartyNotices"], pid)

        # Verify 1:1 audio match across allowed roles (background, effect, music)
        referenced_audio: set[str] = set()
        for item in built_items:
            snd = item.get("sound")
            if not snd:
                continue
            for src in snd.get("sources", []):
                self.assertIn(src["role"], ("background", "effect", "music"))
                for clip in src["clips"]:
                    referenced_audio.add(pathlib.Path(clip).name)

        disk_audio = {
            p.name
            for p in (CDN_DIR / "assets").iterdir()
            if p.suffix.lower() in (".m4a", ".mp3", ".wav", ".ogg", ".opus", ".aac")
        }
        self.assertEqual(disk_audio, referenced_audio)


if __name__ == "__main__":
    unittest.main()
