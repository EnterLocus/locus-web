"""The static release gate rejects substitutions even in a valid Vite layout."""

import gzip
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts/pipeline"))
import verify_static as gate  # noqa: E402


class StaticDistribution(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        root = Path(temp.name)
        paths = patch.object(gate, "ROOT", root)
        paths.start()
        self.addCleanup(paths.stop)
        self.site = root / "dist"
        self.cdn = self.site / "cdn"
        for folder in ["src/audio", "src/core", "public", "dist/assets", "dist/cdn/assets", "dist/places"]:
            (root / folder).mkdir(parents=True)
        for file in ["dist/index.html",
                     "THIRD_PARTY_NOTICES.txt", "dist/assets/THIRD_PARTY_NOTICES-abc.txt"]:
            (root / file).write_bytes(b"fixture")
        for static_name in gate.STATIC_PUBLIC:
            for base in (root / "public", root / "dist"):
                target_path = base / static_name
                target_path.parent.mkdir(parents=True, exist_ok=True)
                target_path.write_bytes(b"fixture")
        for target in ("three", "index", "skyPixels.worker", "firework.worker", "rain.worker", "music.worker"):
            (self.site / "assets" / (target + "-abc.js")).write_bytes(b"test")
        (self.site / "assets/index-abc.css").write_bytes(b"css")
        (self.site / "places/ocean-line-full.webp").write_bytes(b"cover")
        (root / "src/core/scenes.json").write_text("[]")
        (root / "src/audio/roomTracks.json").write_text(json.dumps({
            "tracks": [{"sha256": gate.digest(b"private")}], "bundle": {"sha256": gate.digest(b"bundle")}
        }))
        self.package = {"id": gate.COAST, "license": gate.WEB, "downloadVersion": "1"}
        self.entry = dict(self.package)
        self.ridge = dict(self.package, id=gate.RIDGE)
        self.notice = {"packageID": gate.COAST, "distributionLicense": gate.WEB,
                       "downloadVersion": "1", "reviewEvidence": "checked",
                       "packageSHA256": gate.digest(b"package")}
        self.asset = self.add_asset(b"ambient")
        self.package["sound"] = {"sources": [{"role": "background", "clips": [self.asset]}]}
        self.write()
        self.lock = gate.inspect_release(self.site)

    def add_asset(self, data):
        path = "assets/audio." + gate.digest(data)[:10] + ".m4a"
        (self.cdn / path).write_bytes(data)
        return path

    def write(self):
        catalog = {"views": [self.package, self.ridge], "rooms": [], "sharedSky": {}}
        manifest = {"entries": [self.entry, self.ridge], "webEditions": [gate.COAST, gate.RIDGE],
                    "skipped": [], "builtCounts": {"views": 2, "rooms": 0}, "totalAssetBytes": 7}
        ridge = dict(self.notice, packageID=self.ridge["id"], distributionLicense=self.ridge["license"])
        for name, value in [("catalog", catalog), ("support-matrix", manifest),
                            ("attributions", {"items": [self.notice, ridge]})]:
            (self.cdn / (name + ".json")).write_text(json.dumps(value))

    def test_ridge_must_be_the_first_party_web_edition(self):
        self.ridge.update(license="LicenseRef-EnterLocus-Example")
        self.write()
        with self.assertRaisesRegex(ValueError, "License mismatch"):
            gate.inspect_release(self.site)
        self.ridge.update(id=gate.RETIRED)
        self.write()
        with self.assertRaisesRegex(ValueError, "Retired View"):
            gate.inspect_release(self.site)

    def test_public_tree_is_closed(self):
        gate.verify(self.site, self.lock)
        for extra in ("assets/index-other.js", "private.zip", "cdn/unlisted.locusplace"):
            path = self.site / extra
            path.write_bytes(b"unreviewed")
            with self.assertRaisesRegex(ValueError, "extra"):
                gate.verify(self.site, self.lock)
            path.unlink()
        (self.site / "loop").symlink_to(self.cdn)
        with self.assertRaisesRegex(ValueError, "Symlink"):
            gate.verify(self.site, self.lock)

    def test_provenance_and_images_pinned(self):
        (self.site / "places/ocean-line-full.webp").write_bytes(b"other")
        with self.assertRaisesRegex(ValueError, "differs.*covers"):
            gate.verify(self.site, self.lock)
        (self.site / "places/ocean-line-full.webp").write_bytes(b"cover")
        self.notice["reviewEvidence"] = "changed"
        self.write()
        with self.assertRaisesRegex(ValueError, "differs.*metadata"):
            gate.verify(self.site, self.lock)
        self.notice["distributionLicense"] = "CC-BY-4.0"
        self.write()
        with self.assertRaisesRegex(ValueError, "License mismatch"):
            gate.verify(self.site, self.lock)

    def test_unapproved_audio_blocked_even_with_new_name_and_background_role(self):
        source = self.package["sound"]["sources"][0]
        source["role"] = "music"
        self.write()
        gate.inspect_release(self.site)
        source["role"] = "dialogue"
        self.write()
        with self.assertRaisesRegex(ValueError, "Unsupported sound role"):
            gate.inspect_release(self.site)
        source.update(role="background", clips=[self.add_asset(b"private")])
        (self.cdn / self.asset).unlink()
        self.write()
        with self.assertRaisesRegex(ValueError, "Unexpected content"):
            gate.inspect_release(self.site)

    def test_same_length_damage_and_changed_transfer(self):
        (self.cdn / self.asset).write_bytes(b"changed")
        with self.assertRaisesRegex(ValueError, "Unexpected content"):
            gate.verify(self.site, self.lock)
        blob = gzip.compress(b"changed")
        part = "assets/mesh." + gate.digest(blob)[:10] + ".bin"
        (self.cdn / part).write_bytes(blob)
        node = {"gzipParts": [{"url": part, "bytes": len(blob)}], "glbUrl": self.asset}
        gate.verify_transfers(node, self.cdn)
        (self.cdn / self.asset).write_bytes(b"ambient")
        with self.assertRaisesRegex(ValueError, "Transfer mismatch"):
            gate.verify_transfers(node, self.cdn)
        node["glbUrl"] = "../private"
        with self.assertRaisesRegex(ValueError, "Transfer path"):
            gate.verify_transfers(node, self.cdn)
