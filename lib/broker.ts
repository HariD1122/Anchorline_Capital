// Broker layer. AlpacaBroker talks to the PAPER account only. FakeBroker is used for
// every order test: the pilot paper account's order history is read by the assessors,
// so no test order is ever placed there.
import { assertPaperOnly } from "./env.ts";
import type { CalDay } from "./time.ts";

export interface Account { equity: number; cash: number }
export interface BrokerPosition { ticker: string; qty: number; avgEntry: number; lastPrice: number }
export type OrderStatus = "new" | "partially_filled" | "filled" | "canceled" | "rejected" | "expired";
export interface BrokerOrder {
  id: string; clientOrderId: string; symbol: string; side: "buy" | "sell"; type: "limit" | "market";
  qty: number; limitPrice: number | null; status: OrderStatus; filledQty: number; filledAvgPrice: number | null; filledAt: string | null;
}
export interface OrderRequest {
  symbol: string; side: "buy" | "sell"; qty: number; type: "limit" | "market"; limitPrice?: number; clientOrderId: string;
}

export interface Broker {
  getAccount(): Promise<Account>;
  getPositions(): Promise<BrokerPosition[]>;
  getLastPrice(symbol: string): Promise<number>;
  getCalendar(start: string, end: string): Promise<CalDay[]>;
  /** Idempotent on clientOrderId: a second call with the same id returns the existing order. */
  placeOrder(req: OrderRequest): Promise<BrokerOrder>;
  cancelOrder(id: string): Promise<void>;
  getOrder(id: string): Promise<BrokerOrder>;
}

// ---------------------------------------------------------------- Alpaca (paper)
interface AlpacaOrderJson {
  id: string; client_order_id: string; symbol: string; side: "buy" | "sell"; type: "limit" | "market"; qty: string;
  limit_price: string | null; status: string; filled_qty: string; filled_avg_price: string | null; filled_at: string | null;
}
// "pending_cancel" is not final: a fill can still arrive, so it stays open until Alpaca says canceled (bug 27).
const mapStatus = (s: string): OrderStatus =>
  s === "filled" ? "filled" : s === "partially_filled" ? "partially_filled" : s === "canceled" ? "canceled" : s === "rejected" ? "rejected" : s === "expired" || s === "done_for_day" ? "expired" : "new";
const mapOrder = (o: AlpacaOrderJson): BrokerOrder => ({
  id: o.id, clientOrderId: o.client_order_id, symbol: o.symbol, side: o.side, type: o.type, qty: Number(o.qty),
  limitPrice: o.limit_price ? Number(o.limit_price) : null, status: mapStatus(o.status), filledQty: Number(o.filled_qty ?? 0),
  filledAvgPrice: o.filled_avg_price ? Number(o.filled_avg_price) : null, filledAt: o.filled_at,
});

export class AlpacaBroker implements Broker {
  private base: string; private data: string; private h: Record<string, string>;
  constructor(env = process.env) {
    assertPaperOnly(env.ALPACA_BASE_URL); // hard rule 1: paper only
    this.base = "https://paper-api.alpaca.markets";
    this.data = (env.ALPACA_DATA_URL ?? "https://data.alpaca.markets").replace(/\/+$/, "");
    this.h = { "APCA-API-KEY-ID": env.ALPACA_API_KEY_ID!, "APCA-API-SECRET-KEY": env.ALPACA_API_SECRET_KEY!, "Content-Type": "application/json" };
  }
  private async call<T>(url: string, init?: RequestInit, tries = 3): Promise<T> {
    for (let n = 1; ; n++) {
      const r = await fetch(url, { ...init, headers: { ...this.h, ...(init?.headers ?? {}) }, cache: "no-store" });
      if (r.status === 429 && n < tries) { await new Promise((s) => setTimeout(s, 1000 * n)); continue; } // back off on rate limit
      const t = await r.text();
      if (!r.ok) throw Object.assign(new Error(`Alpaca ${r.status}: ${t.slice(0, 200)}`), { status: r.status });
      return (t ? JSON.parse(t) : undefined) as T;
    }
  }
  async getAccount() { const a = await this.call<{ equity: string; cash: string }>(`${this.base}/v2/account`); return { equity: Number(a.equity), cash: Number(a.cash) }; }
  async getPositions() {
    const p = await this.call<{ symbol: string; qty: string; avg_entry_price: string; current_price: string }[]>(`${this.base}/v2/positions`);
    return p.map((x) => ({ ticker: x.symbol, qty: Number(x.qty), avgEntry: Number(x.avg_entry_price), lastPrice: Number(x.current_price) }));
  }
  async getLastPrice(symbol: string) {
    const t = await this.call<{ trade: { p: number } }>(`${this.data}/v2/stocks/${encodeURIComponent(symbol)}/trades/latest?feed=iex`);
    return t.trade.p;
  }
  async getCalendar(start: string, end: string) {
    const c = await this.call<{ date: string; open: string; close: string }[]>(`${this.base}/v2/calendar?start=${start}&end=${end}`);
    return c.map((d) => ({ date: d.date, open: d.open, close: d.close }));
  }
  async placeOrder(req: OrderRequest) {
    // Cash only, long only: reject anything that is not a plain buy or a sell of shares we hold (checked by the caller too).
    const body = { symbol: req.symbol, qty: String(req.qty), side: req.side, type: req.type, time_in_force: "day", client_order_id: req.clientOrderId, ...(req.type === "limit" ? { limit_price: String(req.limitPrice) } : {}) };
    try {
      return mapOrder(await this.call<AlpacaOrderJson>(`${this.base}/v2/orders`, { method: "POST", body: JSON.stringify(body) }, 1));
    } catch (e) {
      // Duplicate client_order_id: return the order that already exists instead of failing.
      if ((e as { status?: number }).status === 422) {
        try { return mapOrder(await this.call<AlpacaOrderJson>(`${this.base}/v2/orders:by_client_order_id?client_order_id=${encodeURIComponent(req.clientOrderId)}`)); } catch { /* fall through */ }
      }
      throw e;
    }
  }
  async cancelOrder(id: string) { try { await this.call(`${this.base}/v2/orders/${id}`, { method: "DELETE" }, 1); } catch (e) { if ((e as { status?: number }).status !== 422 && (e as { status?: number }).status !== 404) throw e; } }
  async getOrder(id: string) { return mapOrder(await this.call<AlpacaOrderJson>(`${this.base}/v2/orders/${id}`)); }
}

// ---------------------------------------------------------------- Fake broker for tests
export class FakeBroker implements Broker {
  cash: number; prices = new Map<string, number>(); positions = new Map<string, { qty: number; avg: number }>();
  orders: BrokerOrder[] = []; calendar: CalDay[]; placed = 0; private seq = 0; refuse = new Set<string>();
  constructor(cash = 100_000, calendar: CalDay[] = []) { this.cash = cash; this.calendar = calendar; }
  setPrice(sym: string, p: number) { this.prices.set(sym, p); }
  async getAccount() {
    let pv = this.cash; for (const [s, p] of this.positions) pv += p.qty * (this.prices.get(s) ?? p.avg);
    return { equity: pv, cash: this.cash };
  }
  async getPositions() { return [...this.positions].filter(([, p]) => p.qty > 0).map(([s, p]) => ({ ticker: s, qty: p.qty, avgEntry: p.avg, lastPrice: this.prices.get(s) ?? p.avg })); }
  async getLastPrice(s: string) { const p = this.prices.get(s); if (p == null) throw new Error("no price for " + s); return p; }
  async getCalendar(start: string, end: string) { return this.calendar.filter((d) => d.date >= start && d.date <= end); }
  async placeOrder(r: OrderRequest) {
    const dup = this.orders.find((o) => o.clientOrderId === r.clientOrderId); if (dup) return dup;
    if (this.refuse.has(r.symbol)) throw Object.assign(new Error(`Alpaca 422: asset ${r.symbol} is not tradable`), { status: 422 });
    if (r.side === "sell" && (this.positions.get(r.symbol)?.qty ?? 0) < r.qty) throw new Error("FakeBroker: shorting refused");
    if (r.side === "buy" && r.type === "limit" && r.qty * (r.limitPrice ?? 0) > this.cash) throw new Error("FakeBroker: margin refused (insufficient cash)");
    const o: BrokerOrder = { id: "fake-" + ++this.seq, clientOrderId: r.clientOrderId, symbol: r.symbol, side: r.side, type: r.type, qty: r.qty, limitPrice: r.limitPrice ?? null, status: "new", filledQty: 0, filledAvgPrice: null, filledAt: null };
    this.orders.push(o); this.placed++; return o;
  }
  async cancelOrder(id: string) { const o = this.orders.find((x) => x.id === id); if (o && (o.status === "new" || o.status === "partially_filled")) o.status = "canceled"; }
  async getOrder(id: string) { const o = this.orders.find((x) => x.id === id); if (!o) throw new Error("no order " + id); return o; }
  /** Simulated market: fill open limit buys at or below their limit, and market sells at the last price. */
  tick(nowIso = new Date().toISOString()) {
    for (const o of this.orders) {
      if (o.status !== "new") continue;
      const px = this.prices.get(o.symbol); if (px == null) continue;
      if (o.side === "buy" && o.type === "limit" && px <= (o.limitPrice ?? 0)) this.fill(o, px, nowIso);
      if (o.side === "sell" && o.type === "market") this.fill(o, px, nowIso);
    }
  }
  /** Simulated part-fill of an open buy. */
  partFill(id: string, qty: number, px: number, at = new Date().toISOString()) {
    const o = this.orders.find((x) => x.id === id)!; const pos = this.positions.get(o.symbol) ?? { qty: 0, avg: 0 };
    pos.avg = (pos.avg * pos.qty + px * qty) / (pos.qty + qty); pos.qty += qty; this.cash -= px * qty; this.positions.set(o.symbol, pos);
    o.status = "partially_filled"; o.filledQty += qty; o.filledAvgPrice = px; o.filledAt = at;
  }
  private fill(o: BrokerOrder, px: number, at: string) {
    const pos = this.positions.get(o.symbol) ?? { qty: 0, avg: 0 };
    if (o.side === "buy") { pos.avg = (pos.avg * pos.qty + px * o.qty) / (pos.qty + o.qty); pos.qty += o.qty; this.cash -= px * o.qty; }
    else { pos.qty -= o.qty; this.cash += px * o.qty; }
    this.positions.set(o.symbol, pos);
    o.status = "filled"; o.filledQty = o.qty; o.filledAvgPrice = px; o.filledAt = at;
  }
}
