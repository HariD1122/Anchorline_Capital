import { NextResponse } from "next/server";
import { NO_STORE, publicDb } from "@/lib/db";
export const dynamic = "force-dynamic";

export async function GET() {
  const db = publicDb();
  const q = async (view: string, order?: string, asc = true, limit?: number) => {
    let r = db.from(view).select("*"); if (order) r = r.order(order, { ascending: asc }); if (limit) r = r.limit(limit);
    const { data, error } = await r; if (error) throw new Error(`${view}: ${error.message}`); return data ?? [];
  };
  try {
    const [latest, history, family, open, breakdown, trades, emails, alerts, news, sources, key] = await Promise.all([
      q("v_portfolio_latest"), q("v_portfolio_history", "session_date"), q("v_family_share", "session_date"), q("v_open_positions"), q("v_open_breakdown"),
      q("v_trade_log", "trade_date", false), q("v_email_log", "sent_at", false, 50), q("v_active_alerts", "raised_at", false), q("v_news_cards", "session_date", false, 40), q("v_sources", "name"), q("v_active_key"),
    ]);
    return NextResponse.json({ latest: latest[0] ?? null, history, family, open, breakdown, trades, emails, alerts, news, sources, activeKey: (key[0] as { key_label?: string } | undefined)?.key_label ?? "Key 2", recipients: { to: "REPORT_TO", note: "set in Vercel" }, asOf: new Date().toISOString() }, { headers: NO_STORE });
  } catch (e) { return NextResponse.json({ error: e instanceof Error ? e.message : "failed" }, { status: 500, headers: NO_STORE }); }
}
