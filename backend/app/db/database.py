from __future__ import annotations

from datetime import datetime, timezone
from pathlib import Path
from uuid import uuid4

import aiosqlite

DEFAULT_USER = "default"
DEFAULT_TICKERS = ("AAPL", "GOOGL", "MSFT", "AMZN", "TSLA", "NVDA", "META", "JPM", "V", "NFLX")


def utcnow() -> str:
    return datetime.now(timezone.utc).isoformat()


async def connect(path: str) -> aiosqlite.Connection:
    db = await aiosqlite.connect(path)
    db.row_factory = aiosqlite.Row
    await db.execute("PRAGMA foreign_keys=ON")
    await db.execute("PRAGMA busy_timeout=5000")
    return db


async def initialize(path: str) -> None:
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    schema = Path(__file__).with_name("schema.sql").read_text()
    db = await connect(path)
    try:
        await db.executescript(schema)
        now = utcnow()
        await db.execute("INSERT OR IGNORE INTO users_profile(id,cash_balance,created_at) VALUES(?,?,?)", (DEFAULT_USER, 10000.0, now))
        await db.executemany(
            "INSERT OR IGNORE INTO watchlist(id,user_id,ticker,added_at) VALUES(?,?,?,?)",
            [(str(uuid4()), DEFAULT_USER, ticker, now) for ticker in DEFAULT_TICKERS],
        )
        await db.commit()
    finally:
        await db.close()
