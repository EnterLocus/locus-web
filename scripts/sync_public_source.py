#!/usr/bin/env python3
"""Export a sanitized, secret-checked tracked-source snapshot into a public Git checkout.

This script prepares the target worktree only. It does not commit or push.
"""

from __future__ import annotations

import argparse
import io
import json
import os
from pathlib import Path, PurePosixPath
import re
import shutil
import subprocess
import sys
import tarfile
from typing import List, Optional, Sequence, Tuple
from urllib.parse import urlparse


PROVENANCE_FILE = "PUBLIC_SOURCE.json"
_SHA_RE = re.compile(r"^[0-9a-fA-F]{40,64}$")

_EXCLUDED_DIRECTORIES = frozenset(
    {
        ".agents",
        ".augment",
        ".cache",
        ".claude",
        ".codex",
        ".codex-worktrees",
        ".cursor",
        ".git",
        ".github",
        ".mypy_cache",
        ".pytest_cache",
        ".pnpm-store",
        ".ruff_cache",
        ".scratch",
        ".turbo",
        ".venv",
        ".windsurf",
        ".wrangler",
        "__pycache__",
        "build",
        "coverage",
        "dist",
        "node_modules",
        "out",
        "scratch",
        "venv",
    }
)
_EXCLUDED_SUBTREES = frozenset(
    {
        ("public", "cdn"),
        ("public", "places"),
    }
)
_EXCLUDED_FILES = frozenset(
    {"AGENT.md", "AGENTS.md", "CLAUDE.md", "GEMINI.md", ".DS_Store"}
)

_LEAK_PATTERNS = (
    (
        "API key or access token",
        re.compile(
            r"\b(?:AKIA[0-9A-Z]{16}|(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}"
            r"|sk-[A-Za-z0-9_-]{20,}|fal_[A-Za-z0-9_-]{16,})\b"
        ),
    ),
    ("Private key block", re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----")),
    ("Authorization header", re.compile(r"Authorization:\s*(?:Bearer|Basic)\s+\S+")),
    (
        "Hardcoded secret assignment",
        re.compile(
            r"(?i)(?:api[_-]?key|secret|password|passwd|access[_-]?token|private[_-]?key"
            r"|account[_-]?id|r2[_-]?token|cf_api)\s*[:=]\s*['\"][^'\"]{6,}['\"]"
        ),
    ),
    (
        "Local personal path",
        re.compile(r"/Users/[a-zA-Z0-9._-]+|~/" + r"Library/CloudStorage|\bDrop" + r"box\b"),
    ),
    (
        "Personal email address",
        re.compile(r"[A-Za-z0-9._%+-]+@(?:gmail|icloud|qq|163|outlook|hotmail|yahoo)\.[A-Za-z]{2,}"),
    ),
    (
        "Internal or private endpoint URL",
        re.compile(
            r"https?://[^\s\"'<>]*(?:dev\.enter" + r"locus|staging\.enter" + r"locus"
            r"|r2\.cloudflare" + r"storage|workers\.dev)[^\s\"'<>]*"
        ),
    ),
)

# Known upstream third-party copyright notices that are legally required to travel with the code.
_ALLOWLISTED_MATCHES = frozenset(
    {
        ("THIRD_PARTY_NOTICES.txt", "arseny.kapoulkine" + "@gmail.com"),
    }
)


class SnapshotError(RuntimeError):
    """The requested snapshot cannot safely be prepared."""


def _run_git(directory: Path, arguments: Sequence[str], *, text: bool = True):
    try:
        return subprocess.run(
            ["git", "-C", os.fspath(directory), *arguments],
            check=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            text=text,
        )
    except FileNotFoundError as error:
        raise SnapshotError("git is required to prepare a public snapshot") from error
    except subprocess.CalledProcessError as error:
        detail = error.stderr.strip() if isinstance(error.stderr, str) else ""
        raise SnapshotError(detail or "git could not read the supplied repository") from error


def _repository_root(directory: Path, label: str) -> Path:
    if not directory.is_dir():
        raise SnapshotError("{} must be an existing directory".format(label))
    root = _run_git(directory, ["rev-parse", "--show-toplevel"]).stdout.strip()
    if not root:
        raise SnapshotError("{} must be a checked-out Git repository".format(label))
    return Path(root).resolve()


def _is_within(child: Path, parent: Path) -> bool:
    try:
        child.relative_to(parent)
        return True
    except ValueError:
        return False


def _validate_locations(source: Path, target: Path) -> Tuple[Path, Path]:
    source_root = _repository_root(source, "--source")
    if target == Path(target.anchor):
        raise SnapshotError("refusing to use a filesystem root as --target")
    target_root = _repository_root(target, "--target")
    if target.resolve() != target_root:
        raise SnapshotError("--target must name the root of its checked-out Git repository")
    if _is_within(target_root, source_root) or _is_within(source_root, target_root):
        raise SnapshotError("--source and --target must be separate, non-overlapping repositories")
    return source_root, target_root


def _validated_commit(source: Path, sha: str) -> str:
    if not _SHA_RE.fullmatch(sha):
        raise SnapshotError("--sha must be a full hexadecimal Git commit ID")
    resolved = _run_git(source, ["rev-parse", "--verify", sha + "^{commit}"]).stdout.strip()
    if resolved.lower() != sha.lower():
        raise SnapshotError("--sha must be a full commit ID, not an abbreviated revision")
    return resolved


def _validate_deployment_url(value: str) -> str:
    parsed = urlparse(value)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        raise SnapshotError("--deployment-url must be an absolute http(s) URL")
    return value


def _safe_archive_path(name: str) -> Tuple[str, ...]:
    path = PurePosixPath(name)
    if not name or path.is_absolute() or any(part in {"", ".", ".."} for part in path.parts):
        raise SnapshotError("archive contains an unsafe path: {!r}".format(name))
    return path.parts


def _is_excluded(parts: Tuple[str, ...]) -> bool:
    if any(part in _EXCLUDED_DIRECTORIES for part in parts):
        return True
    for subtree in _EXCLUDED_SUBTREES:
        if len(parts) >= len(subtree) and parts[: len(subtree)] == subtree:
            return True
    name = parts[-1]
    if name in _EXCLUDED_FILES:
        return True
    if name.startswith(".env") and name != ".env.example":
        return True
    if len(parts) == 1 and name == PROVENANCE_FILE:
        return True
    return False


def _clear_target_worktree(target: Path) -> None:
    for entry in target.iterdir():
        if entry.name == ".git":
            continue
        if entry.is_symlink() or entry.is_file():
            entry.unlink()
        elif entry.is_dir():
            shutil.rmtree(entry)


def scan_snapshot_for_leaks(target: Path) -> List[str]:
    findings: List[str] = []
    for path in sorted(target.rglob("*")):
        if not path.is_file() or ".git" in path.parts:
            continue
        rel = path.relative_to(target).as_posix()
        raw = path.read_bytes()
        if b"\x00" in raw[:4096]:
            continue
        text = raw.decode("utf-8", errors="ignore")
        for label, pattern in _LEAK_PATTERNS:
            for match in pattern.finditer(text):
                value = match.group(0)
                if (rel, value) in _ALLOWLISTED_MATCHES:
                    continue
                line_no = text.count("\n", 0, match.start()) + 1
                findings.append("{} in {}:{} ({})".format(label, rel, line_no, value))
    return findings


def export_snapshot(
    source: Path,
    sha: str,
    target: Path,
    deployment_url: Optional[str] = None,
) -> int:
    source_root, target_root = _validate_locations(source, target)
    commit = _validated_commit(source_root, sha)
    url = _validate_deployment_url(deployment_url) if deployment_url else None

    archive = _run_git(source_root, ["archive", "--format=tar", commit], text=False).stdout
    _clear_target_worktree(target_root)

    exported_count = 0
    with tarfile.open(fileobj=io.BytesIO(archive), mode="r:") as tar:
        for member in tar.getmembers():
            if member.isdir():
                continue
            parts = _safe_archive_path(member.name)
            if _is_excluded(parts):
                continue
            if member.issym() or member.islnk():
                raise SnapshotError("refusing to export symlink into public snapshot: {}".format(member.name))
            if not member.isfile():
                raise SnapshotError("refusing to export non-regular file: {}".format(member.name))
            stream = tar.extractfile(member)
            if stream is None:
                raise SnapshotError("failed to read archived file: {}".format(member.name))
            destination = target_root.joinpath(*parts)
            destination.parent.mkdir(parents=True, exist_ok=True)
            destination.write_bytes(stream.read())
            if member.mode & 0o111:
                destination.chmod(0o755)
            exported_count += 1

    provenance = {
        "sourceCommit": commit,
        **({"deploymentUrl": url} if url else {}),
    }
    (target_root / PROVENANCE_FILE).write_text(
        json.dumps(provenance, indent=2) + "\n",
        encoding="utf-8",
    )

    findings = scan_snapshot_for_leaks(target_root)
    if findings:
        _clear_target_worktree(target_root)
        raise SnapshotError(
            "Refusing to publish snapshot; sensitive content detected:\n- "
            + "\n- ".join(findings)
        )

    return exported_count


def main(argv: Optional[Sequence[str]] = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--source", type=Path, required=True, help="Source private repository root")
    parser.add_argument("--sha", required=True, help="Full commit SHA to export")
    parser.add_argument("--target", type=Path, required=True, help="Checked-out public repository root")
    parser.add_argument("--deployment-url", default="https://web.enterlocus.com/", help="Live site URL")
    args = parser.parse_args(argv)

    try:
        count = export_snapshot(args.source, args.sha, args.target, args.deployment_url)
    except SnapshotError as error:
        print(f"error: {error}", file=sys.stderr)
        return 1
    print(f"Prepared clean public snapshot ({count} files) from {args.sha[:12]}.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
