import { serverDb } from "./db.ts";
import type { MonthlyIO } from "./jobs/monthly.ts";

const range = (month: string) => { const [y, m] = month.split("-").map(Number); const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`; return { from: `${month}-01`, to: `${next}-01` }; };

export function supabaseMonthlyIO(): MonthlyIO {
  const db = serverDb(); const BUCKET = "monthly-reports";
  const ok = <T extends { error: { message: string } | null }>(r: T, what: string): T => { if (r.error) throw new Error(`${what}: ${r.error.message}`); return r; };
  return {
    async closedTrades(month) { const r = ok(await db.from("trades").select("ticker, company, buy_date, sell_date, score, buy_price, sell_price").eq("status", "closed").eq("month", month).order("sell_date"), "trades"); return (r.data ?? []) as never; },
    async reportRecorded(month) { const r = ok(await db.from("monthly_reports").select("month").eq("month", month).maybeSingle(), "monthly_reports"); return !!r.data; },
    async upload(path, bytes) { ok(await db.storage.from(BUCKET).upload(path, bytes, { contentType: "application/pdf", upsert: false }), "upload"); },
    async download(path) { const r = await db.storage.from(BUCKET).download(path); return r.error || !r.data ? null : new Uint8Array(await r.data.arrayBuffer()); },
    async recordReport(month, path) { ok(await db.from("monthly_reports").insert({ month, storage_path: `${BUCKET}/${path}` }), "record"); },
    async clearMonth(month) {
      const { from, to } = range(month); const n: Record<string, number> = {};
      const del = async (table: string, col: string, extra?: (q: any) => any) => { // eslint-disable-line @typescript-eslint/no-explicit-any
        let q = db.from(table).delete({ count: "exact" }).gte(col, from).lt(col, to); if (extra) q = extra(q);
        n[table] = ok(await q, table).count ?? 0; };
      const open = ok(await db.from("trades").select("id").eq("status", "open"), "open trades").data?.map((t) => t.id) ?? []; // positions still open are never cleared
      await del("orders", "created_at", open.length ? (q) => q.not("trade_id", "in", `(${open.join(",")})`) : undefined);
      n.trades = ok(await db.from("trades").delete({ count: "exact" }).eq("month", month).neq("status", "open"), "trades").count ?? 0;
      await del("signals", "session_date"); await del("portfolio_daily", "session_date"); await del("emails_sent", "sent_at"); await del("inbox_messages", "handled_at");
      await del("llm_usage", "at"); await del("job_runs", "started_at", (q) => q.neq("status", "running")); await del("audit_log", "at");
      await del("alerts", "raised_at", (q) => q.not("cleared_at", "is", null)); // alerts still active stay visible
      return n;
    },
    async audit(action, detail) { await db.from("audit_log").insert({ job: "monthly", action, detail }); },
    async raiseAlert(kind, message) { await db.from("alerts").insert({ kind, message }); },
  };
}
