import socket
import time
from collections.abc import AsyncGenerator
from urllib.parse import urlparse

from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from app.core.settings import get_settings

settings = get_settings()
engine = create_async_engine(
    settings.database_url,
    echo=False,
    pool_pre_ping=True,
    poolclass=NullPool,
    connect_args={
        "timeout": settings.db_connect_timeout_seconds,
        "command_timeout": settings.db_query_timeout_seconds,
        "statement_cache_size": 0,
        "prepared_statement_cache_size": 0,
    },
)
AsyncSessionLocal = async_sessionmaker(engine, expire_on_commit=False, class_=AsyncSession)
_port_checked_at = 0.0
_port_open = True


def mark_database_unreachable() -> None:
    """A connect that accepted the port but did not answer must not be tried again for 15 seconds."""
    global _port_checked_at, _port_open
    _port_open = False
    _port_checked_at = time.monotonic()


def database_port_open() -> bool:
    """One short check, then reuse it. A dead host must not block every request."""
    global _port_checked_at, _port_open
    now = time.monotonic()
    if now - _port_checked_at < 15:
        return _port_open
    parsed = urlparse(settings.database_url.replace("postgresql+asyncpg://", "postgresql://", 1))
    open_now = True
    if parsed.hostname:
        try:
            with socket.create_connection((parsed.hostname, parsed.port or 5432), 1):
                open_now = True
        except OSError:
            open_now = False
    _port_open = open_now
    _port_checked_at = now
    return _port_open


async def get_session() -> AsyncGenerator[AsyncSession, None]:
    async with AsyncSessionLocal() as session:
        yield session