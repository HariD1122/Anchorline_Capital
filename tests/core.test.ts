import { test } from "node:test";
import assert from "node:assert/strict";
import { scoreSignal, WEIGHTS, gradeFor, type ScoreInput } from "../lib/scoring.ts";
import { approveBuy, monitorActions, exitsDue, dailyLossLimitHit, limitPriceFor, DEFAULT_RISK, type Portfolio, type BuyCandidate } from "../lib/rules.ts";
import { sessionDate, nyToUtc, sessionSchedule, tradingDayNumber, nthTradingDay, type CalDay } from "../lib/time.ts";

const base: ScoreInput = {
  proofVerified: true, direction: "positive", eventStatus: "confirmed", ageHours: 3, rehash: false,
  surprise: { kind: "other", size: "large" }, tonePositive: true, aboutFundamentals: true, volumeRatio: 3.1,
  expertConfirmation: false, avgDailyDollarVolume: 50e6, minAvgDailyDollarVolume: 20e6, gapPct: 0.01, maxGapPct: 0.08, sourceTrust: 0.7,
};

test("weights sum to 100", () => assert.equal(WEIGHTS.reduce((a, b) => a + b, 0), 100));

test("fixture signal totals and grades", () => {
  const s = scoreSignal(base); // 20+15+15+10+10+0+10+7
  assert.deepEqual(s.c, [20, 15, 15, 10, 10, 0, 10, 7]);
  assert.equal(s.total, 87); assert.equal(s.grade, "A");
  const earn = scoreSignal({ ...base, surprise: { kind: "earnings", epsBeat: true, revenueBeat: false }, expertConfirmation: true, volumeRatio: 1.6 });
  assert.deepEqual(earn.c, [20, 15, 8, 10, 5, 10, 10, 7]); assert.equal(earn.total, 85);
});

test("hard gate: condition 1 or 2 at zero makes total 0", () => {
  const a = scoreSignal({ ...base, eventStatus: "none" });
  assert.equal(a.total, 0); assert.equal(a.grade, "C"); assert.equal(a.gate, "c1_zero");
  const b = scoreSignal({ ...base, rehash: true });
  assert.equal(b.total, 0); assert.equal(b.gate, "c2_zero");
  const c = scoreSignal({ ...base, ageHours: 49 });
  assert.equal(c.total, 0);
});

test("grade boundaries: 69 is B, 70 is A; 60 B, 59 C", () => {
  assert.equal(gradeFor(69, 20, 15), "B"); assert.equal(gradeFor(70, 20, 15), "A");
  assert.equal(gradeFor(60, 20, 15), "B"); assert.equal(gradeFor(59, 20, 15), "C");
  assert.equal(gradeFor(80, 0, 15), "B"); // gates required for A
});

test("made-up proof sentence and negative news score 0 and are never grade A", () => {
  assert.equal(scoreSignal({ ...base, proofVerified: false }).total, 0);
  const neg = scoreSignal({ ...base, direction: "negative" }); assert.equal(neg.total, 0); assert.equal(neg.gate, "negative");
});

test("scoring is blocked without the liquidity threshold", () => {
  assert.throws(() => scoreSignal({ ...base, minAvgDailyDollarVolume: null }), /Liquidity threshold/);
});

test("condition 7: thin or already-gapped stocks score 0", () => {
  assert.equal(scoreSignal({ ...base, avgDailyDollarVolume: 5e6 }).c[6], 0);
  assert.equal(scoreSignal({ ...base, gapPct: 0.09 }).c[6], 0);
});

// ---------- rule engine ----------
const cand = (o: Partial<BuyCandidate> = {}): BuyCandidate => ({ signalId: "sig-1", ticker: "ORBX", grade: "A", c1: 20, c2: 15, total: 87, lastPrice: 41.2, direction: "positive", reason: "FDA approval", sourceName: "SEC EDGAR", ...o });
const pf = (o: Partial<Portfolio> = {}): Portfolio => ({ value: 100000, cash: 100000, positions: [], dayStartValue: 100000, ...o });
const day0 = { boughtToday: [] as string[], newBuysToday: 0 };

test("a standard buy is 8% of portfolio, limit at most 0.5% above last", () => {
  const d = approveBuy(cand(), pf(), day0);
  assert.equal(d.approved, true);
  const o = d.order!;
  assert.equal(o.side, "buy"); assert.equal(o.type, "limit"); assert.equal(o.timeInForce, "day"); assert.equal(o.clientOrderId, "sig-1");
  assert.ok(o.limitPrice <= 41.2 * 1.005 + 0.005);
  assert.ok(o.qty * o.limitPrice <= 0.08 * 100000 + 1e-6);
});

test("rejections: grade B, negative, held, bought today, cap of 3 buys, loss limit", () => {
  assert.equal(approveBuy(cand({ grade: "B", total: 70 }), pf(), day0).approved, false);
  assert.equal(approveBuy(cand({ direction: "negative" }), pf(), day0).approved, false);
  assert.equal(approveBuy(cand(), pf({ positions: [{ ticker: "ORBX", qty: 10, entryPrice: 40, lastPrice: 41 }] }), day0).approved, false);
  assert.equal(approveBuy(cand(), pf(), { boughtToday: ["ORBX"], newBuysToday: 1 }).approved, false);
  assert.equal(approveBuy(cand(), pf(), { boughtToday: [], newBuysToday: 3 }).approved, false);
  assert.equal(dailyLossLimitHit(pf({ value: 97000 })), true);
  assert.equal(approveBuy(cand(), pf({ value: 96900, cash: 96900 }), day0).approved, false);
  assert.equal(dailyLossLimitHit(pf({ value: 97100 })), false);
});

test("1,000 random portfolios: no approved order breaks the cap, the cash floor, zero cash, shorting or margin", () => {
  let seed = 12345; const rnd = () => (seed = (seed * 1664525 + 1013904223) % 4294967296) / 4294967296;
  let approved = 0;
  for (let n = 0; n < 1000; n++) {
    const value = 20000 + rnd() * 400000;
    const cash = rnd() * value;
    const posCount = Math.floor(rnd() * 8);
    const positions = Array.from({ length: posCount }, (_, i) => ({ ticker: "P" + i, qty: 1 + Math.floor(rnd() * 200), entryPrice: 5 + rnd() * 300, lastPrice: 5 + rnd() * 300 }));
    const price = 1 + rnd() * 900;
    const d = approveBuy(cand({ ticker: "NEW", lastPrice: price, signalId: "s" + n }), { value, cash, positions, dayStartValue: value }, { boughtToday: [], newBuysToday: Math.floor(rnd() * 4) });
    if (!d.approved) continue;
    approved++;
    const o = d.order!;
    const cost = o.qty * o.limitPrice;
    assert.equal(o.side, "buy"); assert.equal(o.type, "limit"); assert.ok(Number.isInteger(o.qty) && o.qty >= 1);
    assert.ok(cost <= 0.1 * value + 1e-6, "cap");
    assert.ok(cash - cost >= 0.2 * value - 1e-6, "cash floor");
    assert.ok(cash - cost >= 0, "cash >= 0");
    assert.ok(o.limitPrice <= price * 1.005 + 0.005, "limit price");
    assert.ok(o.clientOrderId && o.symbol);
  }
  assert.ok(approved > 100, "expected a healthy number of approvals, got " + approved);
});

test("at most 3 buys a day across a run of candidates", () => {
  const p = pf(); const day = { boughtToday: [] as string[], newBuysToday: 0 }; let ok = 0;
  for (let i = 0; i < 8; i++) {
    const d = approveBuy(cand({ ticker: "T" + i, signalId: "x" + i }), p, day);
    if (d.approved) { ok++; day.newBuysToday++; day.boughtToday.push("T" + i); p.cash -= d.order!.qty * d.order!.limitPrice; }
  }
  assert.equal(ok, 3);
});

test("monitoring: trim above 10%, stop-loss at -5%, never sells more than held", () => {
  const p = pf({ cash: 80000, positions: [
    { ticker: "BIG", qty: 300, entryPrice: 40, lastPrice: 41 },  // 12,300 = 12.3% of 100k
    { ticker: "DROP", qty: 100, entryPrice: 50, lastPrice: 47.5 }, // exactly -5%
    { ticker: "OK", qty: 100, entryPrice: 50, lastPrice: 49 },
  ] });
  const acts = monitorActions(p);
  const big = acts.find((a) => a.ticker === "BIG")!; const drop = acts.find((a) => a.ticker === "DROP")!;
  assert.equal(big.reason, "trim_over_cap"); assert.ok((300 - big.qty) * 41 <= 10000 + 1e-6); assert.ok(big.qty <= 300);
  assert.equal(drop.reason, "stop_loss"); assert.equal(drop.qty, 100);
  assert.equal(acts.find((a) => a.ticker === "OK"), undefined);
});

test("day-3 exits", () => {
  const a = exitsDue([{ ticker: "A", qty: 5, dayNumber: 3 }, { ticker: "B", qty: 5, dayNumber: 2 }, { ticker: "C", qty: 0, dayNumber: 3 }]);
  assert.deepEqual(a.map((x) => x.ticker), ["A"]);
});

test("limit price helper", () => assert.equal(limitPriceFor(100, DEFAULT_RISK), 100.5));

// ---------- time and calendar ----------
const cal: CalDay[] = [
  ["2026-12-16", "16:00"], ["2026-12-17", "16:00"], ["2026-12-18", "16:00"], ["2026-12-21", "16:00"], ["2026-12-22", "16:00"],
  ["2026-12-23", "16:00"], ["2026-12-24", "13:00"], ["2026-12-28", "16:00"], ["2026-12-29", "16:00"], ["2026-12-30", "16:00"],
].map(([date, close]) => ({ date, open: "09:30", close }));

test("US session dates: a 1:30 am IST job belongs to the previous evening's session", () => {
  // 17 Dec 01:30 IST = 16 Dec 20:00 UTC = 16 Dec 15:00 ET
  assert.equal(sessionDate(new Date("2026-12-16T20:00:00Z")), "2026-12-16");
  // 3:00 am IST 17 Dec = 21:30 UTC 16 Dec
  assert.equal(sessionDate(new Date("2026-12-16T21:30:00Z")), "2026-12-16");
  // 6:00 pm IST 17 Dec = 12:30 UTC 17 Dec = 07:30 ET
  assert.equal(sessionDate(new Date("2026-12-17T12:30:00Z")), "2026-12-17");
});

test("schedule anchors match the IST timeline in winter and shift with daylight saving", () => {
  const ist = (d: Date) => new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hour12: false }).format(d);
  const s = sessionSchedule({ date: "2026-12-16", open: "09:30", close: "16:00" });
  assert.equal(ist(s.sourcing), "18:00"); assert.equal(ist(s.report), "19:00"); assert.equal(ist(s.orders), "20:15");
  assert.equal(ist(s.cancelUnfilled), "21:15"); assert.equal(ist(s.exits), "01:30"); assert.equal(ist(s.closeOut), "03:00");
  // After US daylight saving starts (15 Mar 2027 is a Monday after the change) the open is 7:00 pm IST.
  const m = sessionSchedule({ date: "2027-03-15", open: "09:30", close: "16:00" });
  assert.equal(ist(m.open), "19:00"); assert.equal(ist(m.orders), "19:15"); assert.equal(ist(m.exits), "00:30");
});

test("24 Dec early close: exits run by 11:00 pm IST", () => {
  const ist = (d: Date) => new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hour12: false }).format(d);
  const s = sessionSchedule(cal.find((d) => d.date === "2026-12-24")!);
  assert.equal(ist(s.exits), "23:00"); assert.equal(ist(s.close), "23:30");
});

test("trading-day count skips weekends and 25 Dec; buy day is day 1", () => {
  // Wed 16 Dec buy -> day 1 Wed, day 2 Thu, day 3 Fri
  assert.equal(tradingDayNumber(cal, "2026-12-16", "2026-12-18"), 3);
  assert.equal(nthTradingDay(cal, "2026-12-16", 3), "2026-12-18");
  // Thu 17 Dec buy -> Thu, Fri, then Mon 21 Dec (weekend skipped)
  assert.equal(nthTradingDay(cal, "2026-12-17", 3), "2026-12-21");
  // Wed 23 Dec buy -> Wed, Thu 24 Dec (early close), then Mon 28 Dec (25 Dec closed, weekend skipped)
  assert.equal(nthTradingDay(cal, "2026-12-23", 3), "2026-12-28");
  assert.equal(tradingDayNumber(cal, "2026-12-23", "2026-12-28"), 3);
});

test("nyToUtc handles standard and daylight time", () => {
  assert.equal(nyToUtc("2026-12-16", "09:30").toISOString(), "2026-12-16T14:30:00.000Z");
  assert.equal(nyToUtc("2027-03-15", "09:30").toISOString(), "2027-03-15T13:30:00.000Z");
});

test("rule engine: an order without a signal id, reason or source name is never approved", () => {
  for (const o of [{ signalId: "" }, { reason: " " }, { sourceName: "" }]) assert.equal(approveBuy(cand(o), pf(), day0).approved, false, JSON.stringify(o));
  assert.equal(approveBuy(cand(), pf(), day0).approved, true);
});
