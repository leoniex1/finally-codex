import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { TradingTerminal } from "@/components/TradingTerminal";

const basePrice = {
  ticker: "AAPL",
  price: 190,
  prev_price: 189,
  reference_price: 185,
  reference_kind: "session_open",
  change_pct: 2.7,
  direction: "up",
  status: "ok",
  updated_at: "2026-01-01T00:00:00Z",
};
const portfolio = {
  cash_balance: 9000,
  total_value: 10100,
  total_unrealized_pnl: 100,
  positions: [
    {
      ticker: "AAPL",
      quantity: 5,
      avg_cost: 170,
      current_price: 190,
      market_value: 950,
      unrealized_pnl: 100,
      change_pct: 11.76,
      priced: true,
    },
  ],
};
function response(body: unknown, status = 200) {
  return Promise.resolve({
    ok: status < 400,
    status,
    json: () => Promise.resolve(body),
  }) as Promise<Response>;
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal(
    "fetch",
    vi.fn((url: string, init?: RequestInit) => {
      if (url === "/api/watchlist" && init?.method === "POST")
        return response({});
      if (url.startsWith("/api/watchlist/") && init?.method === "DELETE")
        return response({}, 204);
      if (url === "/api/watchlist") return response({ items: [basePrice] });
      if (url === "/api/portfolio") return response(portfolio);
      if (url.startsWith("/api/portfolio/history"))
        return response({
          points: [
            { t: 1, total_value: 10000 },
            { t: 2, total_value: 10100 },
          ],
        });
      if (url.includes("/history"))
        return response({
          points: [
            { t: 1, price: 188 },
            { t: 2, price: 190 },
          ],
        });
      if (url === "/api/chat")
        return response({
          message: "Placing that order.",
          actions: [
            {
              kind: "trade",
              status: "failed",
              detail: { ticker: "NVDA", side: "buy", quantity: 100 },
              error: "Insufficient cash",
            },
          ],
        });
      return response({});
    }),
  );
});
describe("TradingTerminal", () => {
  it("renders portfolio and watchlist data", async () => {
    render(<TradingTerminal />);
    expect(await screen.findByText("$10,100.00")).toBeInTheDocument();
    expect(screen.getByTestId("positions-table")).toHaveTextContent("AAPL");
    expect(screen.getByText("+2.70%")).toHaveAttribute(
      "title",
      "Since session open",
    );
  });
  it("adds and removes watchlist symbols", async () => {
    const user = userEvent.setup();
    render(<TradingTerminal />);
    await screen.findByTestId("price-AAPL");
    await user.type(screen.getByLabelText("Add ticker"), "msft");
    await user.click(screen.getByText("+"));
    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(
        "/api/watchlist",
        expect.objectContaining({
          method: "POST",
          body: JSON.stringify({ ticker: "MSFT" }),
        }),
      ),
    );
    await user.click(screen.getByLabelText("Remove AAPL"));
    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(
        "/api/watchlist/AAPL",
        expect.objectContaining({ method: "DELETE" }),
      ),
    );
  });
  it("shows authoritative failed chat actions and loading", async () => {
    let resolveChat: (v: Response) => void = () => {};
    (fetch as ReturnType<typeof vi.fn>).mockImplementation((url: string) =>
      url === "/api/chat"
        ? new Promise((r) => {
            resolveChat = r;
          })
        : url === "/api/watchlist"
          ? response({ items: [basePrice] })
          : url === "/api/portfolio"
            ? response(portfolio)
            : url.includes("portfolio/history")
              ? response({ points: [] })
              : url.includes("history")
                ? response({ points: [] })
                : response({}),
    );
    const user = userEvent.setup();
    render(<TradingTerminal />);
    await user.type(screen.getByLabelText("Message FinAlly"), "buy 100 NVDA");
    await user.click(screen.getByText("SEND TO FINALLY"));
    expect(screen.getByText(/thinking/)).toBeInTheDocument();
    resolveChat(
      await response({
        message: "Done",
        actions: [
          {
            kind: "trade",
            status: "failed",
            detail: { ticker: "NVDA", side: "buy", quantity: 100 },
            error: "Insufficient cash",
          },
        ],
      }),
    );
    expect(await screen.findByText("Insufficient cash")).toBeInTheDocument();
    expect(screen.getByText("✕ Failed")).toBeInTheDocument();
  });
  it("handles an invalid chat response without a render exception", async () => {
    (fetch as ReturnType<typeof vi.fn>).mockImplementation((url: string) =>
      url === "/api/chat"
        ? response({ message: { content: "unexpected" }, actions: {} })
        : url === "/api/watchlist"
          ? response({ items: [basePrice] })
          : url === "/api/portfolio"
            ? response(portfolio)
            : url.includes("history")
              ? response({ points: [] })
              : response({}),
    );
    const user = userEvent.setup();
    render(<TradingTerminal />);
    await user.type(screen.getByLabelText("Message FinAlly"), "analyze risk");
    await user.click(screen.getByText("SEND TO FINALLY"));
    expect(
      await screen.findByText(
        "Chat unavailable: Invalid chat response from server",
      ),
    ).toBeInTheDocument();
  });
  it("flashes a price when SSE reports an uptick", async () => {
    render(<TradingTerminal />);
    await screen.findByTestId("price-AAPL");
    const ES = EventSource as unknown as {
      instances: Array<{ onmessage: (e: MessageEvent) => void }>;
    };
    fireEvent(window, new Event("noop"));
    ES.instances
      .at(-1)
      ?.onmessage(
        new MessageEvent("message", {
          data: JSON.stringify({ ...basePrice, price: 191 }),
        }),
      );
    expect(await screen.findByTestId("price-AAPL")).toHaveClass("flash-up");
  });
});
