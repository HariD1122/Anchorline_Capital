// Shifted-schedule dry run: replays every minute from 15 Dec 2026 to 6 Jan 2027 through the live pg_cron
// schedules and the app's isDue gate, on the real Alpaca calendar, and prints when each job would actually run (IST).
import { AlpacaBroker } from "../lib/broker.ts";
import { isDue, type JobName } from "../lib/dispatch.ts";

const CRON: [JobName, string][] = [
  ["inbox", "*/5 * * * *"], ["pipeline", "*/10 11-13 * * 1-5"], ["report", "30 12,13 * * 1-5"], ["orders", "45 13,14 * * 1-5"],
  ["monitor", "*/15 13-21 * * 1-5"], ["exits", "0 19,20 * * 1-5"], ["exits", "30 16,17 * * 1-5"], ["closeout", "30 17,18,20,21 * * 1-5"],
  ["monthly", "30 22,23 4 * *"], ["monthly", "0,30 0-3 5 * *"],
];
const field = (f: string, v: number) => f.split(",").some((p) => {
  const [r, step] = p.split("/"); const s = Number(step ?? 1);
  if (r === "*") return v % s === 0;
  const [a, b] = r.split("-").map(Number); return v >= a && v <= (b ?? a) && (v - a) % s === 0;
});
const fires = (c: string, t: Date) => { const [mi, h, dom, mon, dow] = c.split(" "); return field(mi, t.getUTCMinutes()) && field(h, t.getUTCHours()) && field(dom, t.getUTCDate()) && field(mon, t.getUTCMonth() + 1) && field(dow, t.getUTCDay()); };
const ist = (t: Date) => t.toLocaleString("en-GB", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "numeric", minute: "2-digit", hour12: true });

const cal = await new AlpacaBroker().getCalendar("2026-11-20", "2027-02-15");
const runs = new Map<string, string[]>(); // job -> IST times it would run
for (let t = new Date("2026-12-15T00:00:00Z"); t < new Date("2027-01-06T00:00:00Z"); t = new Date(t.getTime() + 60000)) {
  for (const [job, c] of CRON) if (job !== "inbox" && fires(c, t) && isDue(job, t, cal)) { const k = job; runs.set(k, [...(runs.get(k) ?? []), ist(t)]); }
}
const trading = cal.filter((d) => d.date >= "2026-12-16" && d.date <= "2027-01-05");
console.log("Trading days:", trading.map((d) => `${d.date}${d.close !== "16:00" ? ` (closes ${d.close})` : ""}`).join(", "));
for (const [job, times] of runs) console.log(`\n${job} — ${times.length} due firings:\n  ${times.join("\n  ")}`);
