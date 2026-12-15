import { test } from "node:test";
import assert from "node:assert/strict";
import { unsupported, grounded } from "../lib/grounding.ts";
import { MemoryStore } from "../lib/store.ts";
import { FakeMail } from "../lib/mail.ts";
import { runReport } from "../lib/jobs/report.ts";
import { runInbox } from "../lib/jobs/inbox.ts";
import { extractBatch, cleanTicker } from "../lib/extract.ts";
import type { CalDay } from "../lib/time.ts";

const gem = (obj: unknown) => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(obj) }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 } }), { status: 200 });
const GEM = { minGapMs: 0, sleep: async () => {} };
const ENV = { GEMINI_API_KEY_2: "k2", GEMINI_API_KEY_3: "k3", REPORT_TO: "squad@test.example", REPORT_BCC: "", KARTHIK_ADDRESS: "squad@test.example", GMAIL_SENDER: "system@test.example" };
const cal: CalDay[] = [{ date: "2026-12-17", open: "09:30", close: "16:00" }];
const ARTICLE = "CNBC. Tesla shares rise as EU approves assisted driving. European Union member states voted to approve Tesla's driver-assist system on Tuesday.";

test("grounding: names and numbers from the source pass; invented ones are caught", () => {
  assert.ok(grounded("Tesla won approval for its driver-assist system from European regulators.", ARTICLE));
  assert.deepEqual(unsupported("Tesla won approval, and Pfizer joined the deal.", ARTICLE), ["Pfizer"]);
  assert.deepEqual(unsupported("Tesla shares rose 12% after the EU vote.", ARTICLE), ["12"]);
  assert.deepEqual(unsupported("Analysts at GSAM expect more.", ARTICLE), ["GSAM"]);
});

test("grounding: standard expansions of abbreviations in the source pass; new names, places and dates are still caught", () => {
  const cases: [string, string][] = [
    ["Ford filed a Form 8-K with the SEC.", "8-K - FORD MOTOR CO (0000037996) (Filer)"],
    ["GameStop extended the Chief Executive Officer's award deadline.", "Gamestop extends CEO performance award approval deadline"],
    ["The firm named Jared Kramer Senior Vice President.", "Robots & Pencils Appoints AWS Veteran Jared Kramer as SVP of Frontier Delivery"],
    ["U.S. lawmakers are investigating ConocoPhillips.", "ConocoPhillips and Other Major Oil Companies Under Investigation by US Lawmakers"],
    ["Altman and Brockman are lobbying in Washington.", "OpenAI's Altman, Brockman try to shape DC's AI regulation push"],
    ["Infrasense mapped streets in Malden, Massachusetts.", "Infrasense Completes Mapping of Malden, MA Streets"],
  ];
  for (const [text, src] of cases) assert.deepEqual(unsupported(text, src), [], text);
  assert.deepEqual(unsupported("GIGABYTE will show it in January.", "GIGABYTE presenta AGENTIC IN ACTION en CES 2027"), ["January"]);
  assert.deepEqual(unsupported("Exxon Mobil warned senators.", "Exxon told senators a windfall tax would raise fuel costs"), ["Mobil"]);
  assert.deepEqual(unsupported("Leaders confronted the Russian president.", "Western leaders confront Putin over Ukraine war"), ["Russian"]);
  assert.deepEqual(unsupported("Pfizer filed a Form 8-K.", "8-K - FORD MOTOR CO (Filer)"), ["Pfizer"]);
  assert.deepEqual(unsupported("Reaching this milestone, Palvella dosed its first patient.", "Palvella Therapeutics Doses First Patient in Phase 3 Trial"), []);
  assert.deepEqual(unsupported("Kyndryl launched an AI-driven service.", "Kyndryl Launches AI-Powered Cybersecurity Service"), []);
  assert.deepEqual(unsupported("Kyndryl launched a Microsoft-backed service.", "Kyndryl Launches AI-Powered Cybersecurity Service"), ["Microsoft"]);
  assert.deepEqual(unsupported("The Senate may vote on it.", "A new Social Security proposal would raise taxes"), ["Senate"]);
});

test("extraction: a summary with an invented claim is replaced by the verified proof sentence; an unsupported earnings beat scores nothing", async () => {
  const store = new MemoryStore();
  const proof = "European Union member states voted to approve Tesla's driver-assist system on Tuesday.";
  const fetchFn = (async () => gem({ items: [{ id: 1, ticker: "TSLA", company: "Tesla", event_type: "regulatory approval", direction: "positive", about_fundamentals: true, tone_positive: true,
    earnings: { eps_beat: true, revenue_beat: true }, size: "large", is_rehash: false, summary: "Tesla won EU approval. Goldman Sachs says sales will double.", proof_sentence: proof }] })) as unknown as typeof fetch;
  const out = await extractBatch(store, [{ id: "n1", run_date: "2026-12-17", source_name: "CNBC", url: "https://x.test", title: "Tesla shares rise as EU approves assisted driving", published_at: "2026-12-17T05:00:00Z", excerpt: proof }], { fetchFn, env: ENV, ...GEM });
  const e = out.get("n1")!;
  assert.equal(e.verified, true);
  assert.equal(e.summary, proof, "the invented 'Goldman Sachs' claim must not be kept");
  assert.deepEqual(e.earnings, { eps_beat: false, revenue_beat: false }, "the article never says the company beat estimates");
});

function reportWorld(why: string, intro = "One buy is planned today.") {
  const store = new MemoryStore(); const mail = new FakeMail();
  store.newsList.push({ id: "n1", run_date: "2026-12-17", source_name: "CNBC", url: "https://x.test/tsla", title: "t", published_at: "2026-12-17T05:00:00Z", excerpt: null });
  store.signalsList.push({ id: "s1", session_date: "2026-12-17", ticker: "TSLA", company: "Tesla", news_item_id: "n1", c1: 20, c2: 15, c3: 15, c4: 10, c5: 10, c6: 0, c7: 10, c8: 8, total: 88, grade: "A", decision: "planned",
    reason: "European Union member states voted to approve Tesla's driver-assist system (regulatory approval; CNBC)", source_name: "CNBC" });
  store.portfolioList.push({ session_date: "2026-12-16", portfolio_value: 100000, cash: 100000, day_pnl: 0, total_pnl: 0, completed_trades: 0, running_cost: 0 });
  const fetchFn = (async (u: string) => u.includes("generativelanguage") ? gem({ intro, why: [{ ticker: "TSLA", sentence: why }] }) : new Response("ok")) as unknown as typeof fetch;
  return { store, mail, run: () => runReport({ store, mail, now: new Date("2026-12-17T13:30:00Z"), cal, env: ENV, fetchFn, gem: GEM }) };
}

test("report: Gemini's sentence is kept when every name in it comes from the sourced reason", async () => {
  const w = reportWorld("European regulators approved Tesla's driver-assist system.");
  await w.run(); assert.ok(w.mail.sent[0].text.includes("European regulators approved Tesla's driver-assist system."));
});

test("report: a sentence or intro with an unsourced name is dropped and the sourced reason is used", async () => {
  const w = reportWorld("Tesla gained approval after a Pfizer partnership.", "Morgan Stanley rates this a strong buy.");
  await w.run(); const t = w.mail.sent[0].text;
  assert.ok(!t.includes("Pfizer") && !t.includes("Morgan Stanley"), t);
  assert.ok(t.includes("European Union member states voted to approve Tesla's driver-assist system"));
  assert.ok(w.store.auditLog.some((a) => a.action === "unsourced wording dropped; sourced reason used"));
  assert.ok(w.store.auditLog.some((a) => a.action === "unsourced intro dropped"));
});

test("inbox: a drafted reply with an unsourced claim is replaced by the record line", async () => {
  const store = new MemoryStore(); const mail = new FakeMail(); store.settings.set("go_live_at", "2026-12-16T00:00:00Z");
  store.tradesList.push({ id: "t1", signal_id: null, ticker: "TSLA", company: "Tesla", buy_date: "2026-12-16", buy_price: 369.12, quantity: 21, sell_date: null, sell_price: null, pnl: null, score: 88, grade: "A",
    reason: "EU approved its driver-assist system", source_name: "CNBC", status: "open", last_price: 370, day_held: 1, month: "2026-12", learned: false, planned_qty: 21 });
  mail.inbox.push({ id: "m1", threadId: "thr", from: "Karthik <squad@test.example>", subject: "Question", messageId: "<m1@x>", date: "2026-12-17T03:00:00Z", body: "Why did you buy TSLA?" });
  const fetchFn = (async () => gem({ classification: "question", reply: "We bought TSLA because Elon Musk promised record deliveries." })) as unknown as typeof fetch;
  await runInbox({ store, mail, now: new Date("2026-12-17T04:00:00Z"), env: ENV, fetchFn, gem: GEM });
  const t = mail.sent[0].text;
  assert.ok(!t.includes("Elon Musk"), t);
  assert.ok(t.includes("Reason: EU approved its driver-assist system") && t.includes("Source: CNBC"));
});

test("extraction: a placeholder ticker such as NULL or N/A is no ticker", () => {
  for (const t of ["NULL", "null", "None", "N/A", "unknown", "", null]) assert.equal(cleanTicker(t), null, String(t));
  assert.equal(cleanTicker("tsla"), "TSLA"); assert.equal(cleanTicker("BRK.B"), "BRK.B");
});
