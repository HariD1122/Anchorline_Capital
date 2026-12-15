import { NextResponse } from "next/server";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { NO_STORE, serverDb } from "@/lib/db";
export const dynamic = "force-dynamic";

// The PDF carries exactly six fields per trade: trade name, buy date, sell date, score, buy price, sell price.
export async function GET(_req: Request, ctx: { params: Promise<{ who: string }> }) {
  const { who } = await ctx.params;
  if (who !== "karthik" && who !== "anand") return NextResponse.json({ error: "unknown export" }, { status: 404, headers: NO_STORE });
  const { data, error } = await serverDb().from("trades").select("ticker, company, buy_date, sell_date, score, buy_price, sell_price").eq("status", "closed").order("sell_date", { ascending: true });
  if (error) return NextResponse.json({ error: error.message }, { status: 500, headers: NO_STORE });
  const rows = (data ?? []).map((t) => [t.company ? `${t.ticker} (${t.company})` : t.ticker, t.buy_date ?? "", t.sell_date ?? "", String(t.score ?? ""), t.buy_price != null ? `$${Number(t.buy_price).toFixed(2)}` : "", t.sell_price != null ? `$${Number(t.sell_price).toFixed(2)}` : ""]);
  const pdf = await PDFDocument.create(); const font = await pdf.embedFont(StandardFonts.Helvetica); const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const head = ["Trade", "Buy date", "Sell date", "Score", "Buy price", "Sell price"]; const x = [40, 230, 300, 370, 420, 490];
  let page = pdf.addPage([595, 842]); let y = 800;
  const header = () => { head.forEach((h, i) => page.drawText(h, { x: x[i], y, size: 9, font: bold })); y -= 16; };
  page.drawText("Anchorline Capital - completed trades (paper account)", { x: 40, y, size: 14, font: bold }); y -= 30; header();
  if (!rows.length) page.drawText("No completed trades yet.", { x: 40, y, size: 10, font, color: rgb(0.3, 0.3, 0.3) });
  for (const r of rows) {
    if (y < 50) { page = pdf.addPage([595, 842]); y = 800; header(); }
    r.forEach((c, i) => page.drawText(c.slice(0, i === 0 ? 34 : 14), { x: x[i], y, size: 9, font })); y -= 14;
  }
  return new NextResponse(Buffer.from(await pdf.save()), { headers: { ...NO_STORE, "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="anchorline-${who}-trades.pdf"` } });
}
