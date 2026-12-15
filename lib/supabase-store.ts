// Production store: Supabase Postgres via the server-only secret key.
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { NewsRow, OrderRow, PortfolioRow, SignalRow, SourceRow, Store, TradeRow } from "./store.ts";

const ok = <T>(r: { data: T | null; error: { message: string } | null }, what: string): T => {
  if (r.error) throw new Error(`${what}: ${r.error.message}`);
  return r.data as T;
};

export class SupabaseStore implements Store {
  db: SupabaseClient;
  constructor(env = process.env) {
    this.db = createClient(env.SUPABASE_URL!, env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false, autoRefreshToken: false }, global: { fetch: (u, i) => fetch(u, { ...i, cache: "no-store" }) } });
  }
  async signals(session: string, decision?: string) {
    let q = this.db.from("signals").select("*").eq("session_date", session).order("total", { ascending: false });
    if (decision) q = q.eq("decision", decision);
    return ok(await q, "signals") as SignalRow[];
  }
  async updateSignal(id: string, patch: Partial<SignalRow>) { ok(await this.db.from("signals").update(patch).eq("id", id), "updateSignal"); }
  async insertSignal(s: Omit<SignalRow, "id"> & { id?: string }) { return ok(await this.db.from("signals").insert(s).select().single(), "insertSignal") as SignalRow; }
  async insertTrade(t: Omit<TradeRow, "id" | "learned"> & { id?: string }) { return ok(await this.db.from("trades").insert(t).select().single(), "insertTrade") as TradeRow; }
  async updateTrade(id: string, patch: Partial<TradeRow>) { ok(await this.db.from("trades").update(patch).eq("id", id), "updateTrade"); }
  async trades(status?: TradeRow["status"]) { let q = this.db.from("trades").select("*"); if (status) q = q.eq("status", status); return ok(await q, "trades") as TradeRow[]; }
  async orderByClientId(c: string) { return ok(await this.db.from("orders").select("*").eq("client_order_id", c).maybeSingle(), "orderByClientId") as OrderRow | null; }
  async insertOrder(o: Omit<OrderRow, "id">) { return ok(await this.db.from("orders").insert(o).select().single(), "insertOrder") as OrderRow; }
  async updateOrder(c: string, patch: Partial<OrderRow>) { ok(await this.db.from("orders").update({ ...patch, updated_at: new Date().toISOString() }).eq("client_order_id", c), "updateOrder"); }
  async orders(f: { tradeId?: string; side?: "buy" | "sell"; openOnly?: boolean } = {}) {
    let q = this.db.from("orders").select("*");
    if (f.tradeId) q = q.eq("trade_id", f.tradeId);
    if (f.side) q = q.eq("side", f.side);
    if (f.openOnly) q = q.not("status", "in", "(filled,canceled,rejected,expired)");
    return ok(await q, "orders") as OrderRow[];
  }
  async source(name: string) { return ok(await this.db.from("sources").select("*").eq("name", name).maybeSingle(), "source") as SourceRow | null; }
  async updateSource(name: string, patch: Partial<SourceRow>) { ok(await this.db.from("sources").update(patch).eq("name", name), "updateSource"); }
  async activeSources() { return ok(await this.db.from("sources").select("*").eq("active", true), "activeSources") as SourceRow[]; }
  async portfolio(d: string) { return ok(await this.db.from("portfolio_daily").select("*").eq("session_date", d).maybeSingle(), "portfolio") as PortfolioRow | null; }
  async latestPortfolioBefore(d: string) { return ok(await this.db.from("portfolio_daily").select("*").lt("session_date", d).order("session_date", { ascending: false }).limit(1).maybeSingle(), "latestPortfolioBefore") as PortfolioRow | null; }
  async upsertPortfolio(p: PortfolioRow) { ok(await this.db.from("portfolio_daily").upsert({ ...p, updated_at: new Date().toISOString() }), "upsertPortfolio"); }
  async costForSession(session: string) {
    // llm_usage rows for the IST calendar day that overlaps the US session evening.
    const start = new Date(`${session}T00:00:00Z`).toISOString(); const end = new Date(new Date(`${session}T00:00:00Z`).getTime() + 36 * 3600e3).toISOString();
    const rows = ok(await this.db.from("llm_usage").select("estimated_cost").gte("at", start).lt("at", end), "costForSession") as { estimated_cost: number }[];
    return Math.round(rows.reduce((a, r) => a + Number(r.estimated_cost), 0) * 100) / 100;
  }
  async audit(job: string, action: string, detail?: unknown) { await this.db.from("audit_log").insert({ job, action, detail: detail ?? null }); }
  async raiseAlert(kind: string, message: string) {
    const open = await this.db.from("alerts").select("id").eq("kind", kind).is("cleared_at", null).limit(1);
    if (!open.data?.length) await this.db.from("alerts").insert({ kind, message });
  }
  async getSetting<T>(key: string) { const r = await this.db.from("settings").select("value").eq("key", key).maybeSingle(); return (r.data?.value as T) ?? null; }
  async setSetting(key: string, value: unknown) { if (value === null || value === undefined) { ok(await this.db.from("settings").delete().eq("key", key), "clearSetting"); return; } ok(await this.db.from("settings").upsert({ key, value, updated_at: new Date().toISOString() }), "setSetting"); }
  async logLlm(row: { key_label: string; model: string; purpose: string; input_tokens: number; output_tokens: number; estimated_cost: number }) { await this.db.from("llm_usage").insert(row); }
  async purgeNews() { const r = ok(await this.db.from("news_items").delete().not("id", "is", null).select("id"), "purgeNews") as unknown[]; return r.length; }
  async insertNews(items: NewsRow[]) { if (!items.length) return []; return ok(await this.db.from("news_items").upsert(items, { onConflict: "url", ignoreDuplicates: true }).select(), "insertNews") as NewsRow[]; }
  async logEmail(e: { kind: string; recipients: string; subject: string; body: string; gmail_id: string | null; status: string; sent_at?: string }) { await this.db.from("emails_sent").insert(e); }
  async lastEmail(kind: string) { const r = await this.db.from("emails_sent").select("sent_at").eq("kind", kind).eq("status", "sent").order("sent_at", { ascending: false }).limit(1).maybeSingle(); return (r.data as { sent_at: string } | null) ?? null; }
  async inboxSeen(id: string) { const r = await this.db.from("inbox_messages").select("id").eq("gmail_id", id).maybeSingle(); return !!r.data; }
  async insertInbox(r: { gmail_id: string; thread_id: string | null; received_at: string | null; classification: string | null; reply_id: string | null }) { ok(await this.db.from("inbox_messages").insert({ ...r, handled_at: new Date().toISOString() }), "insertInbox"); }
  async clearAlert(kind: string) { await this.db.from("alerts").update({ cleared_at: new Date().toISOString() }).eq("kind", kind).is("cleared_at", null); }
  async newsItems() { return ok(await this.db.from("news_items").select("*"), "newsItems") as NewsRow[]; }
  async updateNews(id: string, patch: Partial<NewsRow>) { ok(await this.db.from("news_items").update(patch).eq("id", id), "updateNews"); }
  /** Lock via the unique partial index on job_runs (job) where status = 'running'. A stale lock older than 7 minutes (a function is capped at 5) is released. */
  async lock(job: string, session?: string) {
    await this.db.from("job_runs").update({ status: "failed", error: "stale lock released", ended_at: new Date().toISOString() }).eq("job", job).eq("status", "running").lt("started_at", new Date(Date.now() - 7 * 60e3).toISOString());
    const r = await this.db.from("job_runs").insert({ job, session_date: session ?? null, status: "running" }).select("id").single();
    if (r.error) return null; // another copy is running (unique index violation)
    const id = r.data.id as string;
    return async (status: "done" | "failed" | "skipped", error?: string) => { await this.db.from("job_runs").update({ status, error: error ?? null, ended_at: new Date().toISOString() }).eq("id", id); };
  }
}
