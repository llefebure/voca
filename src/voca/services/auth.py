"""Verify Managed Better Auth (Neon) JWTs against the branch's JWKS.

The browser's `@neon/neon-js/supabase` client holds a session whose
`access_token` is an Ed25519-signed, 15-minute JWT issued by Neon Auth. The
backend only verifies (never mints): fetch the branch JWKS once per process
(`NEON_AUTH_JWKS_URL`, cached + auto-refreshed by PyJWKClient), check the
signature and the issuer (the origin of `NEON_AUTH_BASE_URL`), and hand the
verified payload to `voca.main.get_current_user` — `sub` is the Better Auth
user id everything in the schema keys on.

No audience check: Managed Better Auth tokens are issuer-scoped only (the
same check the reference `jose` snippet in Neon's function-auth guide makes).
"""

from __future__ import annotations

import logging
from typing import Any

import jwt
from jwt import PyJWKClient, PyJWKClientConnectionError, PyJWKClientError

from voca.settings import get_settings

logger = logging.getLogger("voca.auth")

_jwk_client: PyJWKClient | None = None

# PyJWKClient caches keys and refreshes from the JWKS URL opportunistically;
# cap how far behind a cached keyset may lag.
JWKS_CACHE_LIFETIME_SECONDS = 300


def _client() -> PyJWKClient:
    global _jwk_client
    if _jwk_client is None:
        _jwk_client = PyJWKClient(
            get_settings().neon_auth_jwks_url,
            cache_jwk_set=True,
            lifespan=JWKS_CACHE_LIFETIME_SECONDS,
        )
    return _jwk_client


def reset_verification_cache() -> None:
    """Drop the cached JWKS (testing only; the client rebuilds lazily)."""
    global _jwk_client
    _jwk_client = None


def verify_token(token: str) -> dict[str, Any]:
    """Verify one token and return its payload.

    Raises (checked by the caller):
    - `jwt.InvalidTokenError` — signature/expiry/format: definitive 401 material.
    - `TransientAuthError` — the JWKS endpoint itself was unreachable: retryable.
    """
    settings = get_settings()
    try:
        signing_key = _client().get_signing_key_from_jwt(token)
    except PyJWKClientConnectionError as exc:
        raise TransientAuthError(f"auth key service unreachable: {exc}") from exc
    except PyJWKClientError as exc:
        raise jwt.InvalidTokenError(f"could not resolve a signing key: {exc}") from exc
    try:
        return jwt.decode(
            token,
            signing_key.key,
            algorithms=["EdDSA"],
            issuer=settings.auth_issuer,
            options={"verify_aud": False},
        )
    except jwt.InvalidTokenError:
        raise


class TransientAuthError(Exception):
    """The auth key service was momentarily unreachable (retryable, 503 material)."""
