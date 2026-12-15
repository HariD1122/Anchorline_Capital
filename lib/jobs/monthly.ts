// Monthly PDF-and-clear (5th, 4:00 am IST). Saves last month's PDF to Storage, reads it back, and only then
// deletes that month's rows from every "Monthly clear" table. If the save fails, nothing is deleted.
import type { PdfTrade } from "../pdf.ts";
import { buildTradesPdf } from "../pdf.ts";

export interface MonthlyIO {
  closedTrades(month: string): Promise<PdfTrade[]>;
  reportRecorded(month: string): Promise<boolean>;
  upload(path: string, bytes: Uint8Array): Promise<void>;
  download(path: string): Promise<Uint8Array | null>;
  recordReport(month: string, path: string): Promise<void>;
  clearMonth(month: string): Promise<Record<string, number>>;
  audit(action: string, detail?: unknown): Promise<void>;
  raiseAlert(kind: string, message: string): Promise<void>;
}

const IST_MS = 5.5 * 3600e3;
export const istParts = (now: Date) => { const d = new Date(now.getTime() + IST_MS); return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, day: d.getUTCDate(), hour: d.getUTCHours() }; };
export const previousMonth = (now: Date) => { const { y, m } = istParts(now); return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`; };
export const monthlyDue = (now: Date) => { const p = istParts(now); return p.day === 5 && p.hour >= 4; };

export async function runMonthly(io: MonthlyIO, now: Date, monthOverride?: string) {
  const month = monthOverride ?? previousMonth(now); const path = `${month}.pdf`;
  let saved = await io.reportRecorded(month);
  if (!saved) { // never overwrite a saved report: a later run on an already-cleared month would write an empty PDF
    try {
      const bytes = await buildTradesPdf(await io.closedTrades(month), `Anchorline Capital - completed trades, ${month}`);
      await io.upload(path, bytes);
      const back = await io.download(path);
      if (!back || back.length !== bytes.length || Buffer.compare(Buffer.from(back), Buffer.from(bytes)) !== 0) throw new Error("read-back does not match what was saved");
      await io.recordReport(month, path); saved = true;
      await io.audit("monthly report saved", { month, path, bytes: bytes.length });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      await io.audit("monthly save FAILED: nothing deleted", { month, error: msg });
      await io.raiseAlert("monthly_save_failed", `The ${month} PDF could not be saved (${msg}). Nothing was deleted.`);
      return { month, saved: false, cleared: null };
    }
  }
  const cleared = await io.clearMonth(month);
  await io.audit("monthly clear done", { month, cleared });
  return { month, saved: true, cleared };
}
