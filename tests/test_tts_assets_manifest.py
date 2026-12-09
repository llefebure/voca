"""The TTS seeder's upload manifest stays pinned to the three gated files.

Byte sizes come from the verified Hugging Face listing (issue #34); the
manifest's keys must keep satisfying the backend's allowlist regex, and the
bucket name must keep matching the `neon.ts` declaration — three drift guards
in one file. Voices are deliberately absent (public on Hugging Face).
"""

import re
from pathlib import Path

from scripts.tts_assets import CACHE_CONTROL, MANIFEST, REPO_ID
from voca.services.tts_assets import ALLOWED_KEY_RE, ASSET_BUCKET

NEON_TS = Path(__file__).resolve().parents[1] / "neon.ts"


def test_manifest_is_exactly_the_three_checkpoint_files():
    assert [entry["key"] for entry in MANIFEST] == [
        "phonon-40m-multilingual/config.json",
        "phonon-40m-multilingual/tokenizer.json",
        "phonon-40m-multilingual/model.q8.gguf",
    ]


def test_manifest_sizes_match_the_verified_bytes():
    sizes = {entry["key"]: entry["size"] for entry in MANIFEST}
    assert sizes == {
        "phonon-40m-multilingual/config.json": 4674,
        "phonon-40m-multilingual/tokenizer.json": 277749,
        "phonon-40m-multilingual/model.q8.gguf": 74553568,
    }


def test_manifest_media_types():
    types = {entry["key"]: entry["content_type"] for entry in MANIFEST}
    assert types == {
        "phonon-40m-multilingual/config.json": "application/json",
        "phonon-40m-multilingual/tokenizer.json": "application/json",
        "phonon-40m-multilingual/model.q8.gguf": "application/octet-stream",
    }


def test_manifest_kinds_are_upload_metadata():
    for entry in MANIFEST:
        assert set(entry) == {"key", "size", "content_type"}


def test_manifest_keys_satisfy_the_backend_allowlist():
    for entry in MANIFEST:
        assert ALLOWED_KEY_RE.fullmatch(entry["key"])


def test_no_voice_entries_in_the_manifest():
    assert not any("voices" in entry["key"] for entry in MANIFEST)


def test_seeder_repo_and_bucket_match_the_backend_seam():
    assert REPO_ID == "gradium/phonon-40m-multilingual"
    assert Path("scripts").joinpath("tts_assets.py").exists()
    # The seeder uploads into the one bucket the backend streams from.
    import scripts.tts_assets as seeder

    assert seeder.ASSET_BUCKET == ASSET_BUCKET


def test_cache_control_matches_the_backend_route_header():
    assert CACHE_CONTROL == "public, max-age=31536000, immutable"


def test_bucket_is_declared_in_neon_ts():
    source = NEON_TS.read_text()
    assert re.search(r"buckets\s*:\s*\{", source), "neon.ts must declare the buckets map"
    assert ASSET_BUCKET in source, "the backend's bucket name must be declared in neon.ts"
