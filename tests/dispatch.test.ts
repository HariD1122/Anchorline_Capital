import { test } from "node:test";
import assert from "node:assert/strict";
import { FakeBroker } from "../lib/broker.ts";
import { MemoryStore } from "../lib/store.ts";
import { FakeMail } from "../lib/mail.ts";
import { isDue, runJob, type Runtime } from "../lib/dispatch.ts";
import type { CalDay } from "../lib/time.ts";

const d = (date: string, close = "16:00"): CalDay => ({ date, open: "09:30", close });
const cal: CalDay[] = [d("2026-12-16"), d("2026-12-17"), d("2026-12-18"), d("2026-12-21"), d("2026-12-24", "13:00"), d("2027-03-15")];
const at = (s: string) => new Date(s);

test("scheduler gate: each job is due at its moment in winter and moves with US daylight saving", () => {
  assert.equal(isDue("pipeline", at("2026-12-16T12:30:00Z"), cal), true);
  assert.equal(isDue("pipeline", at("2026-12-16T11:30:00Z"), cal), false); // the summer-time copy of the cron entry does nothing in winter
  assert.equal(isDue("pipeline", at("2026-12-16T13:00:00Z"), cal), true); // retry window for resuming a long run
  assert.equal(isDue("pipeline", at("2026-12-16T13:40:00Z"), cal), false);
  assert.equal(isDue("report", at("2026-12-16T13:30:00Z"), cal), true);
  assert.equal(isDue("orders", at("2026-12-16T14:45:00Z"), cal), true);
  assert.equal(isDue("closeout", at("2026-12-16T21:30:00Z"), cal), true);
  assert.equal(isDue("pipeline", at("2027-03-15T11:30:00Z"), cal, { ignorePilotWindow: true }), true); // summer: open is 13:30 UTC (7:00 pm IST)
  assert.equal(isDue("pipeline", at("2027-03-15T12:30:00Z"), cal, { ignorePilotWindow: true }), false);
  assert.equal(isDue("orders", at("2027-03-15T13:45:00Z"), cal, { ignorePilotWindow: true }), true);
});

test("scheduler gate: monitor runs only while the market is open; exits at 1:30 am IST, or 11:00 pm IST on an early close", () => {
  assert.equal(isDue("monitor", at("2026-12-16T14:30:00Z"), cal), false);
  assert.equal(isDue("monitor", at("2026-12-16T14:45:00Z"), cal), true);
  assert.equal(isDue("monitor", at("2026-12-16T20:45:00Z"), cal), true);
  assert.equal(isDue("monitor", at("2026-12-16T21:30:00Z"), cal), false);
  assert.equal(isDue("exits", at("2026-12-16T19:30:00Z"), cal), false);
  assert.equal(isDue("exits", at("2026-12-16T20:00:00Z"), cal), true);
  assert.equal(isDue("exits", at("2026-12-24T17:00:00Z"), cal), false);
  assert.equal(isDue("exits", at("2026-12-24T17:30:00Z"), cal), true); // 11:00 pm IST
  assert.equal(isDue("inbox", at("2026-12-20T03:00:00Z"), cal), true); // every day, weekends included
});

// ---------------------------------------------------------------- one full simulated trading day through the real dispatcher
const gem = (obj: unknown) => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(obj) }] } }], usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 60 } }), { status: 200 });
const sleep = async () => {};

test("end-to-end dry run: purge to close-out on a fake broker and simulated clock; every job runs in order and every step is logged", async () => {
  const store = new MemoryStore(); const broker = new FakeBroker(100_000, cal); const mail = new FakeMail();
  store.sourcesList.push({ name: "PR Newswire", kind: "Press releases", feed_url: "https://feeds.test/pr", active: true, trust: 0.7, wins: 0, losses: 0 });
  broker.setPrice("ORBX", 41.2);
  const published = new Date("2026-12-16T09:30:00Z").toUTCString();
  const rss = `<rss><channel><item><title>Orbix Health wins FDA approval</title><link>https://pr.test/orbx</link><pubDate>${published}</pubDate><description>The FDA approved Orbix's lead drug on Tuesday.</description></item></channel></rss>`;
  const fetchFn = (async (u: string, init?: RequestInit) => {
    if (u.includes("generativelanguage")) {
      const p = JSON.parse(init!.body as string).contents[0].parts[0].text as string;
      if (p.includes("daily email")) return gem({ intro: "One new buy is planned and earlier trades are updated below.", why: [{ ticker: "ORBX", sentence: "The regulator approved its lead drug." }] });
      return gem({ items: [{ id: 1, ticker: "ORBX", company: "Orbix Health", event_type: "FDA approval", direction: "positive", about_fundamentals: true, tone_positive: true, earnings: null, size: "large", is_rehash: false, summary: "The FDA approved Orbix's lead drug.", proof_sentence: "The FDA approved Orbix's lead drug on Tuesday." }] });
    }
    return new Response(u === "https://feeds.test/pr" ? rss : "ok", { status: 200 });
  }) as unknown as typeof fetch;
  const rt: Runtime = { store, broker, mail, cal, fetchFn, gapMs: 0, sleep, env: { GEMINI_API_KEY_2: "k2", GEMINI_API_KEY_3: "k3", REPORT_TO: "squad@test.example", REPORT_BCC: "owner@test.example", KARTHIK_ADDRESS: "squad@test.example", GMAIL_SENDER: "system@test.example" },
    market: { stats: async () => ({ avgDollarVolume: 50e6, volumeRatio: 3.1, gapPct: 0.01, lastClose: 41.2 }) } };

  const step = async (job: Parameters<typeof runJob>[0], iso: string) => { const r = await runJob(job, rt, at(iso)); assert.equal(r.error, undefined, `${job} at ${iso}`); return r; };
  await step("inbox", "2026-12-16T12:00:00Z");
  const p = await step("pipeline", "2026-12-16T12:30:00Z"); assert.equal(p.ran, true); assert.deepEqual((p.result as { shortlist: string[] }).shortlist, ["ORBX"]);
  await step("report", "2026-12-16T13:30:00Z"); assert.equal(mail.sent.length, 1); assert.ok(mail.sent[0].text.includes("ORBX") && mail.sent[0].text.includes("https://pr.test/orbx"));
  await step("orders", "2026-12-16T14:45:00Z"); assert.equal(broker.orders.length, 1);
  broker.tick("2026-12-16T15:00:00Z");
  await step("monitor", "2026-12-16T15:00:00Z");
  assert.equal(store.tradesList[0].status, "open"); assert.equal((await store.portfolio("2026-12-16"))!.completed_trades, 0);
  await step("monitor", "2026-12-16T15:45:00Z"); // after 9:15 pm IST: nothing left to cancel
  assert.equal((await runJob("exits", rt, at("2026-12-16T20:00:00Z"))).ran, true); assert.equal(broker.orders.filter((o) => o.side === "sell").length, 0); // day 1: no exit
  await step("closeout", "2026-12-16T21:30:00Z"); assert.ok(await store.portfolio("2026-12-16"));
  // day 3 (Fri 18 Dec): exit at 1:30 am IST, close-out at 3:00 am IST
  broker.setPrice("ORBX", 43);
  await step("exits", "2026-12-18T20:00:00Z"); broker.tick("2026-12-18T20:05:00Z");
  await step("closeout", "2026-12-18T21:30:00Z");
  const t = store.tradesList[0]; assert.equal(t.status, "closed"); assert.equal(t.sell_date, "2026-12-18"); assert.ok((t.pnl ?? 0) > 0);
  assert.equal(store.sourcesList[0].trust, 0.75);
  assert.equal(store.signalsList[0].c1, null); assert.equal(store.signalsList[0].total, 77);
  assert.equal((await store.portfolio("2026-12-18"))!.completed_trades, 1);
  assert.ok(store.llm.length >= 2, "token use logged for the daily cost");
  const logged = new Set(store.auditLog.map((a) => a.job)); for (const j of ["pipeline", "orders", "monitor", "exits", "closeout", "report"]) assert.ok(logged.has(j), j + " logged");
  assert.ok(store.runs.every((r) => r.status === "done"));
  // a call that is not due does nothing
  assert.equal((await runJob("pipeline", rt, at("2026-12-16T15:00:00Z"))).skipped, "not due");
});

test("pilot window: no job runs before 16 Dec; no new plans or buys after 30 Dec; exits still run after", () => {
  const c: CalDay[] = [d("2026-12-15"), d("2026-12-16"), d("2026-12-31"), d("2027-01-04")];
  for (const j of ["pipeline", "report", "orders", "monitor", "exits", "closeout"] as const) assert.equal(isDue(j, at("2026-12-15T14:45:00Z"), c), false, j);
  assert.equal(isDue("pipeline", at("2026-12-31T12:30:00Z"), c), false);
  assert.equal(isDue("orders", at("2026-12-31T14:45:00Z"), c), false);
  assert.equal(isDue("exits", at("2026-12-31T20:00:00Z"), c), true);
  assert.equal(isDue("closeout", at("2026-12-31T21:30:00Z"), c), true);
});
