from __future__ import annotations

import json
from datetime import datetime, timezone
from typing import Any, Optional

from app.core.settings import get_settings

try:
    import redis as redis_client
except ImportError:  # pragma: no cover - optional runtime dependency
    redis_client = None


CACHE_TTL_SECONDS = 60
_client = None


def _redis():
    global _client
    if redis_client is None:
        return None
    if _client is not None:
        return _client
    try:
        _client = redis_client.Redis.from_url(get_settings().redis_url, decode_responses=True, socket_connect_timeout=1, socket_timeout=1, retry_on_timeout=False)
        return _client
    except Exception:
        return None


def cache_get(key: str) -> Optional[Any]:
    redis = _redis()
    if redis is None:
        return None
    try:
        raw = redis.get(key)
        return json.loads(raw) if raw else None
    except Exception:
        return None


def cache_get_stale(key: str) -> Optional[Any]:
    return cache_get(f"{key}:stale")


def cache_set(key: str, value: Any, ttl_seconds: int = CACHE_TTL_SECONDS) -> None:
    redis = _redis()
    if redis is None:
        return
    try:
        payload = json.dumps(value, default=str)
        redis.setex(key, ttl_seconds, payload)
        redis.set(f"{key}:stale", payload)
        redis.set(f"{key}:stored_at", datetime.now(timezone.utc).isoformat())
    except Exception:
        return


def cache_del(key: str) -> None:
    redis = _redis()
    if redis is None:
        return
    try:
        redis.delete(key, f"{key}:stale", f"{key}:stored_at")
    except Exception:
        return


def cache_delete_prefix(prefix: str) -> int:
    """Drop an old saved copy, including its stale twin."""
    redis = _redis()
    if redis is None or not prefix:
        return 0
    deleted = 0
    try:
        for key in redis.scan_iter(f"{prefix}*", count=200):
            redis.delete(key)
            deleted += 1
    except Exception:
        return deleted
    return deleted


LAST_SYNC_KEY = "fleet:server-last-sync"


def cache_stored_at(key: str) -> Optional[str]:
    redis = _redis()
    if redis is None:
        return None
    try:
        return redis.get(f"{key}:stored_at")
    except Exception:
        return None


def cache_mark_synced(source: str, stored: list[str], failed: list[str]) -> dict[str, Any]:
    payload = {
        "synced_at": datetime.now(timezone.utc).isoformat(),
        "source": source,
        "stored": stored,
        "failed": failed,
        "live": True,
    }
    redis = _redis()
    if redis is not None:
        try:
            redis.set(LAST_SYNC_KEY, json.dumps(payload))
        except Exception:
            return payload
    return payload


def cache_sync_status() -> dict[str, Any]:
    redis = _redis()
    if redis is None:
        return {"synced_at": None, "source": None, "live": False, "stored": [], "failed": []}
    try:
        raw = redis.get(LAST_SYNC_KEY)
        if not raw:
            return {"synced_at": None, "source": None, "live": False, "stored": [], "failed": []}
        data = json.loads(raw)
        if isinstance(data, dict):
            data["live"] = bool(data.get("synced_at"))
            return data
    except Exception:
        return {"synced_at": None, "source": None, "live": False, "stored": [], "failed": []}
    return {"synced_at": None, "source": None, "live": False, "stored": [], "failed": []}
