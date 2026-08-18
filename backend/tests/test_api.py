import asyncio

import pytest
from httpx import ASGITransport, AsyncClient

from app.main import app


@pytest.fixture
async def client(tmp_path, monkeypatch):
    monkeypatch.setenv("FINALLY_DB_PATH", str(tmp_path / "finally.db"))
    monkeypatch.setenv("LLM_MOCK", "true")
    async with app.router.lifespan_context(app):
        await asyncio.sleep(.05)
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            yield client


async def test_seed_health_watchlist(client):
    assert (await client.get("/api/health")).status_code == 200
    result = (await client.get("/api/watchlist")).json()
    assert len(result["items"]) == 10


async def test_trade_and_sell_lifecycle(client):
    await asyncio.sleep(.55)
    buy = await client.post("/api/portfolio/trade", json={"ticker":"AAPL", "quantity":1, "side":"buy"})
    assert buy.status_code == 200
    sell = await client.post("/api/portfolio/trade", json={"ticker":"AAPL", "quantity":1, "side":"sell"})
    assert sell.status_code == 200
    assert (await client.get("/api/portfolio")).json()["positions"] == []


async def test_trade_rejections_do_not_mutate(client):
    before = (await client.get("/api/portfolio")).json()
    invalid = await client.post("/api/portfolio/trade", json={"ticker":"BAD!", "quantity":1, "side":"buy"})
    unavailable = await client.post("/api/portfolio/trade", json={"ticker":"IBM", "quantity":1, "side":"buy"})
    assert invalid.status_code == 400
    assert unavailable.status_code == 409
    assert (await client.get("/api/portfolio")).json() == before


async def test_mock_chat_failed_action(client):
    await asyncio.sleep(.55)
    response = await client.post("/api/chat", json={"message":"show me a failed trade I cannot afford"})
    assert response.status_code == 200
    action = response.json()["actions"][0]
    assert action["status"] == "failed" and "cash" in action["error"].lower()
