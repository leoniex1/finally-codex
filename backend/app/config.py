"""Environment-driven configuration for the market data subsystem.

This is deliberately scoped to what `market_data/` needs (PLAN.md §5/§6) —
the rest of the application's settings (DB path, OpenRouter key, etc.) belong
to a broader `Settings` object that a future backend module will own.
"""

from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

DEFAULT_MASSIVE_POLL_INTERVAL_SECONDS = 15.0


@dataclass(frozen=True)
class Settings:
    massive_api_key: str = ""
    massive_poll_interval_seconds: float = DEFAULT_MASSIVE_POLL_INTERVAL_SECONDS
    db_path: str = ""
    openrouter_api_key: str = ""
    llm_mock: bool = False

    @classmethod
    def from_env(cls) -> "Settings":
        root = Path(__file__).resolve().parents[2]
        return cls(
            massive_api_key=os.environ.get("MASSIVE_API_KEY", "").strip(),
            massive_poll_interval_seconds=float(
                os.environ.get(
                    "MASSIVE_POLL_INTERVAL_SECONDS",
                    str(DEFAULT_MASSIVE_POLL_INTERVAL_SECONDS),
                )
            ),
            db_path=os.environ.get("FINALLY_DB_PATH", str(root / "db" / "finally.db")),
            openrouter_api_key=os.environ.get("OPENROUTER_API_KEY", "").strip(),
            llm_mock=os.environ.get("LLM_MOCK", "false").lower() == "true",
        )

    @property
    def use_massive(self) -> bool:
        return bool(self.massive_api_key)
