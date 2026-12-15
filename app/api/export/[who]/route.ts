import { NextResponse } from "next/server";
import { NO_STORE, serverDb } from "@/lib/db";
import { buildTradesPdf } from "@/lib/pdf";
export const dynamic = "force-dynamic";

// Six fields per trade only (see lib/pdf.ts). ?month=YYYY-MM picks one month still in the database; without it, all completed trades.
export async function GET(req: Request, ctx: { params: Promise<{ who: string }> }) {
  const { who } = await ctx.params;
  if (who !== "karthik" && who !== "anand") return NextResponse.json({ error: "unknown export" }, { status: 404, headers: NO_STORE });
  const month = new URL(req.url).searchParams.get("month");
  if (month && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return NextResponse.json({ error: "month must look like 2026-12" }, { status: 400, headers: NO_STORE });
  let q = serverDb().from("trades").select("ticker, company, buy_date, sell_date, score, buy_price, sell_price").eq("status", "closed").order("sell_date", { ascending: true });
  if (month) q = q.eq("month", month);
  const { data, error } = await q;
  if (error) return NextResponse.json({ error: error.message }, { status: 500, headers: NO_STORE });
  const pdf = await buildTradesPdf((data ?? []) as never, `Anchorline Capital - completed trades${month ? `, ${month}` : ""} (paper account)`);
  return new NextResponse(Buffer.from(pdf), { headers: { ...NO_STORE, "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="anchorline-${who}-trades${month ? "-" + month : ""}.pdf"` } });
}
