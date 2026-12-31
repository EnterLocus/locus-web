#!/usr/bin/env python3
"""Build, verify, deploy web.enterlocus.com to Cloudflare Pages, and push a clean
public source snapshot to EnterLocus/locus-web.
"""

from __future__ import annotations

import argparse
import os
from pathlib import Path
import subprocess
import sys
import tempfile

SCRIPT_DIR = Path(__file__).resolve().parent
ROOT = SCRIPT_DIR.parent
sys.path.insert(0, os.fspath(SCRIPT_DIR))
import sync_public_source as sync  # noqa: E402

DEFAULT_PAGES_PROJECT = "locus-web"
DEFAULT_PUBLIC_REPO = "https://github.com/EnterLocus/locus-web.git"
DEFAULT_DEPLOYMENT_URL = "https://web.enterlocus.com/"
PUBLIC_AUTHOR_NAME = "EnterLocus"
PUBLIC_AUTHOR_EMAIL = "71942669+alphonsez1@users.noreply.github.com"


def run(cmd, *, cwd=ROOT, capture=False):
    return subprocess.run(
        cmd,
        cwd=os.fspath(cwd),
        check=True,
        text=True,
        stdout=subprocess.PIPE if capture else None,
        stderr=subprocess.PIPE if capture else None,
    )


def ensure_clean_worktree() -> str:
    status = run(["git", "status", "--porcelain"], capture=True).stdout.strip()
    if status:
        raise RuntimeError(
            "Working tree has uncommitted changes. Commit or stash before deploying/publishing:\n"
            + status
        )
    return run(["git", "rev-parse", "HEAD"], capture=True).stdout.strip()


def deploy_pages(project_name: str, dry_run: bool) -> None:
    print("==> Building dist/ ...")
    run(["pnpm", "run", "build"])
    print("==> Verifying static release against docs/web-content.lock.json ...")
    run([sys.executable, "scripts/pipeline/verify_static.py", "dist"])
    cmd = ["npx", "wrangler", "pages", "deploy", "dist", "--project-name", project_name, "--branch", "main"]
    if dry_run:
        print("==> [dry-run] Would run:", " ".join(cmd))
        return
    print("==> Deploying to Cloudflare Pages ...")
    run(cmd)


def publish_snapshot(
    sha: str,
    public_repo: str,
    deployment_url: str,
    dry_run: bool,
) -> None:
    with tempfile.TemporaryDirectory(prefix="locus-web-public-") as tmp:
        target = Path(tmp) / "public"
        print(f"==> Preparing clean snapshot for {public_repo} ({sha[:12]}) ...")
        run(["git", "clone", public_repo, os.fspath(target)], cwd=Path(tmp))

        # Handle brand-new empty repositories cleanly (no HEAD / no main branch yet).
        has_head = subprocess.run(
            ["git", "-C", os.fspath(target), "rev-parse", "--verify", "HEAD"],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        ).returncode == 0
        if not has_head:
            run(["git", "checkout", "-b", "main"], cwd=target)

        count = sync.export_snapshot(ROOT, sha, target, deployment_url)
        print(f"==> Exported and secret-checked {count} files.")

        run(["git", "config", "user.name", PUBLIC_AUTHOR_NAME], cwd=target)
        run(["git", "config", "user.email", PUBLIC_AUTHOR_EMAIL], cwd=target)
        run(["git", "add", "-A"], cwd=target)

        if has_head:
            diff_rc = subprocess.run(
                ["git", "-C", os.fspath(target), "diff", "--cached", "--quiet"]
            ).returncode
            if diff_rc == 0:
                print("==> Public snapshot is already up to date. Nothing to push.")
                return

        message = f"Publish deployed source {sha[:12]}"
        run(["git", "commit", "-m", message], cwd=target)
        if dry_run:
            print(f"==> [dry-run] Would push commit '{message}' to {public_repo} main.")
            return
        print(f"==> Pushing '{message}' to {public_repo} main ...")
        run(["git", "push", "origin", "HEAD:main"], cwd=target)
        print("==> Public snapshot published.")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project-name", default=DEFAULT_PAGES_PROJECT)
    parser.add_argument("--public-repo", default=DEFAULT_PUBLIC_REPO)
    parser.add_argument("--deployment-url", default=DEFAULT_DEPLOYMENT_URL)
    parser.add_argument("--skip-deploy", action="store_true", help="Only sync the clean public snapshot")
    parser.add_argument("--dry-run", action="store_true", help="Verify and stage locally without deploying or pushing")
    args = parser.parse_args()

    try:
        sha = ensure_clean_worktree()
        if not args.skip_deploy:
            deploy_pages(args.project_name, args.dry_run)
        publish_snapshot(sha, args.public_repo, args.deployment_url, args.dry_run)
    except (RuntimeError, subprocess.CalledProcessError) as error:
        print(f"error: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
