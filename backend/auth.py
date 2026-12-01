"""
AquaPilot Authentication & Role-Based Access Control (RBAC)
Uses HMAC-SHA256 signed tokens for Central Command (Authority) and Field Engineer portals.
"""

from __future__ import annotations

import base64
from datetime import datetime, timezone
import hashlib
import hmac
import json
import os
import secrets
from pathlib import Path
from typing import Any, Callable, Dict, Optional

from fastapi import Depends, HTTPException, Request, status

_SECRET_FILE = Path(__file__).resolve().parent / "data" / ".auth_secret"
_RUNTIME_SECRET_CACHE: Optional[str] = None


def _get_or_create_persistent_secret() -> str:
    """Loads or persists a local runtime HMAC secret so uvicorn reloads don't invalidate active tokens."""
    global _RUNTIME_SECRET_CACHE
    if _RUNTIME_SECRET_CACHE:
        return _RUNTIME_SECRET_CACHE
    try:
        if _SECRET_FILE.exists():
            stored = _SECRET_FILE.read_text(encoding="utf-8").strip()
            if len(stored) >= 32:
                _RUNTIME_SECRET_CACHE = stored
                return stored
        _SECRET_FILE.parent.mkdir(parents=True, exist_ok=True)
        generated = secrets.token_hex(32)
        _SECRET_FILE.write_text(generated, encoding="utf-8")
        try:
            os.chmod(_SECRET_FILE, 0o600)
        except OSError:
            pass
        _RUNTIME_SECRET_CACHE = generated
        return generated
    except OSError:
        _RUNTIME_SECRET_CACHE = secrets.token_hex(32)
        return _RUNTIME_SECRET_CACHE


def _get_auth_secret() -> bytes:
    env_secret = (os.getenv("AQUAPILOT_AUTH_SECRET") or "").strip()
    secret = env_secret or _get_or_create_persistent_secret()
    return secret.encode("utf-8")


def _b64_encode(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def _b64_decode(txt: str) -> bytes:
    pad = "=" * (-len(txt) % 4)
    return base64.urlsafe_b64decode(txt + pad)


def create_access_token(user_payload: Dict[str, Any], expires_seconds: int = 86400) -> str:
    """Creates a signed token carrying user id, name, role, and portal_type."""
    now = int(datetime.now(timezone.utc).timestamp())
    body = {
        "sub": str(user_payload.get("id", "0")),
        "id": user_payload.get("id"),
        "name": user_payload.get("name"),
        "email": user_payload.get("email"),
        "role": user_payload.get("role"),
        "portal_type": user_payload.get("portal_type") or ("authority" if user_payload.get("role") == "Authority" else "engineer"),
        "iat": now,
        "exp": now + int(expires_seconds),
    }
    encoded_body = _b64_encode(json.dumps(body, separators=(",", ":")).encode("utf-8"))
    sig = hmac.new(_get_auth_secret(), encoded_body.encode("ascii"), hashlib.sha256).digest()
    return f"{encoded_body}.{_b64_encode(sig)}"


def decode_access_token(token: str) -> Dict[str, Any]:
    """Validates signature & expiry and returns the token payload."""
    parts = (token or "").strip().split(".")
    if len(parts) != 2:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid authentication token format.",
        )
    encoded_body, encoded_sig = parts
    expected_sig = _b64_encode(
        hmac.new(_get_auth_secret(), encoded_body.encode("ascii"), hashlib.sha256).digest()
    )
    if not hmac.compare_digest(encoded_sig, expected_sig):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or tampered authentication token.",
        )
    try:
        payload = json.loads(_b64_decode(encoded_body).decode("utf-8"))
    except Exception:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Malformed authentication token payload.",
        )

    now = int(datetime.now(timezone.utc).timestamp())
    if int(payload.get("exp", 0)) < now:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication token has expired.",
        )
    return payload


def extract_bearer_token(request: Request) -> Optional[str]:
    auth_hdr = (request.headers.get("Authorization") or "").strip()
    if auth_hdr.lower().startswith("bearer "):
        return auth_hdr[7:].strip()
    return None


def get_current_user(request: Request) -> Dict[str, Any]:
    token = extract_bearer_token(request)
    if not token:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Authentication credentials required.",
        )
    return decode_access_token(token)


def require_roles(*allowed_roles: str) -> Callable[[Request], Dict[str, Any]]:
    """FastAPI dependency enforcing Bearer token auth and allowed role membership."""
    allowed = {r.strip().lower() for r in allowed_roles}

    def _dependency(user: Dict[str, Any] = Depends(get_current_user)) -> Dict[str, Any]:
        role = str(user.get("role") or "").strip().lower()
        if allowed and role not in allowed:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Role '{user.get('role')}' does not have permission for this operation.",
            )
        return user

    return _dependency
