// Persistence interface. MemoryStore runs the tests; SupabaseStore (lib/supabase-store.ts) runs production.
export interface SignalRow {
  id: string; session_date: string; ticker: string; company: string | null; event_type?: string | null; proof_sentence?: string | null; summary?: string | null;
  news_item_id?: string | null; c1: number | null; c2: number | null; c3: number | null; c4: number | null; c5: number | null; c6: number | null; c7: number | null; c8: number | null;
  total: number; grade: "A" | "B" | "C"; decision: string; reason: string | null; source_name: string | null;
}
export interface TradeRow {
  id: string; signal_id: string | null; ticker: string; company: string | null; buy_date: string | null; buy_price: number | null; quantity: number | null;
  sell_date: string | null; sell_price: number | null; pnl: number | null; score: number | null; grade: string | null; reason: string; source_name: string;
  status: "planned" | "open" | "closed" | "cancelled"; last_price: number | null; day_held: number | null; month: string; learned: boolean; planned_qty: number | null;
}
export interface OrderRow {
  id: string; trade_id: string | null; alpaca_order_id: string | null; client_order_id: string; side: "buy" | "sell"; limit_price: number | null;
  quantity: number | null; status: string; filled_price: number | null; filled_at: string | null;
}
export interface SourceRow { id?: string; name: string; kind: string; feed_url: string | null; active: boolean; trust: number; wins: number; losses: number }
export interface PortfolioRow { session_date: string; portfolio_value: number; cash: number; day_pnl: number; total_pnl: number; completed_trades: number; running_cost: number }

export interface Store {
  signals(session: string, decision?: string): Promise<SignalRow[]>;
  updateSignal(id: string, patch: Partial<SignalRow>): Promise<void>;
  insertTrade(t: Omit<TradeRow, "id" | "learned"> & { id?: string }): Promise<TradeRow>;
  updateTrade(id: string, patch: Partial<TradeRow>): Promise<void>;
  trades(status?: TradeRow["status"]): Promise<TradeRow[]>;
  orderByClientId(clientOrderId: string): Promise<OrderRow | null>;
  insertOrder(o: Omit<OrderRow, "id">): Promise<OrderRow>;
  updateOrder(clientOrderId: string, patch: Partial<OrderRow>): Promise<void>;
  orders(filter?: { tradeId?: string; side?: "buy" | "sell"; openOnly?: boolean }): Promise<OrderRow[]>;
  source(name: string): Promise<SourceRow | null>;
  updateSource(name: string, patch: Partial<SourceRow>): Promise<void>;
  portfolio(session: string): Promise<PortfolioRow | null>;
  latestPortfolioBefore(session: string): Promise<PortfolioRow | null>;
  upsertPortfolio(p: PortfolioRow): Promise<void>;
  costForSession(session: string): Promise<number>;
  audit(job: string, action: string, detail?: unknown): Promise<void>;
  raiseAlert(kind: string, message: string): Promise<void>;
  /** Job lock: returns a release function, or null if a copy of this job is already running. */
  lock(job: string, session?: string): Promise<null | ((status: "done" | "failed" | "skipped", error?: string) => Promise<void>)>;
}

const FINAL = new Set(["filled", "canceled", "rejected", "expired"]);
export const isFinal = (s: string) => FINAL.has(s);

let counter = 0;
const uid = () => `mem-${++counter}`;

export class MemoryStore implements Store {
  signalsList: SignalRow[] = []; tradesList: TradeRow[] = []; ordersList: OrderRow[] = []; sourcesList: SourceRow[] = [];
  portfolioList: PortfolioRow[] = []; auditLog: { job: string; action: string; detail: unknown }[] = []; alerts: { kind: string; message: string }[] = [];
  costs = new Map<string, number>(); running = new Set<string>(); runs: { job: string; session?: string; status: string; error?: string }[] = [];
  async signals(session: string, decision?: string) { return this.signalsList.filter((s) => s.session_date === session && (!decision || s.decision === decision)).sort((a, b) => b.total - a.total); }
  async updateSignal(id: string, patch: Partial<SignalRow>) { Object.assign(this.signalsList.find((s) => s.id === id)!, patch); }
  async insertTrade(t: Omit<TradeRow, "id" | "learned"> & { id?: string }) {
    if (t.signal_id && this.tradesList.some((x) => x.signal_id === t.signal_id)) throw new Error("duplicate trade for signal");
    const row = { learned: false, ...t, id: t.id ?? uid() } as TradeRow; this.tradesList.push(row); return row;
  }
  async updateTrade(id: string, patch: Partial<TradeRow>) { Object.assign(this.tradesList.find((t) => t.id === id)!, patch); }
  async trades(status?: TradeRow["status"]) { return this.tradesList.filter((t) => !status || t.status === status); }
  async orderByClientId(c: string) { return this.ordersList.find((o) => o.client_order_id === c) ?? null; }
  async insertOrder(o: Omit<OrderRow, "id">) {
    if (this.ordersList.some((x) => x.client_order_id === o.client_order_id)) throw new Error("duplicate client_order_id");
    const row = { ...o, id: uid() }; this.ordersList.push(row); return row;
  }
  async updateOrder(c: string, patch: Partial<OrderRow>) { Object.assign(this.ordersList.find((o) => o.client_order_id === c)!, patch); }
  async orders(f: { tradeId?: string; side?: "buy" | "sell"; openOnly?: boolean } = {}) {
    return this.ordersList.filter((o) => (!f.tradeId || o.trade_id === f.tradeId) && (!f.side || o.side === f.side) && (!f.openOnly || !isFinal(o.status)));
  }
  async source(n: string) { return this.sourcesList.find((s) => s.name === n) ?? null; }
  async updateSource(n: string, p: Partial<SourceRow>) { Object.assign(this.sourcesList.find((s) => s.name === n)!, p); }
  async portfolio(d: string) { return this.portfolioList.find((p) => p.session_date === d) ?? null; }
  async latestPortfolioBefore(d: string) { return [...this.portfolioList].filter((p) => p.session_date < d).sort((a, b) => b.session_date.localeCompare(a.session_date))[0] ?? null; }
  async upsertPortfolio(p: PortfolioRow) { const i = this.portfolioList.findIndex((x) => x.session_date === p.session_date); if (i >= 0) this.portfolioList[i] = p; else this.portfolioList.push(p); }
  async costForSession(d: string) { return this.costs.get(d) ?? 0; }
  async audit(job: string, action: string, detail?: unknown) { this.auditLog.push({ job, action, detail }); }
  async raiseAlert(kind: string, message: string) { this.alerts.push({ kind, message }); }
  async lock(job: string, session?: string) {
    if (this.running.has(job)) return null;
    this.running.add(job);
    return async (status: "done" | "failed" | "skipped", error?: string) => { this.running.delete(job); this.runs.push({ job, session, status, error }); };
  }
}
