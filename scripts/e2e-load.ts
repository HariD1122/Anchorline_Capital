// Load test.
// 1. Scoring at scale: 200,000 random candidates through scoreSignal, each of the 8 parameters checked against an
//    independent oracle written from the build prompt's scoreboard table (not from the code).
// 2. Rule engine at scale: 200,000 random portfolios/days; every hard rule checked on every approved order.
// 3. Network: concurrent requests to the live dashboard API and page; status codes, latency percentiles, payload size.
import { WEIGHTS, scoreSignal, type ScoreInput } from "../lib/scoring.ts";
import { approveBuy, limitPriceFor, type BuyCandidate, type Portfolio } from "../lib/rules.ts";

const R = (a: number, b: number) => a + Math.random() * (b - a); const pick = <T,>(xs: readonly T[]) => xs[Math.floor(Math.random() * xs.length)];
const out: Record<string, unknown> = {};

// ---- 1. scoring
const MIN_LIQ = 20e6, MAX_GAP = 0.08;
function oracle(i: ScoreInput) { // straight from the scoreboard table in the build prompt
  if (!i.proofVerified || i.direction !== "positive") return { c: [0, 0, 0, 0, 0, 0, 0, 0], total: 0, grade: "C" };
  const c1 = { confirmed: 20, clear: 10, none: 0 }[i.eventStatus];
  const c2 = i.rehash ? 0 : i.ageHours < 12 ? 15 : i.ageHours < 24 ? 10 : i.ageHours < 48 ? 5 : 0;
  const s = i.surprise;
  const c3 = s.kind === "earnings" ? (s.epsBeat && s.revenueBeat ? 15 : s.epsBeat || s.revenueBeat ? 8 : 0) : ({ large: 15, moderate: 8, small: 0 } as const)[s.size];
  const c4 = i.tonePositive && i.aboutFundamentals ? 10 : i.tonePositive ? 5 : 0;
  const c5 = i.volumeRatio == null ? 0 : i.volumeRatio >= 2 ? 10 : i.volumeRatio >= 1.5 ? 5 : 0;
  const c6 = i.expertConfirmation ? 10 : 0;
  const c7 = (i.avgDailyDollarVolume ?? 0) >= MIN_LIQ && !(i.gapPct != null && Math.abs(i.gapPct) > MAX_GAP) ? 10 : 0;
  const c8 = Math.min(1, Math.max(0.1, i.sourceTrust)) * 10; // "trust score (0.1-1.0) x 10", unrounded
  const c = [c1, c2, c3, c4, c5, c6, c7, c8];
  const total = c1 === 0 || c2 === 0 ? 0 : c.reduce((a, b) => a + b, 0);
  return { c, total, grade: total >= 75 && c1 > 0 && c2 > 0 ? "A" : total >= 60 ? "B" : "C" };
}
const N = 200_000; const t1 = performance.now();
const mism = { c1: 0, c2: 0, c3: 0, c4: 0, c5: 0, c6: 0, c7: 0, c8_rounding: 0, c8_other: 0, total_beyond_rounding: 0, grade: 0, grade_changed_by_rounding: 0, out_of_range: 0 };
const gradeCount = { A: 0, B: 0, C: 0 }; const examples: unknown[] = [];
for (let n = 0; n < N; n++) {
  const i: ScoreInput = {
    proofVerified: Math.random() > 0.05, direction: Math.random() > 0.1 ? "positive" : "negative", eventStatus: pick(["confirmed", "clear", "none"] as const),
    ageHours: pick([R(0, 60), 12, 24, 48, 11.99, 23.99]), rehash: Math.random() < 0.1,
    surprise: Math.random() < 0.5 ? { kind: "earnings", epsBeat: Math.random() < 0.5, revenueBeat: Math.random() < 0.5 } : { kind: "other", size: pick(["large", "moderate", "small"] as const) },
    tonePositive: Math.random() < 0.7, aboutFundamentals: Math.random() < 0.6, volumeRatio: Math.random() < 0.1 ? null : pick([R(0, 4), 1.5, 2]),
    expertConfirmation: Math.random() < 0.3, avgDailyDollarVolume: Math.random() < 0.05 ? null : pick([R(1e6, 2e8), 20e6]), minAvgDailyDollarVolume: MIN_LIQ,
    gapPct: Math.random() < 0.1 ? null : pick([R(-0.15, 0.15), 0.08, -0.08]), maxGapPct: MAX_GAP, sourceTrust: Math.round(R(0, 1.1) * 20) / 20,
  };
  const s = scoreSignal(i); const o = oracle(i);
  s.c.forEach((v, k) => { if (v < 0 || v > WEIGHTS[k]) mism.out_of_range++; });
  if (s.total < 0 || s.total > 100) mism.out_of_range++;
  if (o.total === 0 && (!i.proofVerified || i.direction !== "positive")) { if (s.total !== 0 || s.grade !== "C") mism.total_beyond_rounding++; gradeCount[s.grade]++; continue; }
  (["c1", "c2", "c3", "c4", "c5", "c6", "c7"] as const).forEach((k, idx) => { if (s.c[idx] !== o.c[idx]) mism[k]++; });
  if (s.c[7] !== o.c[7]) { if (s.c[7] === Math.round(o.c[7])) mism.c8_rounding++; else mism.c8_other++; }
  if (Math.abs(s.total - o.total) > 0.5 + 1e-9) mism.total_beyond_rounding++;
  if (s.grade !== o.grade) { if (s.total === Math.round(o.total) || Math.abs(s.total - o.total) <= 0.5) { mism.grade_changed_by_rounding++; if (examples.length < 3) examples.push({ trust: i.sourceTrust, codeTotal: s.total, exactTotal: o.total, code: s.grade, spec: o.grade }); } else mism.grade++; }
  gradeCount[s.grade]++;
}
out.scoring = { candidates: N, weightsSum: WEIGHTS.reduce((a, b) => a + b, 0), ms: Math.round(performance.now() - t1), perSecond: Math.round(N / ((performance.now() - t1) / 1000)), grades: gradeCount, mismatches: mism, roundingExamples: examples,
  boundaries: { "74->B": scoreSignal({ proofVerified: true, direction: "positive", eventStatus: "confirmed", ageHours: 1, rehash: false, surprise: { kind: "other", size: "moderate" }, tonePositive: true, aboutFundamentals: true, volumeRatio: 2, expertConfirmation: false, avgDailyDollarVolume: 5e7, minAvgDailyDollarVolume: MIN_LIQ, gapPct: 0, maxGapPct: MAX_GAP, sourceTrust: 0.1 }).grade } };

// ---- 2. rule engine
const t2 = performance.now(); const viol = { overCap: 0, belowFloor: 0, negativeCash: 0, notGradeA: 0, heldRebought: 0, overDailyCap: 0, limitTooHigh: 0, missingId: 0, notLimitDay: 0 }; let approved = 0, days = 0;
for (let n = 0; n < 200_000; n++) {
  const value = R(5e4, 2e5); const cash = R(0, value); const held = Array.from({ length: Math.floor(R(0, 8)) }, (_, k) => ({ ticker: "H" + k, qty: 10, entryPrice: 10, lastPrice: 10 }));
  const p: Portfolio = { value, cash, positions: held, dayStartValue: value * R(0.95, 1.05) };
  const day = { boughtToday: [] as string[], newBuysToday: Math.floor(R(0, 4)) }; days++;
  for (let j = 0; j < 5; j++) {
    const c: BuyCandidate = { signalId: Math.random() < 0.01 ? "" : "sig-" + n + "-" + j, ticker: Math.random() < 0.2 && held.length ? held[0].ticker : "T" + j, grade: pick(["A", "A", "B", "C"] as const), c1: pick([0, 10, 20]), c2: pick([0, 5, 15]), total: R(0, 100), lastPrice: R(1, 900), direction: Math.random() < 0.9 ? "positive" : "negative", reason: "r", sourceName: "S" };
    const d = approveBuy(c, p, day); if (!d.approved || !d.order) continue; approved++;
    const cost = d.order.qty * d.order.limitPrice;
    if (cost > 0.1 * p.value + 1e-6) viol.overCap++;
    if (p.cash - cost < 0.2 * p.value - 1e-6) viol.belowFloor++;
    if (p.cash - cost < 0) viol.negativeCash++;
    if (c.grade !== "A" || c.c1 <= 0 || c.c2 <= 0 || c.direction !== "positive") viol.notGradeA++;
    if (held.some((h) => h.ticker === c.ticker) || day.boughtToday.includes(c.ticker)) viol.heldRebought++;
    if (day.newBuysToday >= 3) viol.overDailyCap++;
    if (d.order.limitPrice > c.lastPrice * 1.005 + 0.005 || d.order.limitPrice !== limitPriceFor(c.lastPrice)) viol.limitTooHigh++;
    if (!d.order.clientOrderId) viol.missingId++;
    if (d.order.type !== "limit" || d.order.side !== "buy") viol.notLimitDay++;
    p.cash -= cost; day.boughtToday.push(c.ticker); day.newBuysToday++;
  }
}
out.rules = { portfoliosDays: days, approvedOrders: approved, ms: Math.round(performance.now() - t2), violations: viol };

// ---- 3. network
const APP = process.env.APP_URL ?? "https://anchorline-capital-psi.vercel.app";
async function load(path: string, total: number, conc: number) {
  const lat: number[] = []; const codes: Record<string, number> = {}; let bytes = 0; let i = 0; const t = performance.now();
  await Promise.all(Array.from({ length: conc }, async () => { while (i < total) { i++; const s = performance.now(); try { const r = await fetch(APP + path, { cache: "no-store" }); const b = await r.arrayBuffer(); bytes += b.byteLength; codes[r.status] = (codes[r.status] ?? 0) + 1; } catch { codes.error = (codes.error ?? 0) + 1; } lat.push(performance.now() - s); } }));
  lat.sort((a, b) => a - b); const q = (p: number) => Math.round(lat[Math.min(lat.length - 1, Math.floor(p * lat.length))]);
  return { path, requests: total, concurrency: conc, codes, p50: q(0.5), p95: q(0.95), p99: q(0.99), max: q(1), avgKB: Math.round(bytes / total / 102.4) / 10, reqPerSec: Math.round(total / ((performance.now() - t) / 1000) * 10) / 10 };
}
out.network = [await load("/api/data", 300, 20), await load("/", 100, 10), await load("/api/data", 50, 50)];
console.log(JSON.stringify(out, null, 2));
