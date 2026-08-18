# Market Data Backend — Code Review

Reviewer: Claude (automated code review), 2026-08-08
Scope: `backend/app/market_data/` + `backend/app/config.py`, against `PLAN.md` §5–§8/§12,
`market-data-design.md`, `MARKET_INTERFACE.md`, `MARKET_SIMULATOR.md`, `MASSIVE_API.md`, and the
test suite in `backend/tests/market_data/`.

## TL;DR

The implementation is a faithful, well-structured realization of `MARKET_INTERFACE.md` (the
current-word design doc) — models, cache, tracked set, provider interface, both providers, the
shared driver, the supervisor, and the factory are all present, cleanly separated, and covered by
69 passing tests. One real correctness bug was found in `PriceCache.update()` (detailed below):
it does not check whether the incoming price actually differs from the cached price before
advancing `updated_at` and appending to `history`, which contradicts an invariant stated in the
code's own comments and in `market-data-design.md`, and is empirically **not** the rare edge case
the design doc assumes — it happens on 17–84% of simulator ticks depending on the ticker's price
level. Everything else is minor or forward-looking (the SSE/history HTTP endpoints and FastAPI
lifespan wiring described in `market-data-design.md` §11–§13 don't exist yet — expected, since
that's explicitly a different module's concern per §1, but worth flagging so it isn't assumed done).

## Test Results

```
cd backend && uv sync && uv run pytest tests/market_data -v
...
69 passed in 1.02s
```

All 69 tests pass, with no warnings besides an unrelated `pyproject.toml` deprecation notice
(`tool.uv.dev-dependencies` → `dependency-groups.dev`, a `uv` packaging convention change,
unrelated to this module's code). Coverage maps cleanly onto the module-specific bullets in
`PLAN.md` §12: cache reference/status semantics, tracked-set union/epsilon behavior, both
providers' interface conformance, Massive response parsing (including malformed/non-finite/
non-positive price rejection), simulator GBM sanity (drift, event-jump rate, sector correlation),
unknown-ticker determinism, and supervisor backoff/restart behavior.

## Findings

### 1. `PriceCache.update()` doesn't check whether the price actually changed — confirmed, real impact

**File:** `backend/app/market_data/cache.py`, lines 45–69
**Also see:** `backend/app/market_data/models.py` line 51; `planning/market-data-design.md` §4 and §7.3

`CacheEntry.updated_at` is documented — in the model's own field comment and in the design doc —
as advancing only on a real price change:

```python
# models.py:51
updated_at: float = 0.0  # epoch seconds of the last *change* to `price`
```

But `PriceCache.update()` doesn't compare the incoming `price` to `entry.price` before mutating:

```python
# cache.py:62-69
entry.prev_price = entry.price if entry.price is not None else price
entry.price = price
entry.status = TickerStatus.OK
entry.updated_at = now          # <-- advances unconditionally
entry.history.append(PricePoint(t=now, price=price))   # <-- appended unconditionally
```

It is called once per tracked ticker per driver cycle (`driver.py`'s `run_market_data_cycle`)
regardless of whether the new `Quote.price` differs from what's already cached. `market-data-design.md`
§7.3 explicitly anticipates this exact question and waves it off:

> "cache.update() is called every cycle for every tracked ticker (not only when the price
> "meaningfully" changes) — GBM almost never produces an exact repeat, so this is fine... If a
> future tuning pass makes ticks that round to the same 2-decimal price common, skip the
> update() call in that case..."

That assumption — "GBM almost never produces an exact repeat" — is false at the module's own
default tuning constants. `TICK_INTERVAL_SECONDS=0.5` gives `dt ≈ 8.48e-8`, so a tick's diffusive
price move has standard deviation `price · sigma · sqrt(dt)`, which is well under one cent for
lower-priced tickers. Measured directly against `SimulatorEngine` with the shipped defaults (seeded
RNG, 20,000 ticks each):

| Ticker | Seed price | sigma | Fraction of ticks with **identical** rounded price to the previous tick |
|---|---|---|---|
| unknown ~$30 symbol | 30.28 | 0.35 | **84.4%** |
| unknown ~$121 symbol | 121.07 | 0.35 | 30.0% |
| JPM | ~$200 | 0.25 | 26.2% |
| V | ~$268 | 0.20 | 24.9% |
| GOOGL | ~$221 | 0.35 | 20.7% |
| AAPL | ~$240 | 0.35 | 19.2% |

(Reproduction: construct `SimulatorEngine(seed=N)`, call `sync_tracked`/`step` in a loop, compare
consecutive prices.) For a $20–$40 ticker — squarely inside the documented unknown-ticker seed
range of §3.2 — over four out of every five ticks produce the exact same price as the tick before.

Concrete consequences, both live today:

- **`history` ring buffer pollution.** `HISTORY_MAXLEN=2000` is sized as "~an hour of simulator
  ticks" on the assumption that each entry is a distinct price observation. For a low-priced
  ticker, a large fraction of that buffer is consumed by consecutive duplicate points, so the
  detail-chart backfill (`GET /api/prices/{ticker}/history`, not yet implemented but consuming
  this buffer once it is) covers meaningfully less wall-clock time than intended — worst case
  ~6x less for the 84%-duplicate example above.
- **Will silently defeat the SSE dedup contract once §12 is implemented.** `PLAN.md` §6 and
  `market-data-design.md` §12 both specify the stream emits a ticker's event "only when that
  ticker's `updated_at` has advanced" specifically so unchanged prices produce no traffic (called
  out for the Massive 15s-poll case, but the invariant is stated generally). Since `updated_at`
  currently advances on every driver cycle regardless of an actual price change, once the SSE
  route is wired up it will re-emit a "new" event for a plainly unchanged price on a large
  fraction of ticks — most visibly on cheaper tickers, which is also where the demo's "prices
  flash green/red" effect (`PLAN.md` §2) would look the most broken, since a real flash requires
  `direction != "flat"`, and these repeat-ticks never produce one.

**Suggested fix:** in `PriceCache.update()`, compare `price` against `entry.price` first; if equal
and `entry.status` is already `OK`, still allow `reference_price`/`reference_kind` to update (a
later poll can supply a previously-missing reference) but skip the `updated_at` advance, the
`prev_price` shift, and the `history` append. This is a small, self-contained change confined to
`cache.py` and would make the existing invariant claims in `models.py`/`market-data-design.md`
actually hold. No existing test currently exercises "call `update()` twice with an identical
price" — that case is worth adding regardless of which fix lands.

### 2. SSE stream, history endpoint, and FastAPI lifespan wiring are not implemented yet

**Files:** none present — no `backend/app/api/`, no `backend/app/main.py`, no `backend/app/db/`

`market-data-design.md` §1 lists "the SSE stream... and the history endpoint" as owned by this
subsystem, and §11–§13 give full implementations. None of that exists in the current tree —
`build_market_data_provider`, `run_market_data_loop`, and `run_supervised` are ready to be wired
into a lifespan handler, but nothing calls them yet, and there's no HTTP surface at all (no FastAPI
app, no DB init). This is presumably intentional — the primitives this doc describes (cache,
tracked set, providers, driver, supervisor) are exactly what a subsequent PR wiring up the API
layer would need — but it means none of the `PLAN.md` §12 SSE/history-endpoint test bullets ("SSE:
unchanged tickers emit no events," "new connection receives a full snapshot," "History endpoint:
`since`/`limit` bounds hold") can exist yet, and Finding #1 above should be fixed *before* that
endpoint is built, since the endpoint's correctness depends on `updated_at` behaving as documented.

Not a defect in what exists — flagged so the "Market Data Backend has been implemented" framing
doesn't get read as "the SSE/history endpoints are implemented," which they aren't.

### 3. Minor: no `aclose()` path for `MassiveProvider` once lifespan wiring exists

**File:** `backend/app/market_data/massive_provider.py`

`MassiveProvider` opens an `httpx.AsyncClient` in `__init__` and exposes `aclose()`, but
`MarketDataProvider` (the abstract base every consumer codes against) has no `aclose`/shutdown
hook, and nothing currently calls `MassiveProvider.aclose()` outside its own tests. Once the
lifespan handler in Finding #2 is written, it will need either an `isinstance(provider,
MassiveProvider)` special-case or a widened interface (e.g. an optional `async def aclose(self) ->
None: pass` on the base class) to avoid leaking the client's connection pool on shutdown. Low
severity — `SimulatorProvider` has no such resource, and this only matters once `MASSIVE_API_KEY`
is set in a real deployment — but worth deciding now rather than discovering it during the API-layer
PR.

### 4. Minor observations (no action needed)

- `TrackedSetProvider.get()` opens and closes a fresh `aiosqlite` connection every call (every
  ~500ms for the simulator). This matches the design doc's explicit rationale (§5: "one source of
  truth, zero drift risk") and SQLite connection overhead is small at this scale, but it's worth
  knowing this is a deliberate simplicity-over-throughput tradeoff if profiling ever flags it.
- `massive_provider.py`'s `_as_finite_positive_float` guard (rejecting non-numeric, non-finite,
  zero, and negative prices from the wire) is exactly the defense `PLAN.md` §8 calls for against
  a fabricated-price trade fill, and it's well covered by `test_massive_provider.py` (malformed
  rows, `NaN`, zero/negative prices, non-numeric strings all tested independently). This is one of
  the stronger parts of the implementation.
- `SimulatorEngine`'s per-sector shared event roll (`_roll_sector_event`, one draw per sector per
  `step()`, not per ticker) correctly implements the subtle correlation-preserving fix documented
  in `MARKET_SIMULATOR.md` §2.4, and `test_same_sector_tickers_are_more_correlated_than_cross_sector`
  actually verifies the statistical claim rather than just checking the code path runs.
- No CI workflow currently runs `backend/tests` (the only workflows present are the Claude
  code-review/dispatch actions, not a test runner). Not this module's concern to fix, but worth
  noting since "tests exist and pass locally" and "tests run in CI" are different guarantees.

## What's Solid

- **Interface discipline.** `MarketDataProvider.fetch()` is a pure, one-shot `(tickers) -> {ticker:
  Quote}` call with no scheduling or cache access, exactly as `MARKET_INTERFACE.md` specifies. Both
  `SimulatorProvider` and `MassiveProvider` are consequently trivial to unit test in total isolation
  from the cache, the DB, and each other — which the test suite exploits well (`FakeProvider` in
  `test_driver.py`, `respx`-mocked HTTP in `test_massive_provider.py`).
- **The "unavailable" contract is precise and tested from both directions.** A whole-request
  failure (network error, non-2xx, malformed JSON) leaves cache state untouched and is never
  conflated with a per-ticker absence (`test_whole_fetch_failure_leaves_cache_unchanged`); a ticker
  genuinely missing from an otherwise-successful response is marked `unavailable` without touching
  its last-known price (`test_missing_ticker_marks_unavailable`,
  `test_mark_unavailable_preserves_last_known_price`). This is the exact distinction
  `MASSIVE_API.md` §7 and `PLAN.md` §8's "free shares" warning depend on, and it holds.
- **Deterministic unknown-ticker seeding is genuinely deterministic and tested as such** —
  `test_unknown_ticker_seeding_is_deterministic`, plus independent price/sector byte selection
  tested directly, not just asserted by inspection.
- **Supervisor backoff/restart is tested precisely**, including the exponential-with-cap sequence
  (`test_backoff_grows_and_is_capped` asserts the literal `[1.0, 2.0, 3.0]` sleep sequence) and that
  `CancelledError` is never swallowed — the one failure mode that would make shutdown hang.
- **Tracked-set epsilon handling matches `PLAN.md` §7 exactly**, including the specific residual-
  quantity case (`1e-13` position not tracked) that the plan calls out as the reason for the epsilon
  in the first place.

## Recommendation

Fix Finding #1 before building the SSE endpoint on top of this cache — it's a small, localized
change, and building the streaming layer against the current `update()` semantics would bake the
bug into a much larger surface (and into whatever frontend logic assumes "an SSE event means a
price changed"). Findings #2–#4 are informational/forward-looking and don't block anything in the
current module.
