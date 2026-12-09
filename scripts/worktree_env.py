"""Generate per-worktree env files for the hosted Neon project.

Hosted-Neon era (this replaced the local Supabase `experimental.stack` mode):
there is one Neon project (linked via the per-checkout `.neon` file), and every
git worktree/branch gets its own Neon database **branch** — a copy-on-write
clone of production carrying its own Auth + Data API services and its own
connection strings. This script materializes the env files for the current
checkout from the linked branch:

- pins the checkout's Neon branch (`neon checkout <name> --create`; idempotent —
  an existing branch is pinned, not recreated; a new one gets the neon.ts
  policy: Auth, Data API, TTL) — the git branch name, sanitized,
  for linked worktrees; `dev` for the primary checkout,
- pulls the branch's env (`neon env pull` into `.env.local`, Neon-managed vars
  only),
- maps it into the files the app reads:

  ``src/voca/.env``      -> DATABASE_URL (pooled, app traffic) +
  DATABASE_URL_UNPOOLED (migrations/admin) + NEON_AUTH_BASE_URL/NEON_AUTH_JWKS_URL
  (JWT verification) + NEON_DATA_API_URL + NEON_BRANCH + frontend CORS ports
  + the branch-scoped AWS_* object-storage connection (when the bucket is
  deployed) + the preserved OLLAMA_API_KEY local secret
  ``frontend/.env.local`` -> NEXT_PUBLIC_NEON_URL (https://<host>/<db>, the
  `@neon/neon-js/supabase` base URL) + NEXT_PUBLIC_BACKEND_URL
  ``.worktree.env``      -> FRONTEND_PORT / BACKEND_PORT / NEON_BRANCH

Preserved across runs: the exact ``OLLAMA_API_KEY`` local secret (never
fetched from Neon or printed) plus any ``LLM_*`` / ``LOGFIRE_*`` lines already
present in ``src/voca/.env``. Defaults when those lines are absent
come from ``voca.settings``'s ``ENV_DEFAULTS``. Connection strings and keys
never leave the env files (this script logs URLs and port numbers only). A
newly created worktree has no key to preserve, so the developer must supply
``OLLAMA_API_KEY`` there once; subsequent syncs keep it.

Usage (all paths relative to the repo root whose env files are written):

    uv run python scripts/worktree_env.py sync [--frontend-port N] [--backend-port N] [--name NAME]

Exit 0 on success, 1 with a readable message otherwise. Requires the `neon`
CLI installed and authenticated (`neon login`), and the linked project.
"""

from __future__ import annotations

import argparse
import re
import socket
import subprocess
import sys
import zlib
from pathlib import Path
from urllib.parse import urlparse

from voca.settings import ENV_DEFAULTS

DEFAULT_FRONTEND_PORT = 3000
DEFAULT_BACKEND_PORT = 8000

# Worktree dev-server port band. Below 10000 (tools), below 11000 (common
# dev defaults).
PORT_BAND_START = 11000
PORT_BAND_SIZE = 2000

ENV_PATH = Path("src/voca/.env")
FRONTEND_ENV_PATH = Path("frontend/.env.local")
PORTS_ENV_PATH = Path(".worktree.env")
NEON_LOCAL_ENV = Path(".env.local")  # neon env pull's target; Neon-managed values
NEON_POINTER = Path(".neon")

DEV_BRANCH = "dev"

# Backend env keys pulled verbatim from the branch env (Neon-managed).
BACKEND_PASSTHROUGH = (
    "DATABASE_URL",
    "DATABASE_URL_UNPOOLED",
    "NEON_AUTH_BASE_URL",
    "NEON_AUTH_JWKS_URL",
    "NEON_DATA_API_URL",
    # Branch-scoped S3/object-storage connection (present once the bucket is
    # deployed on the branch — `neon deploy` with the neon.ts buckets map).
    "AWS_ENDPOINT_URL_S3",
    "AWS_REGION",
    "AWS_ACCESS_KEY_ID",
    "AWS_SECRET_ACCESS_KEY",
)

# The subset env sync hard-fails on (a branch whose env predates its bucket
# deploy still syncs — only the seeder needs the AWS_* keys).
REQUIRED_BACKEND_KEYS = (
    "DATABASE_URL",
    "DATABASE_URL_UNPOOLED",
    "NEON_AUTH_BASE_URL",
    "NEON_AUTH_JWKS_URL",
    "NEON_DATA_API_URL",
)

# Keys kept from an existing src/voca/.env across syncs. OLLAMA_API_KEY is an
# exact local/deployment secret, never a generated public default.
PRESERVE_KEYS = ("OLLAMA_API_KEY",)
PRESERVE_PREFIXES = ("LLM_", "LOGFIRE_")

LLM_ENV_DEFAULTS: dict[str, str] = {k: v for k, v in ENV_DEFAULTS.items() if k.startswith("LLM_")}
LOGFIRE_ENV_DEFAULTS: dict[str, str] = {
    k: v for k, v in ENV_DEFAULTS.items() if k.startswith("LOGFIRE_")
}


def _say(msg: str) -> None:
    print(msg, file=sys.stderr)


def _unquote(value: str) -> str:
    """Strip one layer of surrounding quotes (`neon env pull` wraps values)."""
    if len(value) >= 2 and value[0] == value[-1] and value[0] in ("'", '"'):
        return value[1:-1]
    return value


def read_kv(path: Path) -> dict[str, str]:
    """Parse a dotenv-style file into a dict (comments/blank lines/quotes handled)."""
    if not path.exists():
        return {}
    result: dict[str, str] = {}
    for line in path.read_text().splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        result[key.strip()] = _unquote(value.strip())
    return result


def write_kv(path: Path, pairs: list[tuple[str, str]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("".join(f"{k}={v}\n" for k, v in pairs))


def hash_ports(name: str) -> tuple[int, int]:
    """Deterministic per-name frontend/backend ports in the worktree band."""
    n = zlib.crc32(name.encode())
    return PORT_BAND_START + n % PORT_BAND_SIZE, PORT_BAND_START + n % PORT_BAND_SIZE + 1


def port_free(port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            sock.bind(("127.0.0.1", port))
            return True
        except OSError:
            return False


def is_git_worktree() -> bool:
    """True when run inside a linked git worktree (not the primary checkout)."""
    try:
        git_dir = subprocess.run(
            ["git", "rev-parse", "--git-dir"], capture_output=True, text=True, timeout=30
        ).stdout.strip()
        common_dir = subprocess.run(
            ["git", "rev-parse", "--git-common-dir"], capture_output=True, text=True, timeout=30
        ).stdout.strip()
    except FileNotFoundError, subprocess.SubprocessError:
        return False
    if not git_dir or not common_dir:
        return False
    return Path.cwd().joinpath(git_dir).resolve() != Path.cwd().joinpath(common_dir).resolve()


def git_branch() -> str | None:
    try:
        return (
            subprocess.run(
                ["git", "branch", "--show-current"],
                capture_output=True,
                text=True,
                timeout=30,
            ).stdout.strip()
            or None
        )
    except FileNotFoundError, subprocess.SubprocessError:
        return None


def neon_branch_name() -> str:
    """`dev` on the primary checkout; the sanitized git branch in worktrees.

    The main checkout is the shared dev environment (the `dev` database
    branch, rebuilt via `uv run task dev-branch:reset`); every linked worktree
    gets its own branch so parallel agents never share data.
    """
    if not is_git_worktree():
        return DEV_BRANCH
    branch = git_branch()
    if not branch:
        _say("could not read the current git branch; falling back to the shared dev branch")
        return DEV_BRANCH
    sanitized = re.sub(r"[^a-zA-Z0-9]+", "-", branch).strip("-") or "worktree"
    return f"worktree-{sanitized}"[:63]


def pick_ports(name: str, existing: dict[str, str]) -> tuple[int, int]:
    """Stable ports: explicit file > hashed band port, skipping busy ports.

    The primary checkout keeps the classic dev ports (3000/8000); only worktrees
    hash into the 11000+ band so parallel worktrees never collide there.
    """
    if existing.get("FRONTEND_PORT", "").isdigit() and existing.get("BACKEND_PORT", "").isdigit():
        return int(existing["FRONTEND_PORT"]), int(existing["BACKEND_PORT"])
    if not is_git_worktree():
        return DEFAULT_FRONTEND_PORT, DEFAULT_BACKEND_PORT
    frontend, backend = hash_ports(name)
    for offset in range(0, PORT_BAND_SIZE - 2, 2):
        if port_free(frontend + offset) and port_free(backend + offset):
            return frontend + offset, backend + offset
    raise SystemExit(
        f"No free port pair found in [{PORT_BAND_START}, {PORT_BAND_START + PORT_BAND_SIZE})"
    )


def ensure_neon_branch(branch: str) -> None:
    """Pin (create if missing) the checkout's Neon branch via the CLI."""
    _say(f"==> neon checkout {branch} (pin; --create provisions a missing branch)...")
    proc = subprocess.run(
        ["neon", "checkout", branch, "--create", "--no-env-pull"],
        capture_output=True,
        text=True,
        timeout=900,
    )
    if proc.returncode != 0:
        _say((proc.stdout + proc.stderr).strip())
        raise SystemExit(
            f"neon checkout {branch} failed ({proc.returncode}); is the neon CLI "
            "installed and signed in (`neon login`) and the project linked (.neon)?"
        )


def pull_neon_env() -> dict[str, str]:
    """Fetch the pinned branch's env into .env.local and return the parsed map."""
    _say("==> neon env pull (branch DATABASE_URL + Auth/Data API URLs)...")
    proc = subprocess.run(
        ["neon", "env", "pull", "--file", str(NEON_LOCAL_ENV)],
        capture_output=True,
        text=True,
        timeout=300,
    )
    env = read_kv(NEON_LOCAL_ENV)
    if proc.returncode != 0 or not env.get("DATABASE_URL"):
        _say((proc.stdout + proc.stderr).strip())
        raise SystemExit("neon env pull failed or wrote no DATABASE_URL; aborting env sync")
    return env


def neon_public_base_url(database_url: str) -> str:
    """The `@neon/neon-js/supabase` base URL: https://<host>/<dbname>.

    Per /docs/auth/migrate/from-supabase: the host and database name of the
    connection string, served over https; the SDK derives the Neon Auth and
    Data API hosts by inserting `neonauth`/`apirest` labels into it. The
    pooled host must NOT be used (its labels already carry `-pooler`, which
    would derive 404 hosts) — only the direct endpoint's hostname is valid
    here. The password/query parts never land in the frontend env.
    """
    parsed = urlparse(database_url)
    host = (parsed.hostname or "").replace("-pooler", "")
    return f"https://{host}/{parsed.path.lstrip('/')}"


def write_env_files(
    frontend_port: int, backend_port: int, branch: str, neon_env: dict[str, str]
) -> None:
    missing = [key for key in REQUIRED_BACKEND_KEYS if not neon_env.get(key)]
    if missing:
        raise SystemExit(
            f"branch env is missing {missing} — run `neon deploy` (neon.ts declares "
            "auth + dataApi) before env sync"
        )
    front_urls = f"http://localhost:{frontend_port},http://127.0.0.1:{frontend_port}"

    preserved = {
        k: v
        for k, v in read_kv(ENV_PATH).items()
        if k in PRESERVE_KEYS or any(k.startswith(p) for p in PRESERVE_PREFIXES)
    }
    backend_env: list[tuple[str, str]] = [
        ("DATABASE_URL", neon_env["DATABASE_URL"]),
        ("DATABASE_URL_UNPOOLED", neon_env["DATABASE_URL_UNPOOLED"]),
        ("NEON_AUTH_BASE_URL", neon_env["NEON_AUTH_BASE_URL"]),
        ("NEON_AUTH_JWKS_URL", neon_env["NEON_AUTH_JWKS_URL"]),
        ("NEON_DATA_API_URL", neon_env["NEON_DATA_API_URL"]),
        # Branch-scoped object storage (present once the bucket is deployed on
        # the branch); written when provided, so pre-deploy syncs keep working.
        *(
            (key, neon_env[key])
            for key in (
                "AWS_ENDPOINT_URL_S3",
                "AWS_REGION",
                "AWS_ACCESS_KEY_ID",
                "AWS_SECRET_ACCESS_KEY",
            )
            if neon_env.get(key)
        ),
        # The `@neon/neon-js/supabase` base URL the node seeder
        # (ensure-dev-user/test:e2e) reads from this dotenv.
        ("NEON_URL", neon_public_base_url(neon_env["DATABASE_URL"])),
        ("NEON_BRANCH", branch),
        ("FRONTEND_PORT", str(frontend_port)),
        ("BACKEND_PORT", str(backend_port)),
        ("VOCA_FRONTEND_URLS", front_urls),
        *((k, v) for k, v in [("NEON_BRANCH_ID", neon_env.get("NEON_BRANCH_ID", ""))] if v),
        *((k, preserved.get(k, default)) for k, default in LLM_ENV_DEFAULTS.items()),
        *((k, preserved.get(k, default)) for k, default in LOGFIRE_ENV_DEFAULTS.items()),
        *((k, preserved[k]) for k in PRESERVE_KEYS if k in preserved),
        *(
            (k, v)
            for k, v in preserved.items()
            if k not in LLM_ENV_DEFAULTS
            and k not in LOGFIRE_ENV_DEFAULTS
            and k not in PRESERVE_KEYS
        ),
    ]
    write_kv(ENV_PATH, backend_env)

    write_kv(
        FRONTEND_ENV_PATH,
        [
            ("NEXT_PUBLIC_NEON_URL", neon_public_base_url(neon_env["DATABASE_URL"])),
            ("NEXT_PUBLIC_BACKEND_URL", f"http://localhost:{backend_port}"),
        ],
    )

    write_kv(
        PORTS_ENV_PATH,
        [
            ("FRONTEND_PORT", str(frontend_port)),
            ("BACKEND_PORT", str(backend_port)),
            ("NEON_BRANCH", branch),
        ],
    )


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=["sync"], help="sync env files from the Neon branch")
    parser.add_argument("--frontend-port", type=int, default=None, help="override frontend port")
    parser.add_argument("--backend-port", type=int, default=None, help="override backend port")
    parser.add_argument(
        "--name", default=None, help="identity for hashed port selection (default: cwd name)"
    )
    args = parser.parse_args(argv)

    branch = neon_branch_name()
    ensure_neon_branch(branch)
    neon_env = pull_neon_env()

    name = args.name or Path.cwd().name
    frontend_port, backend_port = pick_ports(name, read_kv(PORTS_ENV_PATH))
    if args.frontend_port is not None and args.backend_port is not None:
        frontend_port, backend_port = args.frontend_port, args.backend_port
    if args.frontend_port is not None and args.backend_port is None:
        backend_port = frontend_port + 1

    write_env_files(frontend_port, backend_port, branch, neon_env)
    _say(f"==> wrote {ENV_PATH}, {FRONTEND_ENV_PATH}, {PORTS_ENV_PATH}")
    _say(
        f"==> neon branch {branch!r}: frontend :{frontend_port}, backend :{backend_port}, "
        f"auth {neon_env.get('NEON_AUTH_BASE_URL', '?')}"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
