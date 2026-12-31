"""Tests for sanitized public source snapshot export and leak prevention."""

import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "scripts"))
import sync_public_source as sync  # noqa: E402


def _git(repo: Path, *args: str) -> str:
    return subprocess.check_output(["git", "-C", str(repo), *args], text=True).strip()


class PublicSourceSnapshotTests(unittest.TestCase):
    def _init_repo(self, path: Path) -> None:
        path.mkdir(parents=True, exist_ok=True)
        _git(path, "init", "-b", "main")
        _git(path, "config", "user.name", "Test")
        _git(path, "config", "user.email", "test@example.com")

    def _commit_files(self, repo: Path, files: dict) -> str:
        for rel, content in files.items():
            dest = repo / rel
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_text(content, encoding="utf-8")
        _git(repo, "add", "-A")
        _git(repo, "commit", "-m", "fixture")
        return _git(repo, "rev-parse", "HEAD")

    def test_excludes_private_files_keeps_env_example_and_allowlisted_notice(self):
        with tempfile.TemporaryDirectory() as tmp:
            src = Path(tmp) / "src"
            dst = Path(tmp) / "dst"
            self._init_repo(src)
            self._init_repo(dst)
            sha = self._commit_files(
                src,
                {
                    "README.md": "# Locus Web\n",
                    ".env.example": "VITE_CDN_BASE_URL=\n",
                    ".env.local": "SECRET_KEY=topsecret123\n",
                    "AGENTS.md": "internal instructions\n",
                    ".github/workflows/private.yml": "name: private\n",
                    "public/cdn/catalog.json": "{}\n",
                    "public/places/ocean-line.webp": "img",
                    "public/og-ocean-line.jpg": "og",
                    "THIRD_PARTY_NOTICES.txt": "Copyright (C) 2016-2022, by Arseny Kapoulkine (arseny.kapoulkine" + "@gmail.com)\n",
                },
            )

            count = sync.export_snapshot(src, sha, dst, "https://web.enterlocus.com/")
            self.assertEqual(count, 4)
            self.assertTrue((dst / "README.md").exists())
            self.assertTrue((dst / ".env.example").exists())
            self.assertTrue((dst / "public/og-ocean-line.jpg").exists())
            self.assertTrue((dst / "THIRD_PARTY_NOTICES.txt").exists())
            self.assertFalse((dst / ".env.local").exists())
            self.assertFalse((dst / "AGENTS.md").exists())
            self.assertFalse((dst / ".github").exists())
            self.assertFalse((dst / "public/cdn").exists())
            self.assertFalse((dst / "public/places").exists())

            prov = json.loads((dst / sync.PROVENANCE_FILE).read_text(encoding="utf-8"))
            self.assertEqual(prov, {"sourceCommit": sha, "deploymentUrl": "https://web.enterlocus.com/"})

    def test_rejects_credentials_personal_email_and_local_paths(self):
        cases = {
            "token.ts": "const tok = '" + "ghp_" + "1234567890abcdefghij123456" + "';\n",
            "path.py": "ROOT = '" + "/Users/" + "alice/Projects/secret'\n",
            "mail.md": "Contact owner" + "@gmail.com for access.\n",
            "secret.ts": "const api" + "_key = 'supersecretvalue123';\n",
            "internal.ts": "const u = 'https://dev." + "enterlocus.com/api';\n",
        }
        for filename, content in cases.items():
            with self.subTest(filename=filename), tempfile.TemporaryDirectory() as tmp:
                src = Path(tmp) / "src"
                dst = Path(tmp) / "dst"
                self._init_repo(src)
                self._init_repo(dst)
                sha = self._commit_files(src, {filename: content})
                with self.assertRaises(sync.SnapshotError):
                    sync.export_snapshot(src, sha, dst, "https://web.enterlocus.com/")
                # Target worktree must be cleared on failure
                self.assertEqual([p.name for p in dst.iterdir()], [".git"])


if __name__ == "__main__":
    unittest.main()
