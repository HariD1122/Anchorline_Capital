// Tests for the fixes to bugs 17-28 and the 16 Dec owner changes (Grade A at 70, scoring table in the email).
// Cases use the real tickers and headlines from the first live run on 16 Dec 2026.
import { test } from "node:test";
import assert from "node:assert/strict";
import { checkTicker, companyReleaseConfirms, form4HasOpenMarketBuy, isUpgrade, mentionsCompany, namesMatch, sameEvent } from "../lib/confirm.ts";
import { prefilter, type RawItem } from "../lib/sourcing.ts";
import { unsupported } from "../lib/grounding.ts";
import { gradeFor, scoreSignal } from "../lib/scoring.ts";
import { PILOT } from "../config/pilot.ts";
import { FakeBroker } from "../lib/broker.ts";
import { MemoryStore, type SignalRow } from "../lib/store.ts";
import { runOrders, syncFills, recheckAtOpen, type Ctx } from "../lib/jobs/trading.ts";
import { renderBody, verifyReport, CHECKS, type Facts } from "../lib/jobs/report.ts";
import { buildRaw } from "../lib/mail.ts";
import type { CalDay } from "../lib/time.ts";

const NYSE = (name: string) => ({ name, exchange: "NYSE", tradable: true, status: "active" });

test("Grade A starts at 70 (owner decision 16 Dec): 69 is B, 70 is A, gates still apply", () => {
  assert.equal(PILOT.gradeAMin, 70);
  assert.equal(gradeFor(69, 10, 15), "B"); assert.equal(gradeFor(70, 10, 15), "A"); assert.equal(gradeFor(95, 0, 15), "B");
  const s = scoreSignal({ proofVerified: true, direction: "positive", eventStatus: "clear", ageHours: 3, rehash: false, surprise: { kind: "other", size: "large" }, tonePositive: true, aboutFundamentals: true,
    volumeRatio: 1, expertConfirmation: true, avgDailyDollarVolume: 5e8, minAvgDailyDollarVolume: 2e7, gapPct: 0.01, maxGapPct: 0.08, sourceTrust: 0.75 });
  assert.equal(s.total, 78); assert.equal(s.grade, "A");
});

test("bug 19: wrong-company tickers are dropped; right ones pass (real 16 Dec cases)", () => {
  assert.equal(checkTicker("BX", "Nexus Select Trust", "Nexus Select Trust to Acquire City Centre Patna Mall", NYSE("Blackstone Inc.")).ok, false);
  assert.equal(checkTicker("TCS", "Tata Consultancy Services", "Tata Consultancy Services Recognized", { ...NYSE("THE CONTAINER STORE GROUP, INC."), tradable: false }).ok, false);
  assert.equal(checkTicker("TCS", "Tata Consultancy Services", "x", NYSE("THE CONTAINER STORE GROUP, INC.")).ok, false);
  assert.equal(checkTicker("VALMT", "Valmet", "x", null).ok, false);
  assert.equal(checkTicker("HCMLY", "Holcim", "x", { name: "HOLCIM LTD NEW American Depositary Receipts", exchange: "OTC", tradable: true, status: "active" }).ok, false);
  for (const [t, story, listed] of [["AMZN", "Amazon Web Services", "Amazon.com, Inc."], ["CAT", "Caterpillar", "Caterpillar Inc."], ["UNH", "UnitedHealth Group", "UnitedHealth Group Incorporated"],
    ["GM", "General Motors", "General Motors Company"], ["DIS", "Disney", "The Walt Disney Company"], ["GOOGL", "Google", "Alphabet Inc. Class A Common Stock"], ["AEP", "American Electric Power", "American Electric Power Company, Inc."], ["ESLT", "Elbit Systems", "Elbit Systems Ltd. Ordinary Shares"]])
    assert.equal(checkTicker(t, story, "x", NYSE(listed)).ok, true, `${t} ${story}`);
  assert.equal(namesMatch("American Express", "American Electric Power Company, Inc.", "AEP"), false);
  // bug 33 (16 Dec re-run): accents and a generic first word no longer drop the right company
  assert.equal(checkTicker("MDLZ", "Mondelēz International", "x", NYSE("Mondelez International, Inc. Class A Common Stock")).ok, true);
  assert.equal(checkTicker("PHG", "Royal Philips", "x", NYSE("KONINKLIJKE PHILIPS  N.V.")).ok, true);
  assert.equal(checkTicker("KIE", "Kier Group plc", "x", NYSE("State Street SPDR S&P Insurance ETF")).ok, false);
  assert.equal(checkTicker("AIR", "Air New Zealand", "x", NYSE("AAR Corp.")).ok, false);
  assert.equal(checkTicker("PIPR", "Anthropic, PBC", "x", NYSE("Piper Sandler Companies")).ok, false);
});

test("bug 17: an 8-K confirms only when its text reports the same event", () => {
  const proof = "UnitedHealth Group has provided its financial outlook for 2027, targeting significant growth in revenue and earnings per share, while also raising its adjusted earnings guidance for the 2026 fiscal year.";
  const unh8k = "The Company will discuss its projected 2026 results and now expects 2026 net earnings of about $19. The Company will also introduce its 2027 outlook, which includes revenues greater than $457 billion, net earnings and adjusted earnings guidance growth for the fiscal year.";
  assert.equal(sameEvent(proof, "UnitedHealth Group", unh8k), true);
  const slb = "On December 15, the Board appointed a new Chief Financial Officer effective January 1. Item 5.02 Departure of Directors or Certain Officers.";
  // ORCL on 16 Dec: a long earnings 8-K shares common words with the story but not its specifics (Microsoft, Bing, 12%).
  const orcl = "Oracle has secured a new customer for a cluster of AI processors previously utilized by Microsoft to support Bing, leasing the capacity at a 12% premium.";
  const earnings8k = "Oracle announced results for fiscal 2026. Remaining performance obligations grew as customers secured cloud capacity. We continue to support our customer base with processors and clusters; capacity utilized previously. Revenues were up 2012 to 2026 in cloud. Microsoft Azure partnership continues.";
  assert.equal(sameEvent(orcl, "Oracle Corporation", earnings8k), false);
  assert.equal(sameEvent("SLB has been awarded a multi-year drilling contract offshore Brazil by Petrobras.", "SLB", slb), false);
});

test("bug 18: the company's own PR Newswire release confirms; a release without its exchange tag or about another event does not", () => {
  const proof = "Acme Robotics today announced a $250 million contract with the U.S. Army to supply autonomous logistics vehicles.";
  const own = { source_name: "PR Newswire", title: "Acme Robotics Wins $250 Million U.S. Army Contract", excerpt: "/PRNewswire/ -- Acme Robotics (NASDAQ: ACME) today announced a $250 million contract with the U.S. Army to supply autonomous logistics vehicles." };
  assert.equal(companyReleaseConfirms("ACME", "Acme Robotics", proof, [own]), true);
  assert.equal(companyReleaseConfirms("ACME", "Acme Robotics", proof, [{ ...own, excerpt: own.excerpt.replace("(NASDAQ: ACME) ", "") }]), false);
  assert.equal(companyReleaseConfirms("ACME", "Acme Robotics", proof, [{ ...own, title: "Acme Robotics to present at conference", excerpt: "Acme Robotics (NASDAQ: ACME) will present at a healthcare conference in January." }]), false);
  assert.equal(companyReleaseConfirms("ACME", "Acme Robotics", proof, [{ ...own, source_name: "CNBC" }]), false);
});

test("bug 20: the five real 16 Dec upgrade headlines count; initiations and downgrades do not", () => {
  for (const h of ["Barclays Upgrades Caterpillar to Overweight", "HSBC Upgrades General Motors to Buy", "KeyBanc Upgrades Adobe to Sector Weight",
    "Scotiabank Upgrades American Electric Power to Sector Outperform", "Barclays Upgrades Republic Services to Overweight"]) assert.equal(isUpgrade(h, null), true, h);
  assert.equal(isUpgrade("Wells Fargo Initiates Coverage of Unilever", "Wells Fargo has initiated coverage of Unilever with an Overweight rating."), false);
  assert.equal(isUpgrade("Morgan Stanley Downgrades Intel to Underweight", "Morgan Stanley has downgraded Intel."), false);
});

test("bug 20: an upgrade headline counts only when it names the company (Yahoo feeds carry stories about others)", () => {
  assert.equal(mentionsCompany("Deutsche Bank upgrades Nestle, L'Oreal and cuts Danone in EU Staples rejig", ["Unilever", "Unilever PLC"], "UL"), false);
  assert.equal(mentionsCompany("Coherent Climbs 4% on Bank of America's Upgrade", ["Broadcom", "Broadcom Inc."], "AVGO"), false);
  assert.equal(mentionsCompany("Premarket movers: Caterpillar, Ciena Rise on analyst upgrades", ["Caterpillar", "Caterpillar Inc."], "CAT"), true);
  assert.equal(mentionsCompany("Scotiabank Upgrades American Electric Power to Sector Outperform", ["American Electric Power", null], "AEP"), true);
  assert.equal(mentionsCompany("Analysts upgrade American Express on travel demand", ["American Electric Power", null], "AEP"), false);
});

test("bug 21: a Form 4 open-market purchase counts; sales, awards and trading-plan buys do not", () => {
  const tx = (code: string, ad: string) => `<nonDerivativeTransaction><transactionCoding><transactionCode>${code}</transactionCode></transactionCoding><transactionAmounts><transactionAcquiredDisposedCode><value>${ad}</value></transactionAcquiredDisposedCode></transactionAmounts></nonDerivativeTransaction>`;
  assert.equal(form4HasOpenMarketBuy(`<ownershipDocument>${tx("P", "A")}</ownershipDocument>`), true);
  assert.equal(form4HasOpenMarketBuy(`<ownershipDocument>${tx("S", "D")}</ownershipDocument>`), false);
  assert.equal(form4HasOpenMarketBuy(`<ownershipDocument>${tx("A", "A")}</ownershipDocument>`), false); // grant/award
  assert.equal(form4HasOpenMarketBuy(`<ownershipDocument><aff10b5One>1</aff10b5One>${tx("P", "A")}</ownershipDocument>`), false);
});

test("bug 23: the 150 cap keeps the best company-event news from the whole 48 hours, not just the newest hour; at most 4 per ticker", () => {
  const now = new Date("2026-12-16T12:30:00Z"); const at = (h: number) => new Date(now.getTime() - h * 3600e3).toISOString();
  const items: RawItem[] = [];
  for (let i = 0; i < 200; i++) items.push({ source_name: "CNBC", url: `https://x/${i}`, title: `Market wrap number ${i} stocks drift`, published_at: at(0.2), excerpt: null });
  items.push({ source_name: "Alpaca News (Benzinga)", url: "https://x/unh", title: "UnitedHealth raises guidance", published_at: at(30), excerpt: null, ticker: "UNH", symbols: 1 });
  for (let i = 0; i < 6; i++) items.push({ source_name: "Alpaca News (Benzinga)", url: `https://x/cat${i}`, title: `Caterpillar contract ${i}`, published_at: at(5), excerpt: null, ticker: "CAT", symbols: 1 });
  const { kept, dropped } = prefilter(items, now);
  assert.equal(kept.length, 150); assert.ok(kept.some((k) => k.ticker === "UNH"), "30-hour-old company news must survive the cap");
  assert.equal(kept.filter((k) => k.ticker === "CAT").length, 4); assert.equal(dropped.capped, items.length - 150);
});

test("bug 28: abbreviations and ordinary first words pass the guard; invented names and numbers are still caught", () => {
  const src = "Amazon Web Services has entered into a multi-year agreement with STMicroelectronics for optical interconnects.";
  assert.deepEqual(unsupported("AWS's agreement covers optical interconnects.", src), []);
  assert.deepEqual(unsupported("Specific terms were not disclosed.", src), []);
  assert.ok(unsupported("Donald Trump praised the 450,000 unit agreement.", src).includes("Donald"));
  assert.ok(unsupported("The deal is worth 450,000 units.", src).includes("450,000"));
});

// ------------------------------------------------------------------ orders
const cal: CalDay[] = ["2026-12-16", "2026-12-17", "2026-12-18"].map((date) => ({ date, open: "09:30", close: "16:00" }));
const AT = "2026-12-16T14:45:00Z";
const sig = (o: Partial<SignalRow>): SignalRow => ({ id: "s-" + (o.ticker ?? "X"), session_date: "2026-12-16", ticker: "X", company: "X Co", c1: 20, c2: 15, c3: 15, c4: 10, c5: 0, c6: 0, c7: 10, c8: 8,
  total: 78, grade: "A", decision: "planned", reason: "r", source_name: "PR Newswire", ...o });

test("bug 25: a broker refusal closes that order cleanly and the next buy still goes through", async () => {
  const broker = new FakeBroker(100_000, cal); const store = new MemoryStore();
  broker.setPrice("BAD", 10); broker.setPrice("GOOD", 20); broker.refuse.add("BAD");
  store.signalsList.push(sig({ ticker: "BAD", total: 90 }), sig({ ticker: "GOOD", total: 80 }));
  const r = await runOrders({ store, broker, cal, now: new Date(AT) } as Ctx);
  assert.equal(r.placed, 1); assert.equal(broker.orders[0].symbol, "GOOD");
  assert.equal(store.signalsList.find((s) => s.ticker === "BAD")!.decision, "rejected");
  assert.equal(store.tradesList.find((t) => t.ticker === "BAD")!.status, "cancelled");
  assert.ok(store.auditLog.some((a) => a.action === "broker refused the order"));
});

test("bug 24: at the open, a planned buy that already jumped over 8% is dropped; a Grade B is never promoted (only emailed buys trade)", async () => {
  const broker = new FakeBroker(100_000, cal); const store = new MemoryStore();
  broker.setPrice("JUMP", 50); broker.setPrice("SPIKE", 30); broker.setPrice("KEEP", 20);
  store.signalsList.push(sig({ ticker: "JUMP", total: 78 }), sig({ ticker: "KEEP", total: 78 }), sig({ ticker: "SPIKE", c3: 8, c4: 5, c5: 0, total: 66, grade: "B", decision: "watch" }));
  const market = { opening: async (t: string) => t === "JUMP" ? { gapPct: 0.12, volumeRatio: 1, avgDollarVolume: 5e8, last: 50 } : { gapPct: 0.02, volumeRatio: 2.5, avgDollarVolume: 5e8, last: 30 } };
  await runOrders({ store, broker, cal, now: new Date(AT), market } as Ctx);
  const jump = store.signalsList.find((s) => s.ticker === "JUMP")!; const spike = store.signalsList.find((s) => s.ticker === "SPIKE")!;
  assert.equal(jump.c7, 0); assert.equal(jump.total, 68); assert.equal(jump.decision, "rejected");
  assert.equal(spike.decision, "watch"); assert.equal(spike.total, 66); assert.equal(spike.grade, "B");
  assert.ok(store.auditLog.some((a) => a.action.startsWith("would reach Grade A at the open")));
  assert.deepEqual(broker.orders.map((o) => o.symbol), ["KEEP"]);
  const before = store.auditLog.length; await recheckAtOpen({ store, broker, cal, now: new Date(AT), market } as Ctx, "2026-12-16");
  assert.ok(!store.auditLog.slice(before).some((a) => a.action.includes("open")), "each signal is re-checked once");
});

test("bug 27: a part-filled buy opens the trade at once, so the stop-loss and cap can watch it", async () => {
  const broker = new FakeBroker(100_000, cal); const store = new MemoryStore();
  broker.setPrice("PART", 40); store.signalsList.push(sig({ ticker: "PART" }));
  const ctx = { store, broker, cal, now: new Date(AT) } as Ctx;
  await runOrders(ctx); broker.partFill(broker.orders[0].id, 50, 40.1, AT);
  await syncFills(ctx);
  const t = store.tradesList.find((x) => x.ticker === "PART")!;
  assert.equal(t.status, "open"); assert.equal(t.quantity, 50); assert.equal(t.buy_price, 40.1);
});

// ------------------------------------------------------------------ email table
const facts = (): Facts => ({ session: "2026-12-16", planned: [], sold: [], open: [], value: 100000, cash: 100000, completed: 0, quietReason: "2 candidates were scored, but none reached Grade A or the rules rejected them", sourceNotes: [],
  scored: [{ ticker: "UNH", company: "UnitedHealth Group", event: "guidance raise", c: [10, 15, 15, 10, 0, 0, 10, 8], total: 68, grade: "B" },
    { ticker: "MMM", company: "3M <Co>", event: "Q3 results", c: [10, 15, 8, 10, 0, 0, 10, 8], total: 61, grade: "B" }] });

test("email: scoring table lists company, event, all 8 checks by name, total and grade; numbers pass verification; HTML is escaped", () => {
  const f = facts(); const w = { intro: "Nothing is being traded today.", why: new Map<string, string>() };
  const { body, html } = renderBody(f, w);
  assert.deepEqual(verifyReport(f, body, w), []);
  assert.ok(body.includes("TODAY'S SCORING") && body.includes("UnitedHealth Group (UNH) | guidance raise | 10, 15, 15, 10, 0, 0, 10, 8 | total 68 | Grade B"));
  for (const [name] of CHECKS) assert.ok(html.includes(name), name);
  assert.ok(html.includes("<th") && html.includes("Company") && html.includes("Event") && html.includes("Total") && html.includes("Grade"));
  assert.ok(html.includes("3M &lt;Co&gt;") && !html.includes("<Co>"));
  assert.ok(html.indexOf("UnitedHealth") < html.indexOf("3M"), "highest score first");
  const raw = Buffer.from(buildRaw("a@b.c", { to: "x@y.z", subject: "s", text: body, html }), "base64url").toString();
  assert.ok(raw.includes("multipart/alternative") && raw.includes("text/plain") && raw.includes("text/html"));
});
