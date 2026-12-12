from psycopg.rows import dict_row
from psycopg_pool import AsyncConnectionPool

from app.config import get_settings

_pool: AsyncConnectionPool | None = None


def _dsn(url: str) -> str:
    return url.replace("postgres://", "postgresql://", 1)


async def open_pool(url: str | None = None) -> AsyncConnectionPool:
    global _pool
    if _pool is None:
        # check=: validate each connection on checkout so a database restart never hands out dead connections
        # (found in incident drill #12: without it requests failed until broken connections were discarded one by one).
        _pool = AsyncConnectionPool(_dsn(url or get_settings().database_url), min_size=1, max_size=10, open=False,
                                    check=AsyncConnectionPool.check_connection, reconnect_timeout=60,
                                    kwargs={"row_factory": dict_row, "options": "-c statement_timeout=10000"})
        await _pool.open(wait=True, timeout=10)
    return _pool


async def close_pool() -> None:
    global _pool
    if _pool is not None:
        await _pool.close()
        _pool = None


def pool() -> AsyncConnectionPool:
    if _pool is None:
        raise RuntimeError("database pool not initialised")
    return _pool
