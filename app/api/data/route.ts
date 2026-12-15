import { NextResponse } from "next/server";
import { NO_STORE, publicDb, serverDb } from "@/lib/db";
export const dynamic = "force-dynamic";

// Dashboard data. Tables are read through the read-only views with the publishable key.
// The pipeline progress counters below are aggregates only (no article text), read server-side.
async function runProgress() {
  const db = serverDb();
  const [total, extracted, run] = await Promise.all([
    db.from("news_items").select("id", { count: "exact", head: true }),
    db.from("news_items").select("id", { count: "exact", head: true }).not("extraction", "is", null),
    db.from("job_runs").select("status, started_at, ended_at").eq("job", "pipeline").order("started_at", { ascending: false }).limit(1),
  ]);
  const r = run.data?.[0] as { status: string; started_at: string; ended_at: string | null } | undefined;
  return { itemsRead: total.count ?? 0, extracted: extracted.count ?? 0, status: r?.status ?? "idle", startedAt: r?.started_at ?? null, endedAt: r?.ended_at ?? null };
}

export async function GET() {
  const db = publicDb();
  const q = async (view: string, order?: string, asc = true, limit?: number) => {
    let r = db.from(view).select("*"); if (order) r = r.order(order, { ascending: asc }); if (limit) r = r.limit(limit);
    const { data, error } = await r; if (error) throw new Error(`${view}: ${error.message}`); return data ?? [];
  };
  try {
    const [latest, history, family, open, breakdown, trades, emails, alerts, news, sources, key, run] = await Promise.all([
      q("v_portfolio_latest"), q("v_portfolio_history", "session_date"), q("v_family_share", "session_date"), q("v_open_positions"), q("v_open_breakdown"),
      q("v_trade_log", "trade_date", false), q("v_email_log", "sent_at", false, 50), q("v_active_alerts", "raised_at", false), q("v_news_cards", "total", false, 60), q("v_sources", "name"), q("v_active_key"), runProgress(),
    ]);
    return NextResponse.json({ latest: latest[0] ?? null, history, family, open, breakdown, trades, emails, alerts, news, sources, run, activeKey: (key[0] as { key_label?: string } | undefined)?.key_label ?? "Key 2", asOf: new Date().toISOString() }, { headers: NO_STORE });
  } catch (e) { return NextResponse.json({ error: e instanceof Error ? e.message : "failed" }, { status: 500, headers: NO_STORE }); }
}
