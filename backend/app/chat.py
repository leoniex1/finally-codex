from __future__ import annotations

import asyncio
import json
from uuid import uuid4

from fastapi import HTTPException

from .config import Settings
from .db.database import DEFAULT_USER, connect, utcnow
from .schemas import LLMResponse
from .services import execute_trade, portfolio, watchlist_add, watchlist_remove

SYSTEM = """You are FinAlly, a concise, data-driven AI trading assistant in a simulated portfolio.
Analyze composition, concentration, and P&L. Execute trades only when asked or agreed. You may manage the watchlist.
Describe actions as intent, never completed facts, because execution happens afterward and may fail. Check supplied cash and holdings.
Read prior action results carefully. Respond only in the requested structured JSON schema."""


def mock_response(message: str) -> LLMResponse:
    lower = message.lower()
    if "cannot afford" in lower or "too expensive" in lower or "failed trade" in lower:
        return LLMResponse(message="Placing an intentionally oversized NVDA order to demonstrate validation.", trades=[{"ticker": "NVDA", "side": "buy", "quantity": 1000}])
    if "buy" in lower:
        symbol = next((word.upper().strip(".,") for word in message.split() if word.upper().strip(".,") in {"AAPL","GOOGL","MSFT","AMZN","TSLA","NVDA","META","JPM","V","NFLX"}), "AAPL")
        return LLMResponse(message=f"Placing an order to buy 1 share of {symbol}.", trades=[{"ticker": symbol, "side": "buy", "quantity": 1}])
    return LLMResponse(message="Your portfolio is ready. I can analyze positions, place simulated trades, or manage the watchlist.")


async def call_llm(settings: Settings, messages: list[dict]) -> LLMResponse:
    if settings.llm_mock:
        return mock_response(messages[-1]["content"])
    if not settings.openrouter_api_key:
        raise HTTPException(503, "AI chat is disabled: OPENROUTER_API_KEY is not configured")
    try:
        from litellm import acompletion
        result = await asyncio.wait_for(
            acompletion(
                model="openrouter/google/gemini-2.5-flash-lite",
                api_key=settings.openrouter_api_key,
                messages=messages,
                response_format=LLMResponse,
                timeout=12,
            ),
            timeout=15,
        )
        content = result.choices[0].message.content
        return LLMResponse.model_validate_json(content)
    except HTTPException:
        raise
    except TimeoutError as exc:
        raise HTTPException(504, "AI response timed out. Please try again.") from exc
    except Exception as exc:
        raise HTTPException(502, f"AI response failed: {exc}") from exc


async def chat(settings: Settings, cache, message: str) -> dict:
    db = await connect(settings.db_path)
    try:
        rows = await (await db.execute("SELECT role,content,actions FROM chat_messages WHERE user_id=? ORDER BY created_at DESC LIMIT 20", (DEFAULT_USER,))).fetchall()
    finally:
        await db.close()
    context = await portfolio(settings.db_path, cache)
    history = []
    for row in reversed(rows):
        content = row["content"]
        if row["actions"]:
            content += "\nAction results: " + row["actions"]
        history.append({"role": row["role"], "content": content})
    prompt = [{"role": "system", "content": SYSTEM + "\nCurrent portfolio JSON: " + json.dumps(context)}, *history, {"role": "user", "content": message}]
    parsed = await call_llm(settings, prompt)
    actions = []
    for trade in parsed.trades:
        detail = trade.model_dump()
        try:
            detail.update(await execute_trade(settings.db_path, cache, trade.ticker, trade.quantity, trade.side))
            actions.append({"kind": "trade", "status": "applied", "detail": detail})
        except HTTPException as exc:
            actions.append({"kind": "trade", "status": "failed", "detail": detail, "error": str(exc.detail)})
    for change in parsed.watchlist_changes:
        detail = change.model_dump()
        try:
            if change.action == "add":
                await watchlist_add(settings.db_path, change.ticker)
            else:
                await watchlist_remove(settings.db_path, change.ticker)
            actions.append({"kind": "watchlist_change", "status": "applied", "detail": detail})
        except HTTPException as exc:
            actions.append({"kind": "watchlist_change", "status": "failed", "detail": detail, "error": str(exc.detail)})
    db = await connect(settings.db_path)
    try:
        now = utcnow()
        await db.execute("INSERT INTO chat_messages VALUES(?,?,?,?,?,?)", (str(uuid4()), DEFAULT_USER, "user", message, None, now))
        await db.execute("INSERT INTO chat_messages VALUES(?,?,?,?,?,?)", (str(uuid4()), DEFAULT_USER, "assistant", parsed.message, json.dumps(actions), utcnow()))
        await db.commit()
    finally:
        await db.close()
    return {"message": parsed.message, "actions": actions}
