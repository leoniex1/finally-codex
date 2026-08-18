from __future__ import annotations

from typing import Literal
from pydantic import BaseModel, ConfigDict, Field, field_validator


class TradeRequest(BaseModel):
    ticker: str
    quantity: float
    side: str


class WatchlistRequest(BaseModel):
    ticker: str


class ChatRequest(BaseModel):
    message: str = Field(min_length=1, max_length=4000)


class LLMTrade(BaseModel):
    model_config = ConfigDict(extra="forbid")
    ticker: str
    side: Literal["buy", "sell"]
    quantity: float = Field(gt=0)

    @field_validator("ticker")
    @classmethod
    def normalize(cls, value: str) -> str:
        return value.strip().upper()


class LLMWatchlistChange(BaseModel):
    model_config = ConfigDict(extra="forbid")
    ticker: str
    action: Literal["add", "remove"]


class LLMResponse(BaseModel):
    model_config = ConfigDict(extra="forbid")
    message: str
    trades: list[LLMTrade] = []
    watchlist_changes: list[LLMWatchlistChange] = []
