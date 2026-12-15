import { PDFDocument, StandardFonts, rgb } from "pdf-lib";

export interface PdfTrade { ticker: string; company: string | null; buy_date: string | null; sell_date: string | null; score: number | null; buy_price: number | null; sell_price: number | null }

/** Exactly six fields per trade: trade name (ticker and company), buy date, sell date, score, buy price, sell price. No sources, no links. */
export async function buildTradesPdf(trades: PdfTrade[], title: string): Promise<Uint8Array> {
  const rows = trades.map((t) => [t.company ? `${t.ticker} (${t.company})` : t.ticker, t.buy_date ?? "", t.sell_date ?? "", String(t.score ?? ""), t.buy_price != null ? `$${Number(t.buy_price).toFixed(2)}` : "", t.sell_price != null ? `$${Number(t.sell_price).toFixed(2)}` : ""]);
  const pdf = await PDFDocument.create(); const font = await pdf.embedFont(StandardFonts.Helvetica); const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const head = ["Trade", "Buy date", "Sell date", "Score", "Buy price", "Sell price"]; const x = [40, 230, 300, 370, 420, 490];
  let page = pdf.addPage([595, 842]); let y = 800;
  const header = () => { head.forEach((h, i) => page.drawText(h, { x: x[i], y, size: 9, font: bold })); y -= 16; };
  page.drawText(title, { x: 40, y, size: 14, font: bold }); y -= 30; header();
  if (!rows.length) page.drawText("No completed trades.", { x: 40, y, size: 10, font, color: rgb(0.3, 0.3, 0.3) });
  for (const r of rows) {
    if (y < 50) { page = pdf.addPage([595, 842]); y = 800; header(); }
    r.forEach((c, i) => page.drawText(c.slice(0, i === 0 ? 34 : 14), { x: x[i], y, size: 9, font })); y -= 14;
  }
  return pdf.save();
}
