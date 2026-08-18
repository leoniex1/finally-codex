from __future__ import annotations

import asyncio
import json
from contextlib import asynccontextmanager, suppress
from datetime import datetime, timedelta, timezone
from pathlib import Path

from dotenv import load_dotenv
from fastapi import FastAPI, HTTPException, Query, Request, Response
from fastapi.responses import StreamingResponse
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles

from .chat import chat
from .config import Settings
from .db.database import DEFAULT_USER, connect, initialize
from .market_data.cache import PriceCache
from .market_data.driver import run_market_data_loop
from .market_data.factory import build_market_data_provider
from .market_data.supervisor import run_supervised
from .market_data.tracked_set import TrackedSetProvider
from .schemas import ChatRequest, TradeRequest, WatchlistRequest
from .services import execute_trade, portfolio, price_event, snapshot_loop, ticker, watchlist_add, watchlist_remove

load_dotenv(Path(__file__).resolve().parents[2] / ".env")


@asynccontextmanager
async def lifespan(app: FastAPI):
    settings = Settings.from_env()
    await initialize(settings.db_path)
    cache = PriceCache()
    tracked = TrackedSetProvider(settings.db_path)
    provider = build_market_data_provider(settings)
    app.state.settings, app.state.cache = settings, cache
    tasks = [
        asyncio.create_task(run_supervised("market-data", lambda: run_market_data_loop(provider, cache, tracked))),
        asyncio.create_task(run_supervised("portfolio-snapshots", lambda: snapshot_loop(settings.db_path, cache))),
    ]
    try:
        yield
    finally:
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        close = getattr(provider, "aclose", None)
        if close:
            await close()


app = FastAPI(title="FinAlly API", lifespan=lifespan)

@app.exception_handler(RequestValidationError)
async def validation_error(_request: Request, exc: RequestValidationError):
    return JSONResponse(status_code=400, content={"detail": "Invalid request", "errors": exc.errors()})


@app.get("/api/health")
async def health(request: Request):
    return {"status": "ok", "market_data": "massive" if request.app.state.settings.use_massive else "simulator"}


@app.get("/api/watchlist")
async def get_watchlist(request: Request):
    db = await connect(request.app.state.settings.db_path)
    try:
        rows = await (await db.execute("SELECT ticker FROM watchlist WHERE user_id=? ORDER BY added_at", (DEFAULT_USER,))).fetchall()
    finally:
        await db.close()
    return {"items": [price_event(request.app.state.cache, row["ticker"]) for row in rows]}


@app.post("/api/watchlist")
async def add_watchlist(body: WatchlistRequest, request: Request):
    symbol = await watchlist_add(request.app.state.settings.db_path, body.ticker)
    request.app.state.cache.ensure_tracked(symbol)
    return price_event(request.app.state.cache, symbol)


@app.delete("/api/watchlist/{symbol}", status_code=204)
async def delete_watchlist(symbol: str, request: Request):
    await watchlist_remove(request.app.state.settings.db_path, symbol)
    return Response(status_code=204)


@app.get("/api/portfolio")
async def get_portfolio(request: Request):
    return await portfolio(request.app.state.settings.db_path, request.app.state.cache)


@app.post("/api/portfolio/trade")
async def trade(body: TradeRequest, request: Request):
    result = await execute_trade(request.app.state.settings.db_path, request.app.state.cache, body.ticker, body.quantity, body.side)
    return {"trade": result, "portfolio": await portfolio(request.app.state.settings.db_path, request.app.state.cache)}


@app.get("/api/portfolio/history")
async def portfolio_history(request: Request, since: str | None = None, limit: int = Query(500, ge=1, le=2000)):
    if since is None:
        since = (datetime.now(timezone.utc) - timedelta(hours=24)).isoformat()
    else:
        try: datetime.fromisoformat(since.replace("Z", "+00:00"))
        except ValueError: raise HTTPException(400, "Invalid since timestamp") from None
    db = await connect(request.app.state.settings.db_path)
    try:
        rows = await (await db.execute("SELECT total_value,recorded_at FROM portfolio_snapshots WHERE user_id=? AND recorded_at>=? ORDER BY recorded_at", (DEFAULT_USER, since))).fetchall()
    finally: await db.close()
    if len(rows) > limit:
        indexes = sorted({round(i * (len(rows)-1) / (limit-1)) for i in range(limit)}) if limit > 1 else [len(rows)-1]
        rows = [rows[i] for i in indexes]
    return {"points": [{"t": row["recorded_at"], "total_value": row["total_value"]} for row in rows]}


@app.get("/api/prices/{symbol}/history")
async def price_history(symbol: str, request: Request, since: float | None = None, limit: int = Query(2000, ge=1, le=2000)):
    symbol = ticker(symbol)
    entry = request.app.state.cache.get(symbol)
    if entry is None: raise HTTPException(404, f"Ticker {symbol} is not tracked")
    points = [p for p in entry.history if since is None or p.t >= since][-limit:]
    return {"ticker": symbol, "reference_price": entry.reference_price,
            "reference_kind": entry.reference_kind.value if entry.reference_kind else None,
            "points": [{"t": p.t, "price": p.price} for p in points]}


async def price_events(cache: PriceCache):
    sent, heartbeat = {}, asyncio.get_running_loop().time()
    for entry in cache.snapshot():
        sent[entry.ticker] = entry.updated_at
        yield "data: " + json.dumps(entry.to_sse_event()) + "\n\n"
    while True:
        await asyncio.sleep(.5)
        for entry in cache.snapshot():
            if entry.updated_at > sent.get(entry.ticker, -1):
                sent[entry.ticker] = entry.updated_at
                yield "data: " + json.dumps(entry.to_sse_event()) + "\n\n"
        now = asyncio.get_running_loop().time()
        if now - heartbeat >= 15:
            heartbeat = now
            yield ": ping\n\n"


@app.get("/api/stream/prices")
async def stream(request: Request):
    return StreamingResponse(price_events(request.app.state.cache), media_type="text/event-stream",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@app.post("/api/chat")
async def post_chat(body: ChatRequest, request: Request):
    return await chat(request.app.state.settings, request.app.state.cache, body.message)


static = Path(__file__).resolve().parents[1] / "static"
if static.exists():
    app.mount("/", StaticFiles(directory=static, html=True), name="frontend")
