"""Endpoint tests for the /tts/assets routes — fully offline.

The bucket client seam (`voca.services.tts_assets.get_bucket_client`) is
replaced with a fake (no Neon Object Storage, no boto3 network calls) and JWT
verification rides the shared `fake_auth` fixture (conftest). Contract under
test: `verify` is a authenticated health probe, the key route streams only the
allowlisted checkpoint files with pass-through metadata, and everything else —
voices included — is refused.
"""

import pytest
from botocore.exceptions import ClientError
from httpx import ASGITransport, AsyncClient

from voca import main as voca_main
from voca.services import tts_assets

AUTH = {"Authorization": "Bearer valid-token"}

GGUF_KEY = "phonon-40m-multilingual/model.q8.gguf"
GGUF_SIZE = 74_553_568


class FakeBody:
    """Fake botocore StreamingBody: chunk iteration over canned bytes."""

    def __init__(self, chunks: list[bytes]) -> None:
        self.chunks = chunks

    def iter_chunks(self, _chunk_size: int):
        return iter(self.chunks)


class FakeS3Client:
    """Fake boto3 S3 client: canned head/get, recorded calls."""

    def __init__(self, chunks: list[bytes]) -> None:
        self.chunks = chunks
        self.calls: list[tuple[str, str]] = []

    def head_object(self, Bucket: str, Key: str) -> dict:
        self.calls.append(("head", Key))
        return {"ContentLength": GGUF_SIZE, "ContentType": "application/octet-stream"}

    def get_object(self, Bucket: str, Key: str) -> dict:
        self.calls.append(("get", Key))
        return {"Body": FakeBody(self.chunks)}


@pytest.fixture
def fake_s3(monkeypatch):
    """Replace the bucket-client factory; the routes must never build a real one."""
    client = FakeS3Client([b"first", b"second", b"third"])
    calls: list[str] = []
    monkeypatch.setattr(
        tts_assets, "get_bucket_client", lambda: (calls.append("built"), client)[1]
    )
    return client, calls


@pytest.fixture
async def client(fake_s3):
    transport = ASGITransport(app=voca_main.app)
    async with AsyncClient(transport=transport, base_url="http://test") as async_client:
        yield async_client


async def test_verify_requires_auth():
    transport = ASGITransport(app=voca_main.app)
    async with AsyncClient(transport=transport, base_url="http://test") as bare:
        (response,) = (await bare.get("/tts/assets/verify"),)
        (asset,) = (await bare.get(f"/tts/assets/{GGUF_KEY}"),)
    assert response.status_code == 401
    assert asset.status_code == 401


async def test_verify_ok(client):
    response = await client.get("/tts/assets/verify", headers=AUTH)
    assert response.status_code == 200
    assert response.json() == {"ok": True}


async def test_bad_key_is_403_without_touching_botocore(client, fake_s3):
    _, calls = fake_s3
    response = await client.get("/tts/assets/model.q8.gguf", headers=AUTH)
    assert response.status_code == 403
    assert calls == [], "a rejected key must never reach the bucket client"


async def test_voice_key_is_403(client, fake_s3):
    _, calls = fake_s3
    response = await client.get(
        "/tts/assets/phonon-voices/voices/4701YgRXjkBcg6sL.safetensors", headers=AUTH
    )
    assert response.status_code == 403
    assert calls == []


@pytest.mark.parametrize(
    "key",
    [
        "phonon-40m-multilingual/config.json",
        "phonon-40m-multilingual/tokenizer.json",
        GGUF_KEY,
    ],
)
async def test_allowed_key_streams_bucket_object(client, fake_s3, key):
    bucket, _ = fake_s3
    response = await client.get(f"/tts/assets/{key}", headers=AUTH)
    assert response.status_code == 200
    assert response.content == b"first" + b"second" + b"third"
    assert bucket.calls == [("head", key), ("get", key)]
    assert response.headers["content-type"] == "application/octet-stream"
    assert response.headers["content-length"] == str(GGUF_SIZE)
    assert response.headers["cache-control"] == "public, max-age=31536000, immutable"


async def test_missing_object_is_404(client, fake_s3, monkeypatch):
    bucket, _ = fake_s3

    def head_missing(Bucket: str, Key: str) -> dict:
        raise KeyError("Not Found")

    monkeypatch.setattr(bucket, "head_object", head_missing)
    response = await client.get(f"/tts/assets/{GGUF_KEY}", headers=AUTH)
    assert response.status_code == 404


async def test_bucket_error_is_503(client, fake_s3, monkeypatch):
    bucket, _ = fake_s3

    def head_error(Bucket: str, Key: str) -> dict:
        raise ClientError({"Error": {"Code": "403", "Message": "AccessDenied"}}, "HeadObject")

    monkeypatch.setattr(bucket, "head_object", head_error)
    response = await client.get(f"/tts/assets/{GGUF_KEY}", headers=AUTH)
    assert response.status_code == 503
