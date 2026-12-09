"""Seed this branch's Neon object-storage bucket with the TTS checkpoint files.

The private `voca-tts-assets` bucket (declared in neon.ts, branch-scoped) holds
ONLY the three gated checkpoint files of `gradium/phonon-40m-multilingual`
(config, tokenizer, q8 weights) — the browser-TTS asset route streams exactly
them (see `voca.services.tts_assets`). Voice files are public on Hugging Face
and are never uploaded. Idempotent: a `head_object` size match skips the
download+upload, so re-running on a fresh clone of the branch is cheap and
safe.

Downloads shell out to the `hf` CLI, which uses the machine's cached HF auth
(the gating terms for the model were accepted once — see `hf auth whoami`
/ `hf login`). Uploads carry `ContentType` + `CacheControl="public,
max-age=31536000, immutable"` (`neon buckets object put` has no Cache-Control
flag, so boto3 does the upload).

Usage: `uv run task tts-assets:seed` (dotenv `src/voca/.env` provides the
branch-scoped AWS_* storage env from `neon env pull`).
"""

import subprocess
import sys
import tempfile
from pathlib import Path

from botocore.exceptions import ClientError

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from voca.services.tts_assets import (  # noqa: E402
    ASSET_BUCKET,
    get_bucket_client,
)

# The gated HF repo serving the checkpoint (download needs acceptance of the
# repo's terms, hence the `hf` CLI + cached auth instead of bare URLs).
REPO_ID = "gradium/phonon-40m-multilingual"

# One entry per bucket key: expected size (bytes, verified against the HF
# listing) + the ContentType to set on upload. Exactly the three checkpoint
# files — voices stay on HF. Keys must keep matching the backend allowlist
# (tests/test_tts_assets_manifest.py guards this).
MANIFEST = [
    {
        "key": "phonon-40m-multilingual/config.json",
        "size": 4674,
        "content_type": "application/json",
    },
    {
        "key": "phonon-40m-multilingual/tokenizer.json",
        "size": 277749,
        "content_type": "application/json",
    },
    {
        "key": "phonon-40m-multilingual/model.q8.gguf",
        "size": 74553568,
        "content_type": "application/octet-stream",
    },
]

# Immutable content + stable keys: the browser's audio cache (and phonon-tts's
# Cache API) keys by URL, so objects are named for good once uploaded.
CACHE_CONTROL = "public, max-age=31536000, immutable"


def _hf_auth_ok() -> bool:
    return subprocess.run(
        ["hf", "auth", "whoami"], capture_output=True, timeout=60
    ).returncode == 0


def _download_to_tmp(filepath: str, local_dir: str) -> None:
    proc = subprocess.run(
        ["hf", "download", REPO_ID, filepath, "--local-dir", local_dir],
        capture_output=True,
        text=True,
        timeout=1800,
    )
    if proc.returncode != 0:
        sys.exit(f"hf download failed for {filepath!r}: {(proc.stderr + proc.stdout).strip()}")


def already_uploaded(client, entry: dict) -> bool:
    """True when the branch's bucket already holds this exact-size object."""
    try:
        head = client.head_object(Bucket=ASSET_BUCKET, Key=entry["key"])
    except ClientError:
        return False
    return int(head.get("ContentLength", -1)) == entry["size"]


def seed() -> int:
    if not _hf_auth_ok():
        sys.exit(
            "The `hf` CLI is not authenticated — speech checkpoint downloads are gated; "
            "run `hf login` (terms acceptance for gradium/phonon-40m-multilingual) and retry."
        )
    client = get_bucket_client()
    uploaded = 0
    for entry in MANIFEST:
        if already_uploaded(client, entry):
            print(f"= {entry['key']} ({entry['size']} bytes present; skipping)")
            continue
        filepath = entry["key"].split("/")[-1]
        with tempfile.TemporaryDirectory() as local_dir:
            _download_to_tmp(filepath, local_dir)
            downloaded = Path(local_dir) / filepath
            actual = downloaded.stat().st_size
            if actual != entry["size"]:
                sys.exit(
                    f"downloaded {filepath!r} has {actual} bytes; expected {entry['size']} "
                    "(upstream file changed? re-verify the manifest)"
                )
            with downloaded.open("rb") as body:
                client.put_object(
                    Bucket=ASSET_BUCKET,
                    Key=entry["key"],
                    Body=body,
                    ContentType=entry["content_type"],
                    CacheControl=CACHE_CONTROL,
                )
        uploaded += 1
        print(f"↑ {entry['key']} ({entry['size']} bytes uploaded)")
    print(f"seeded {ASSET_BUCKET}: {uploaded} new, {len(MANIFEST) - uploaded} already present")
    return 0


def main() -> int:
    return seed()


if __name__ == "__main__":
    sys.exit(main())
