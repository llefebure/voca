"""Neon Object Storage seam for the browser-TTS checkpoint files.

Speech synthesis moved into the browser (`phonon-tts`, frontend `lib/phonon-tts.ts`),
which fetches the gated 40m-multilingual checkpoint (config/tokenizer/q8 weights)
from a private, branch-scoped Neon bucket through these backend routes — the JWT
is verified upstream in `voca.main.get_current_user`. This module is the only
backend seam that touches the bucket: the boto3 client factory (the test seam —
offline stubs replace `get_bucket_client`), the strict key allowlist (the three
checkpoint files only — voice files are public on Hugging Face and are never
bucketed or proxied), and the sync→async streaming bridge.

Neon injects the branch-scoped S3 connection settings into the backend env
(`AWS_ENDPOINT_URL_S3`, `AWS_REGION`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`,
see `scripts/worktree_env.py`); they are read from the process environment here —
no `settings.py` change.
"""

import functools
import os
import re
from collections.abc import AsyncIterator
from typing import Any

import anyio.to_thread
from botocore.exceptions import ClientError

# Only the three gated checkpoint files are served from the bucket. Voice
# files (gradium/phonon-voices on Hugging Face) are public — direct cross-
# origin fetches, not proxied through here (owner decision D2, issue #34).
ALLOWED_KEY_PATTERN = r"^phonon-40m-multilingual/(config\.json|tokenizer\.json|model\.q8\.gguf)$"
ALLOWED_KEY_RE = re.compile(ALLOWED_KEY_PATTERN)

# The only object storage bucket the backend streams from (declared in neon.ts).
ASSET_BUCKET = "voca-tts-assets"

# streaming chunk size between thread hops (phonon-tts only reads it whole).
CHUNK_BYTES = 64 * 1024


@functools.lru_cache(maxsize=1)
def get_bucket_client() -> Any:
    """Build the boto3 S3 client for the branch's object storage.

    Lazily built (first asset request) and cached; offline tests replace this
    factory entirely. Neon's env-provided names are the AWS standard ones.
    """
    import boto3

    return boto3.client(
        "s3",
        endpoint_url=os.environ["AWS_ENDPOINT_URL_S3"],
        region_name=os.environ["AWS_REGION"],
        aws_access_key_id=os.environ["AWS_ACCESS_KEY_ID"],
        aws_secret_access_key=os.environ["AWS_SECRET_ACCESS_KEY"],
    )


def object_meta(key: str) -> dict[str, Any] | None:
    """`head_object` passthrough: content length + type, or None when absent.

    A real missing object surfaces as a 404 ClientError; a stub may raise
    `KeyError` instead — both mean "not in the bucket" (None). Any other
    bucket error propagates and maps to 503 at the route.
    """
    try:
        head = get_bucket_client().head_object(Bucket=ASSET_BUCKET, Key=key)
    except KeyError:
        return None
    except ClientError as exc:
        status = exc.response.get("ResponseMetadata", {}).get("HTTPStatusCode")
        if status == 404:
            return None
        raise
    return {
        "content_length": int(head["ContentLength"]),
        "content_type": head.get("ContentType") or "application/octet-stream",
    }


async def stream_object(key: str) -> AsyncIterator[bytes]:
    """Yield the bucket object's bytes in order, 64 KiB at a time.

    The boto3 call itself is sync blocking: it runs (and so does each next()
    over the body iterator) inside a worker thread so the event loop never
    blocks while the 74 MB gguf streams through.
    """
    client = get_bucket_client()
    response = await anyio.to_thread.run_sync(
        lambda: client.get_object(Bucket=ASSET_BUCKET, Key=key)
    )
    chunks = response["Body"].iter_chunks(CHUNK_BYTES)
    while True:
        chunk = await anyio.to_thread.run_sync(next, chunks, None)
        if chunk is None:
            return
        yield chunk
