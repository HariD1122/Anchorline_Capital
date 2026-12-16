// Decides whether a scheduled call is actually due, and runs the job under the lock.
// pg_cron fires at fixed UTC times; because the US session moves against UTC when daylight saving
// changes, the schedule lists both UTC variants and this gate runs the job only at the right moment.
import { PILOT } from "../config/pilot.ts";
import type { Broker } from "./broker.ts";
import { runLocked, runOrders, cancelUnfilled, runMonitor, runExits, runCloseOut, type Ctx } from "./jobs/trading.ts";
import { runPipeline, type MarketData, type PipelineCtx } from "./jobs/pipeline.ts";
import { runReport } from "./jobs/report.ts";
import { runInbox } from "./jobs/inbox.ts";
import type { Mail } from "./mail.ts";
import { monthlyDue, runMonthly, type MonthlyIO } from "./jobs/monthly.ts";
import type { Store } from "./store.ts";
import { findDay, sessionDate, sessionSchedule, type CalDay } from "./time.ts";

export const JOBS = ["inbox", "pipeline", "report", "orders", "monitor", "exits", "closeout", "monthly"] as const;
export type JobName = (typeof JOBS)[number];

export interface Runtime { store: Store; broker: Broker; mail: Mail; market: MarketData; edgar?: PipelineCtx["edgar"]; cal: CalDay[]; env?: Record<string, string | undefined>; monthlyIO?: MonthlyIO; fetchFn?: typeof fetch; gapMs?: number; sleep?: (ms: number) => Promise<void> }

const WINDOW_MIN = 25;
const within = (now: Date, from: Date, minutes: number) => now >= from && now.getTime() <= from.getTime() + minutes * 60000;

/** True when `job` should run at `now`. Closed days are decided inside the job (and logged there). */
export function isDue(job: JobName, now: Date, cal: CalDay[], opts: { ignorePilotWindow?: boolean } = {}): boolean {
  if (job === "inbox") return true;
  const session = sessionDate(now);
  // Nothing trades or emails before the pilot starts; no new buys or plans after it ends (exits and close-out still finish open positions).
  if (!opts.ignorePilotWindow) {
    if (job !== "monthly" && session < PILOT.pilotStart) return false;
    if ((job === "pipeline" || job === "orders") && session > PILOT.pilotEnd) return false;
  }
  if (job === "monthly") return monthlyDue(now);
  const day = findDay(cal, sessionDate(now));
  if (!day) return true; // not a trading day: let the job run so it logs "market closed" (the report sends no email)
  const s = sessionSchedule(day);
  switch (job) {
    case "pipeline": return within(now, s.sourcing, 55); // re-fired every 10 min until complete; a finished run skips at once
    case "report": return within(now, s.report, WINDOW_MIN);
    case "orders": return within(now, s.orders, WINDOW_MIN);
    case "monitor": return now >= s.firstMonitor && now <= new Date(s.lastMonitor.getTime() + 10 * 60000);
    case "exits": return now >= s.exits && now < s.close; // run by the exit moment (11:00 pm IST on an early close)
    case "closeout": return within(now, s.closeOut, WINDOW_MIN * 2);
    default: return false;
  }
}

export async function runJob(job: JobName, rt: Runtime, now: Date, force = false): Promise<{ ran: boolean; skipped?: string; error?: string; result?: unknown }> {
  if (!force && !isDue(job, now, rt.cal)) return { ran: false, skipped: "not due" };
  const session = sessionDate(now);
  const ctx: Ctx = { store: rt.store, broker: rt.broker, now, cal: rt.cal, market: rt.market };
  const out = await runLocked(rt.store, job, session, async () => {
    switch (job) {
      case "inbox": return runInbox({ store: rt.store, mail: rt.mail, now, env: rt.env, fetchFn: rt.fetchFn, gem: { minGapMs: rt.gapMs, sleep: rt.sleep } });
      case "pipeline": return runPipeline({ store: rt.store, broker: rt.broker, market: rt.market, edgar: rt.edgar, now, cal: rt.cal, env: rt.env, fetchFn: rt.fetchFn, gapMs: rt.gapMs, sleep: rt.sleep });
      case "report": return runReport({ store: rt.store, mail: rt.mail, now, cal: rt.cal, env: rt.env, fetchFn: rt.fetchFn, gem: { minGapMs: rt.gapMs, sleep: rt.sleep } });
      case "orders": return runOrders(ctx);
      case "monitor": {
        const day = findDay(rt.cal, session);
        if (day && now >= sessionSchedule(day).cancelUnfilled) await cancelUnfilled(ctx); // unfilled buys are cancelled at 9:15 pm IST
        return runMonitor(ctx);
      }
      case "exits": return runExits(ctx);
      case "closeout": return runCloseOut(ctx);
      case "monthly": if (!rt.monthlyIO) throw new Error("monthly storage is not configured"); return runMonthly(rt.monthlyIO, now);
    }
  });
  return { ran: out.ran, error: out.error, result: out.result, skipped: out.ran ? undefined : "another copy is still running" };
}
