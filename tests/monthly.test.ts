import { test } from "node:test";
import assert from "node:assert/strict";
import { monthlyDue, previousMonth, runMonthly, type MonthlyIO } from "../lib/jobs/monthly.ts";
import type { PdfTrade } from "../lib/pdf.ts";

function io(over: Partial<MonthlyIO> = {}) {
  const files = new Map<string, Uint8Array>(); const recorded = new Set<string>(); const log: string[] = []; const alerts: string[] = []; let cleared = 0;
  const trades: PdfTrade[] = [{ ticker: "ORBX", company: "Orbix Health", buy_date: "2026-12-16", sell_date: "2026-12-18", score: 78, buy_price: 41.2, sell_price: 43 }];
  const base: MonthlyIO = {
    closedTrades: async () => trades, reportRecorded: async (m) => recorded.has(m),
    upload: async (p, b) => { files.set(p, b); }, download: async (p) => files.get(p) ?? null,
    recordReport: async (m) => { recorded.add(m); }, clearMonth: async () => { cleared++; return { trades: 1 }; },
    audit: async (a) => { log.push(a); }, raiseAlert: async (k) => { alerts.push(k); },
  };
  return { io: { ...base, ...over }, files, recorded, log, alerts, cleared: () => cleared };
}

test("schedule: due only on the 5th from 4:00 am IST (the 4th at 22:30 UTC); previous month is chosen across year end", () => {
  assert.equal(monthlyDue(new Date("2027-01-04T22:30:00Z")), true);
  assert.equal(monthlyDue(new Date("2027-01-04T22:00:00Z")), false);
  assert.equal(monthlyDue(new Date("2027-01-06T01:00:00Z")), false);
  assert.equal(previousMonth(new Date("2027-01-04T22:30:00Z")), "2026-12");
  assert.equal(previousMonth(new Date("2027-02-04T22:30:00Z")), "2027-01");
});

test("monthly: saves a PDF, reads it back, records it, then clears the month", async () => {
  const w = io(); const r = await runMonthly(w.io, new Date("2027-01-04T22:30:00Z"));
  assert.equal(r.saved, true); assert.ok(w.files.has("2026-12.pdf")); assert.equal(Buffer.from(w.files.get("2026-12.pdf")!).subarray(0, 5).toString(), "%PDF-");
  assert.ok(w.recorded.has("2026-12")); assert.equal(w.cleared(), 1);
});

test("monthly: if the save fails, nothing is deleted, the error is logged and an alert raised", async () => {
  const w = io({ upload: async () => { throw new Error("storage down"); } });
  const r = await runMonthly(w.io, new Date("2027-01-04T22:30:00Z"));
  assert.equal(r.saved, false); assert.equal(w.cleared(), 0); assert.deepEqual(w.alerts, ["monthly_save_failed"]); assert.ok(w.log.some((l) => l.includes("FAILED")));
});

test("monthly: a read-back that does not match counts as a failed save", async () => {
  const w = io({ download: async () => new Uint8Array([1, 2, 3]) });
  const r = await runMonthly(w.io, new Date("2027-01-04T22:30:00Z")); assert.equal(r.saved, false); assert.equal(w.cleared(), 0); assert.equal(w.recorded.size, 0);
});

test("monthly: a rerun after a clear never overwrites the saved PDF with an empty one", async () => {
  const w = io(); await runMonthly(w.io, new Date("2027-01-04T22:30:00Z")); const first = w.files.get("2026-12.pdf")!;
  await runMonthly({ ...w.io, closedTrades: async () => [] }, new Date("2027-01-05T00:30:00Z"));
  assert.equal(w.files.get("2026-12.pdf"), first);
});

test("production runtime wires the monthly storage (the 5 Jan job has somewhere to save the PDF)", async () => {
  const src = (await import("node:fs")).readFileSync(new URL("../lib/runtime.ts", import.meta.url), "utf8");
  assert.match(src, /monthlyIO:\s*supabaseMonthlyIO\(\)/);
});
