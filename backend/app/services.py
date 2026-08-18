from __future__ import annotations

import json
import math
import re
from datetime import datetime, timedelta, timezone
from uuid import uuid4

from fastapi import HTTPException

from .db.database import DEFAULT_USER, connect, utcnow
from .market_data.cache import PriceCache
from .market_data.models import TickerStatus

TICKER_RE = re.compile(r"^[A-Z]{1,5}$")
EPSILON = 1e-6


def ticker(value: object) -> str:
    normalized = str(value).strip().upper()
    if not TICKER_RE.fullmatch(normalized):
        raise HTTPException(400, "Invalid ticker: use 1-5 letters A-Z")
    return normalized


def quantity(value: object) -> float:
    try:
        result = float(value)
    except (TypeError, ValueError):
        raise HTTPException(400, "Invalid quantity") from None
    if not math.isfinite(result) or result <= 0:
        raise HTTPException(400, "Invalid quantity")
    return result


def price_event(cache: PriceCache, symbol: str) -> dict:
    entry = cache.get(symbol)
    if entry is None:
        return {"ticker": symbol, "price": None, "prev_price": None, "reference_price": None,
                "reference_kind": None, "change_pct": None, "direction": "flat", "status": "pending", "updated_at": 0.0}
    return entry.to_sse_event()


async def portfolio(db_path: str, cache: PriceCache) -> dict:
    db = await connect(db_path)
    try:
        profile = await (await db.execute("SELECT cash_balance FROM users_profile WHERE id=?", (DEFAULT_USER,))).fetchone()
        rows = await (await db.execute("SELECT ticker,quantity,avg_cost FROM positions WHERE user_id=? ORDER BY ticker", (DEFAULT_USER,))).fetchall()
    finally:
        await db.close()
    cash = float(profile[0])
    positions = []
    market_total = 0.0
    unrealized_total = 0.0
    for row in rows:
        entry = cache.get(row["ticker"])
        priced = bool(entry and entry.status is TickerStatus.OK and entry.price and entry.price > 0)
        current = float(entry.price) if priced else None
        basis = float(row["quantity"]) * float(row["avg_cost"])
        value = float(row["quantity"]) * current if current is not None else basis
        pnl = value - basis if priced else None
        market_total += value
        if pnl is not None:
            unrealized_total += pnl
        positions.append({"ticker": row["ticker"], "quantity": row["quantity"], "avg_cost": row["avg_cost"],
                          "current_price": current, "market_value": value, "unrealized_pnl": pnl,
                          "change_pct": (current / row["avg_cost"] - 1) if priced and row["avg_cost"] else None, "priced": priced})
    return {"cash_balance": cash, "total_value": cash + market_total,
            "total_unrealized_pnl": unrealized_total, "positions": positions}


async def execute_trade(db_path: str, cache: PriceCache, raw_ticker: object, raw_quantity: object, side: object) -> dict:
    qty = quantity(raw_quantity)
    if side not in ("buy", "sell"):
        raise HTTPException(400, "Invalid side: must be buy or sell")
    symbol = ticker(raw_ticker)
    entry = cache.get(symbol)
    if not entry or entry.status is not TickerStatus.OK or entry.price is None or entry.price <= 0:
        raise HTTPException(409, f"No price available for {symbol}")
    fill = float(entry.price)
    db = await connect(db_path)
    try:
        await db.execute("BEGIN IMMEDIATE")
        profile = await (await db.execute("SELECT cash_balance FROM users_profile WHERE id=?", (DEFAULT_USER,))).fetchone()
        position = await (await db.execute("SELECT * FROM positions WHERE user_id=? AND ticker=?", (DEFAULT_USER, symbol))).fetchone()
        cash = float(profile[0])
        held = float(position["quantity"]) if position else 0.0
        effective_qty = qty
        if side == "buy":
            cost = qty * fill
            if cost > cash + EPSILON:
                raise HTTPException(422, f"Insufficient cash: need ${cost:,.2f}, have ${cash:,.2f}")
            new_qty = held + qty
            avg = ((held * float(position["avg_cost"]) if position else 0) + cost) / new_qty
            await db.execute("INSERT INTO positions(id,user_id,ticker,quantity,avg_cost,updated_at) VALUES(?,?,?,?,?,?) ON CONFLICT(user_id,ticker) DO UPDATE SET quantity=excluded.quantity,avg_cost=excluded.avg_cost,updated_at=excluded.updated_at", (str(uuid4()), DEFAULT_USER, symbol, new_qty, avg, utcnow()))
            new_cash = cash - cost
        else:
            if qty > held + EPSILON:
                raise HTTPException(422, f"Insufficient shares: trying to sell {qty:g}, hold {held:g}")
            if held - qty < EPSILON:
                effective_qty = held
                await db.execute("DELETE FROM positions WHERE user_id=? AND ticker=?", (DEFAULT_USER, symbol))
            else:
                await db.execute("UPDATE positions SET quantity=?,updated_at=? WHERE user_id=? AND ticker=?", (held - qty, utcnow(), DEFAULT_USER, symbol))
            new_cash = cash + effective_qty * fill
        now, trade_id = utcnow(), str(uuid4())
        await db.execute("UPDATE users_profile SET cash_balance=? WHERE id=?", (new_cash, DEFAULT_USER))
        await db.execute("INSERT INTO trades VALUES(?,?,?,?,?,?,?)", (trade_id, DEFAULT_USER, symbol, side, effective_qty, fill, now))
        await db.execute("INSERT INTO portfolio_snapshots VALUES(?,?,?,?)", (str(uuid4()), DEFAULT_USER, await _total_value_tx(db, cache, new_cash), now))
        await db.commit()
    except Exception:
        await db.rollback()
        raise
    finally:
        await db.close()
    return {"id": trade_id, "ticker": symbol, "side": side, "quantity": effective_qty,
            "price": fill, "fill_price": fill, "total": effective_qty * fill, "executed_at": now}


async def _total_value_tx(db, cache: PriceCache, cash: float) -> float:
    rows = await (await db.execute("SELECT ticker,quantity,avg_cost FROM positions WHERE user_id=?", (DEFAULT_USER,))).fetchall()
    value = cash
    for row in rows:
        entry = cache.get(row["ticker"])
        price = entry.price if entry and entry.status is TickerStatus.OK and entry.price else row["avg_cost"]
        value += row["quantity"] * price
    return value


async def record_snapshot(db_path: str, cache: PriceCache) -> None:
    value = await portfolio(db_path, cache)
    cutoff = (datetime.now(timezone.utc) - timedelta(days=30)).isoformat()
    db = await connect(db_path)
    try:
        await db.execute("INSERT INTO portfolio_snapshots VALUES(?,?,?,?)", (str(uuid4()), DEFAULT_USER, value["total_value"], utcnow()))
        await db.execute("DELETE FROM portfolio_snapshots WHERE user_id=? AND recorded_at<?", (DEFAULT_USER, cutoff))
        await db.commit()
    finally:
        await db.close()


async def snapshot_loop(db_path: str, cache: PriceCache) -> None:
    import asyncio
    while True:
        await record_snapshot(db_path, cache)
        await asyncio.sleep(30)


async def watchlist_add(db_path: str, raw: object) -> str:
    symbol = ticker(raw)
    db = await connect(db_path)
    try:
        await db.execute("INSERT OR IGNORE INTO watchlist VALUES(?,?,?,?)", (str(uuid4()), DEFAULT_USER, symbol, utcnow()))
        await db.commit()
    finally:
        await db.close()
    return symbol


async def watchlist_remove(db_path: str, raw: object) -> str:
    symbol = ticker(raw)
    db = await connect(db_path)
    try:
        await db.execute("DELETE FROM watchlist WHERE user_id=? AND ticker=?", (DEFAULT_USER, symbol))
        await db.commit()
    finally:
        await db.close()
    return symbol
