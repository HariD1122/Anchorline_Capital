import { after, NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { JOBS, runJob, isDue, type JobName } from "@/lib/dispatch";
import { buildRuntime } from "@/lib/runtime";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

function authorised(req: Request): boolean {
  const want = process.env.CRON_SECRET ?? ""; const got = req.headers.get("x-cron-secret") ?? "";
  if (!want || want.length !== got.length) return false;
  return timingSafeEqual(Buffer.from(want), Buffer.from(got));
}

async function handle(req: Request, ctx: { params: Promise<{ job: string }> }) {
  if (!authorised(req)) return NextResponse.json({ error: "unauthorised" }, { status: 401 }); // every job route refuses calls without the secret
  const { job } = await ctx.params;
  if (!(JOBS as readonly string[]).includes(job)) return NextResponse.json({ error: "unknown job" }, { status: 404 });
  const force = new URL(req.url).searchParams.get("force") === "1";
  const now = new Date();
  try {
    const rt = await buildRuntime(now);
    if (!force && !isDue(job as JobName, now, rt.cal)) return NextResponse.json({ job, ran: false, skipped: "not due" });
    // Respond at once; the job keeps running until it finishes (up to maxDuration). Results land in job_runs and audit_log.
    after(async () => { try { await runJob(job as JobName, rt, now, force); } catch (e) { await rt.store.audit(job, "unhandled error", { error: String(e).slice(0, 300) }); } });
    return NextResponse.json({ job, accepted: true }, { status: 202 });
  } catch (e) {
    return NextResponse.json({ job, error: e instanceof Error ? e.message : String(e) }, { status: 500 });
  }
}

export const GET = handle;
export const POST = handle;
