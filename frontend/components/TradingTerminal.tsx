"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { api } from "@/lib/api";
import type { Action, ChatMessage, Point, Portfolio, Price } from "@/lib/types";

const emptyPortfolio: Portfolio = {
  cash_balance: 0,
  total_value: 0,
  total_unrealized_pnl: 0,
  positions: [],
};
const money = (v: number | null | undefined) =>
  v == null
    ? "—"
    : v.toLocaleString("en-US", {
        style: "currency",
        currency: "USD",
        minimumFractionDigits: 2,
      });
const pct = (v: number | null | undefined) =>
  v == null ? "—" : `${v >= 0 ? "+" : ""}${v.toFixed(2)}%`;
const tone = (v: number | null | undefined) =>
  v == null ? "muted" : v >= 0 ? "positive" : "negative";
const chartTime = (t: string | number) =>
  typeof t === "number" ? (t < 1e12 ? t * 1000 : t) : new Date(t).getTime();

function Sparkline({
  points,
  color = "#209dd7",
}: {
  points: Point[];
  color?: string;
}) {
  return (
    <svg
      aria-label="price sparkline"
      viewBox="0 0 90 24"
      className="h-6 w-[90px]"
    >
      {points.length > 1 && (
        <polyline
          fill="none"
          stroke={color}
          strokeWidth="1.5"
          points={points
            .slice(-25)
            .map((p, i, a) => {
              const vals = a.map((x) => x.price),
                min = Math.min(...vals),
                max = Math.max(...vals),
                y = 22 - ((p.price - min) / (max - min || 1)) * 20;
              return `${(i / (a.length - 1)) * 88 + 1},${y}`;
            })
            .join(" ")}
        />
      )}
    </svg>
  );
}

export function TradingTerminal() {
  const [prices, setPrices] = useState<Record<string, Price>>({}),
    [sparks, setSparks] = useState<Record<string, Point[]>>({}),
    [watch, setWatch] = useState<string[]>([]),
    [selected, setSelected] = useState("AAPL"),
    [detail, setDetail] = useState<Point[]>([]),
    [portfolio, setPortfolio] = useState(emptyPortfolio),
    [portfolioHistory, setPortfolioHistory] = useState<Point[]>([]),
    [connection, setConnection] = useState<
      "connected" | "reconnecting" | "disconnected"
    >("reconnecting"),
    [flash, setFlash] = useState<Record<string, string>>({}),
    [error, setError] = useState("");
  const flashTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const refreshPortfolio = useCallback(async () => {
    try {
      setPortfolio(await api.portfolio());
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  const refreshWatch = useCallback(async () => {
    try {
      const items = await api.watchlist();
      setWatch(items.map((x) => x.ticker));
      setPrices((p) =>
        Object.fromEntries([
          ...Object.entries(p),
          ...items.map((x) => [x.ticker, x]),
        ]),
      );
      if (items.length) setSelected((s) => s || items[0].ticker);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);
  useEffect(() => {
    refreshWatch();
    refreshPortfolio();
    api
      .portfolioHistory()
      .then(setPortfolioHistory)
      .catch(() => {});
  }, [refreshWatch, refreshPortfolio]);
  useEffect(() => {
    let dead = false;
    const es = new EventSource("/api/stream/prices");
    es.onopen = () => setConnection("connected");
    es.onerror = () => {
      setConnection("reconnecting");
      setTimeout(
        () =>
          !dead &&
          es.readyState === EventSource.CLOSED &&
          setConnection("disconnected"),
        4000,
      );
    };
    es.onmessage = (ev) => {
      try {
        const p: Price = JSON.parse(ev.data);
        setPrices((old) => ({ ...old, [p.ticker]: p }));
        if (p.status === "ok" && p.price != null) {
          setSparks((old) => ({
            ...old,
            [p.ticker]: [
              ...(old[p.ticker] || []),
              { t: p.updated_at, price: p.price! },
            ].slice(-60),
          }));
          setDetail((old) =>
            p.ticker === selected
              ? [...old, { t: p.updated_at, price: p.price! }].slice(-2000)
              : old,
          );
          if (p.direction !== "flat") {
            setFlash((x) => ({ ...x, [p.ticker]: p.direction }));
            clearTimeout(flashTimers.current[p.ticker]);
            flashTimers.current[p.ticker] = setTimeout(
              () => setFlash((x) => ({ ...x, [p.ticker]: "" })),
              520,
            );
          }
        }
        refreshPortfolio();
      } catch {}
    };
    return () => {
      dead = true;
      es.close();
      Object.values(flashTimers.current).forEach(clearTimeout);
    };
  }, [selected, refreshPortfolio]);
  useEffect(() => {
    setDetail([]);
    if (selected)
      api
        .priceHistory(selected)
        .then(setDetail)
        .catch(() => {});
  }, [selected]);
  const add = async (t: string) => {
      try {
        await api.addTicker(t);
        await refreshWatch();
        setError("");
      } catch (e) {
        setError((e as Error).message);
      }
    },
    remove = async (t: string) => {
      try {
        await api.removeTicker(t);
        await refreshWatch();
        if (selected === t) setSelected(watch.find((x) => x !== t) || "");
      } catch (e) {
        setError((e as Error).message);
      }
    };
  return (
    <main className="min-h-screen p-3">
      <header className="header-shell mb-3 flex items-center justify-between gap-4 border-b border-[#2a3542] pb-3">
        <div>
          <div className="text-xl font-black tracking-[.16em] text-accent">
            FinAlly
            <span className="ml-2 text-[10px] font-normal text-slate-500">
              AI TRADING WORKSTATION
            </span>
          </div>
        </div>
        <div className="header-metrics flex items-center gap-8 text-right">
          <Metric
            label="Portfolio value"
            value={money(portfolio.total_value)}
          />
          <Metric
            label="Available cash"
            value={money(portfolio.cash_balance)}
          />
          <div className="text-left">
            <div className="text-[10px] uppercase text-slate-500">
              Market feed
            </div>
            <div className="flex items-center gap-2 capitalize">
              <span
                className={`h-2 w-2 rounded-full ${connection === "connected" ? "bg-emerald-400" : connection === "reconnecting" ? "bg-yellow-400" : "bg-red-500"}`}
              />
              {connection}
            </div>
          </div>
        </div>
      </header>
      {error && (
        <div role="alert" className="trade-error mb-3 flex justify-between">
          {error}
          <button aria-label="dismiss error" onClick={() => setError("")}>
            ×
          </button>
        </div>
      )}
      <div className="terminal-grid grid grid-cols-[minmax(260px,1.05fr)_minmax(480px,2fr)_minmax(290px,1.1fr)] gap-3">
        <div className="space-y-3">
          <Watchlist
            watch={watch}
            prices={prices}
            sparks={sparks}
            selected={selected}
            flash={flash}
            onSelect={setSelected}
            onAdd={add}
            onRemove={remove}
          />
          <Positions portfolio={portfolio} />
        </div>
        <div className="space-y-3">
          <DetailChart ticker={selected} points={detail} />
          <TradeBar
            defaultTicker={selected}
            onTrade={async (t, q, s) => {
              await api.trade(t, q, s);
              await refreshPortfolio();
            }}
          />
          <div className="grid grid-cols-2 gap-3 max-md:grid-cols-1">
            <Heatmap portfolio={portfolio} />
            <PnLChart points={portfolioHistory} />
          </div>
        </div>
        <Chat
          onMutation={() => {
            refreshPortfolio();
            refreshWatch();
          }}
        />
      </div>
    </main>
  );
}
function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-[10px] uppercase text-slate-500">{label}</div>
      <div className="text-base font-semibold">{value}</div>
    </div>
  );
}
function Watchlist({
  watch,
  prices,
  sparks,
  selected,
  flash,
  onSelect,
  onAdd,
  onRemove,
}: {
  watch: string[];
  prices: Record<string, Price>;
  sparks: Record<string, Point[]>;
  selected: string;
  flash: Record<string, string>;
  onSelect: (x: string) => void;
  onAdd: (x: string) => void;
  onRemove: (x: string) => void;
}) {
  const [ticker, setTicker] = useState("");
  return (
    <section className="panel">
      <div className="panel-title">
        <span>Watchlist / Live</span>
        <span>{watch.length} symbols</span>
      </div>
      <div className="grid grid-cols-[1fr_1fr_1fr_90px_18px] gap-2 border-b border-[#26313c] px-3 py-2 text-[9px] uppercase text-slate-500">
        <span>Symbol</span>
        <span>Price</span>
        <span title="Baseline varies by data source">Change %</span>
        <span>Trend</span>
        <span />
      </div>
      {watch.map((t) => {
        const p = prices[t],
          ok = p?.status === "ok";
        return (
          <button
            key={t}
            onClick={() => onSelect(t)}
            className={`grid w-full grid-cols-[1fr_1fr_1fr_90px_18px] items-center gap-2 border-b border-[#202a34] px-3 py-2 text-left hover:bg-[#1b2530] ${selected === t ? "bg-[#1a2733]" : ""}`}
          >
            <b className="text-primary">{t}</b>
            <span
              data-testid={`price-${t}`}
              className={`price-cell ${flash[t] ? `flash-${flash[t]}` : ""}`}
            >
              {ok ? money(p.price) : "—"}
            </span>
            <span
              className={tone(ok ? p.change_pct : null)}
              title={
                p?.reference_kind === "prev_close"
                  ? "Since previous close"
                  : "Since session open"
              }
            >
              {ok ? pct(p.change_pct) : "—"}
            </span>
            <Sparkline
              points={sparks[t] || []}
              color={(p?.change_pct || 0) >= 0 ? "#42d392" : "#ff6678"}
            />
            <span
              onClick={(e) => {
                e.stopPropagation();
                onRemove(t);
              }}
              className="text-slate-600 hover:text-red-400"
              aria-label={`Remove ${t}`}
            >
              ×
            </span>
          </button>
        );
      })}
      <form
        className="flex gap-2 p-2"
        onSubmit={(e) => {
          e.preventDefault();
          const t = ticker.trim().toUpperCase();
          if (t) {
            onAdd(t);
            setTicker("");
          }
        }}
      >
        <input
          aria-label="Add ticker"
          value={ticker}
          maxLength={5}
          onChange={(e) =>
            setTicker(e.target.value.toUpperCase().replace(/[^A-Z]/g, ""))
          }
          placeholder="ADD SYMBOL"
          className="terminal-input w-full"
        />
        <button className="rounded bg-primary px-3 font-bold text-white">
          +
        </button>
      </form>
    </section>
  );
}
function Positions({ portfolio }: { portfolio: Portfolio }) {
  return (
    <section className="panel">
      <div className="panel-title">
        <span>Open positions</span>
        <span className={tone(portfolio.total_unrealized_pnl)}>
          {money(portfolio.total_unrealized_pnl)}
        </span>
      </div>
      <div className="overflow-x-auto">
        <table data-testid="positions-table" className="w-full text-right text-[11px]">
          <thead className="text-[9px] uppercase text-slate-500">
            <tr>
              <th className="p-2 text-left">Ticker</th>
              <th>Qty</th>
              <th>Avg</th>
              <th>Last</th>
              <th className="pr-2">P&amp;L</th>
            </tr>
          </thead>
          <tbody>
            {portfolio.positions.map((p) => (
              <tr key={p.ticker} className="border-t border-[#222d38]">
                <td className="p-2 text-left font-bold text-primary">
                  {p.ticker}
                </td>
                <td>{p.quantity.toFixed(3)}</td>
                <td>{money(p.avg_cost)}</td>
                <td>{p.priced ? money(p.current_price) : "—"}</td>
                <td
                  className={`pr-2 ${tone(p.priced ? p.unrealized_pnl : null)}`}
                >
                  {p.priced
                    ? `${money(p.unrealized_pnl)} (${pct(p.change_pct)})`
                    : "—"}
                </td>
              </tr>
            ))}
            {!portfolio.positions.length && (
              <tr>
                <td colSpan={5} className="p-5 text-center text-slate-600">
                  No open positions
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
function DetailChart({ ticker, points }: { ticker: string; points: Point[] }) {
  const data = points.map((p) => ({ ...p, time: chartTime(p.t) }));
  return (
    <section className="panel h-[365px]">
      <div className="panel-title">
        <span>{ticker || "—"} / Price history</span>
        <span>{data.length} ticks</span>
      </div>
      <div className="h-[325px] p-2">
        {data.length ? (
          <ResponsiveContainer>
            <AreaChart data={data}>
              <defs>
                <linearGradient id="detailFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0" stopColor="#209dd7" stopOpacity=".35" />
                  <stop offset="1" stopColor="#209dd7" stopOpacity="0" />
                </linearGradient>
              </defs>
              <CartesianGrid stroke="#26313c" strokeDasharray="2 4" />
              <XAxis
                dataKey="time"
                tickFormatter={(v) =>
                  new Date(v).toLocaleTimeString([], {
                    hour: "2-digit",
                    minute: "2-digit",
                  })
                }
                stroke="#667381"
                minTickGap={50}
              />
              <YAxis
                domain={["auto", "auto"]}
                stroke="#667381"
                width={58}
                tickFormatter={(v) => `$${v.toFixed(0)}`}
              />
              <Tooltip
                contentStyle={{
                  background: "#10161e",
                  border: "1px solid #344151",
                }}
                labelFormatter={(v) => new Date(v).toLocaleString()}
                formatter={(v: number) => money(v)}
              />
              <Area
                dataKey="price"
                stroke="#209dd7"
                fill="url(#detailFill)"
                isAnimationActive={false}
              />
            </AreaChart>
          </ResponsiveContainer>
        ) : (
          <div className="grid h-full place-items-center text-slate-600">
            Waiting for price history…
          </div>
        )}
      </div>
    </section>
  );
}
function TradeBar({
  defaultTicker,
  onTrade,
}: {
  defaultTicker: string;
  onTrade: (t: string, q: number, s: "buy" | "sell") => Promise<void>;
}) {
  const [ticker, setTicker] = useState(defaultTicker),
    [qty, setQty] = useState("1"),
    [busy, setBusy] = useState(false),
    [msg, setMsg] = useState("");
  useEffect(() => setTicker(defaultTicker), [defaultTicker]);
  const go = async (side: "buy" | "sell") => {
    setBusy(true);
    setMsg("");
    try {
      await onTrade(ticker.trim().toUpperCase(), Number(qty), side);
      setMsg(`${side.toUpperCase()} filled`);
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="panel p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="mr-1 text-[10px] uppercase text-slate-500">
          Market order
        </span>
        <input
          aria-label="Trade ticker"
          className="terminal-input w-24"
          value={ticker}
          onChange={(e) => setTicker(e.target.value.toUpperCase())}
        />
        <input
          aria-label="Quantity"
          className="terminal-input w-24"
          type="number"
          min="0"
          step="any"
          value={qty}
          onChange={(e) => setQty(e.target.value)}
        />
        <button
          disabled={busy}
          onClick={() => go("buy")}
          className="rounded bg-emerald-700 px-5 py-2 font-bold disabled:opacity-50"
        >
          BUY
        </button>
        <button
          disabled={busy}
          onClick={() => go("sell")}
          className="rounded bg-red-800 px-5 py-2 font-bold disabled:opacity-50"
        >
          SELL
        </button>
        {msg && (
          <span
            role="status"
            className={msg.includes("filled") ? "positive" : "negative"}
          >
            {msg}
          </span>
        )}
      </div>
    </section>
  );
}
function Heatmap({ portfolio }: { portfolio: Portfolio }) {
  const total = portfolio.positions.reduce((s, p) => s + p.market_value, 0);
  return (
    <section className="panel h-52">
      <div className="panel-title">Portfolio heatmap</div>
      <div className="flex h-[178px] flex-wrap content-stretch gap-1 p-2">
        {portfolio.positions.map((p) => (
          <div
            key={p.ticker}
            data-testid="heatmap-cell"
            style={{
              flexGrow: Math.max((p.market_value / (total || 1)) * 100, 8),
              background: p.priced
                ? (p.unrealized_pnl || 0) >= 0
                  ? "#174a39"
                  : "#54242d"
                : "#26313c",
            }}
            className="grid min-w-[70px] place-items-center rounded border border-white/10 p-2 text-center"
          >
            <div>
              <b>{p.ticker}</b>
              <div className={tone(p.unrealized_pnl)}>
                {p.priced ? pct(p.change_pct) : "UNPRICED"}
              </div>
            </div>
          </div>
        ))}
        {!portfolio.positions.length && (
          <div className="m-auto text-slate-600">
            Your positions will map here
          </div>
        )}
      </div>
    </section>
  );
}
function PnLChart({ points }: { points: Point[] }) {
  const data = points
    .map((p) => ({
      ...p,
      time: chartTime(p.t),
      value: Number(
        (p as Point & { total_value?: number }).total_value ?? p.price,
      ),
    }))
    .filter((p) => Number.isFinite(p.value));
  return (
    <section className="panel h-52">
      <div className="panel-title">
        <span>Portfolio value / 24H</span>
        <span>{data.length} pts</span>
      </div>
      <div className="h-[175px] p-2">
        {data.length ? (
          <ResponsiveContainer>
            <LineChart data={data}>
              <XAxis dataKey="time" hide />
              <YAxis domain={["auto", "auto"]} hide />
              <Tooltip
                contentStyle={{
                  background: "#10161e",
                  border: "1px solid #344151",
                }}
                formatter={(v: number) => money(v)}
              />
              <Line
                dataKey="value"
                stroke="#ecad0a"
                dot={false}
                isAnimationActive={false}
              />
            </LineChart>
          </ResponsiveContainer>
        ) : (
          <div className="grid h-full place-items-center text-slate-600">
            Collecting portfolio snapshots…
          </div>
        )}
      </div>
    </section>
  );
}
function Chat({ onMutation }: { onMutation: () => void }) {
  const [messages, setMessages] = useState<ChatMessage[]>([
      {
        role: "assistant",
        message:
          "I’m FinAlly. Ask me to analyze your portfolio, place simulated trades, or manage your watchlist.",
      },
    ]),
    [input, setInput] = useState(""),
    [loading, setLoading] = useState(false),
    [collapsed, setCollapsed] = useState(false);
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    end.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, loading]);
  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    const message = input.trim();
    if (!message || loading) return;
    setMessages((m) => [...m, { role: "user", message }]);
    setInput("");
    setLoading(true);
    try {
      const r = await api.chat(message);
      setMessages((m) => [
        ...m,
        { role: "assistant", message: r.message, actions: r.actions },
      ]);
      onMutation();
    } catch (e) {
      setMessages((m) => [
        ...m,
        {
          role: "assistant",
          message: `Chat unavailable: ${(e as Error).message}`,
          actions: [],
        },
      ]);
    } finally {
      setLoading(false);
    }
  };
  return (
    <aside
      className={`chat-panel panel ${collapsed ? "h-10" : "h-[calc(100vh-82px)] min-h-[620px]"}`}
    >
      <div className="panel-title">
        <span>AI Copilot</span>
        <button
          aria-label="Toggle chat"
          onClick={() => setCollapsed((x) => !x)}
        >
          {collapsed ? "OPEN" : "HIDE"}
        </button>
      </div>
      {!collapsed && (
        <div className="flex h-[calc(100%-35px)] flex-col">
          <div
            className="scrollbar flex-1 space-y-3 overflow-y-auto p-3"
            aria-label="Chat messages"
          >
            {messages.map((m, i) => (
              <div key={i} className={m.role === "user" ? "ml-8" : "mr-3"}>
                <div
                  className={`mb-1 text-[9px] uppercase ${m.role === "assistant" ? "text-primary" : "text-accent"}`}
                >
                  {m.role === "assistant" ? "FinAlly" : "You"}
                </div>
                <div
                  className={`rounded p-2 leading-relaxed ${m.role === "user" ? "bg-[#3b2d12]" : "bg-[#19232e]"}`}
                >
                  {m.message}
                </div>
                {m.actions?.map((a, j) => (
                  <ActionResult key={j} action={a} />
                ))}
              </div>
            ))}
            {loading && (
              <div role="status" className="text-primary">
                FinAlly is thinking<span className="animate-pulse">…</span>
              </div>
            )}
            <div ref={end} />
          </div>
          <form onSubmit={send} className="border-t border-[#28323e] p-2">
            <textarea
              aria-label="Message FinAlly"
              rows={3}
              className="terminal-input w-full resize-none"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Analyze my risk, buy 2 AAPL…"
            />
            <button
              disabled={loading || !input.trim()}
              className="mt-2 w-full rounded bg-purple py-2 font-bold text-white disabled:opacity-40"
            >
              SEND TO FINALLY
            </button>
          </form>
        </div>
      )}
    </aside>
  );
}
function ActionResult({ action }: { action: Action }) {
  const d = action.detail,
    t = String(d.ticker || "action"),
    summary =
      action.kind === "trade"
        ? `${String(d.side || "").toUpperCase()} ${d.quantity ?? ""} ${t}${d.fill_price ? ` @ ${money(Number(d.fill_price))}` : ""}`
        : `${String(d.action || "").toUpperCase()} ${t}`;
  return (
    <div
      data-status={action.status}
      className={`mt-1 rounded p-2 text-[11px] ${action.status === "applied" ? "action-ok" : "action-failed"}`}
    >
      <b>{action.status === "applied" ? "✓ Applied" : "✕ Failed"}</b> ·{" "}
      {summary}
      {action.error && <div className="mt-1 text-red-300">{action.error}</div>}
    </div>
  );
}
