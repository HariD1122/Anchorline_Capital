// Scoreboard: 8 weighted conditions, 0-100. Code does all the maths; Gemini only supplies labels.
import { PILOT } from "../config/pilot.ts";
const GRADES = { a: PILOT.gradeAMin, b: PILOT.gradeBMin };

export const WEIGHTS = [20, 15, 15, 10, 10, 10, 10, 10] as const; // sums to 100

export interface ScoreInput {
  /** Gemini proof sentence was found verbatim in the article. If false the item scores 0. */
  proofVerified: boolean;
  direction: "positive" | "negative";
  /** c1: confirmed on the company site or an SEC 8-K; clear but unconfirmed; or no specific event. */
  eventStatus: "confirmed" | "clear" | "none";
  /** c2: hours since publication. `rehash` marks a repeat of an older story. */
  ageHours: number;
  rehash: boolean;
  /** c3: earnings use beats; other news uses size relative to company size. */
  surprise: { kind: "earnings"; epsBeat: boolean; revenueBeat: boolean } | { kind: "other"; size: "large" | "moderate" | "small" };
  /** c4 */
  tonePositive: boolean;
  aboutFundamentals: boolean;
  /** c5: today's volume / 20-day average volume (null if unavailable). */
  volumeRatio: number | null;
  /** c6: analyst upgrade, or a non-routine insider purchase (Form 4), within the last 2 days. */
  expertConfirmation: boolean;
  /** c7 */
  avgDailyDollarVolume: number | null;
  minAvgDailyDollarVolume: number | null;
  gapPct: number | null; // |price move already seen|, as a fraction (0.08 = 8%)
  maxGapPct: number;
  /** c8: source trust 0.1-1.0 */
  sourceTrust: number;
}

export interface Score {
  c: [number, number, number, number, number, number, number, number];
  total: number;
  grade: "A" | "B" | "C";
  gate: "ok" | "c1_zero" | "c2_zero" | "proof_failed" | "negative";
}

export function gradeFor(total: number, c1: number, c2: number, thresholds = GRADES): "A" | "B" | "C" {
  if (total >= thresholds.a && c1 > 0 && c2 > 0) return "A";
  if (total >= thresholds.b) return "B";
  return "C";
}

export function scoreSignal(i: ScoreInput, thresholds = GRADES): Score {
  if (i.minAvgDailyDollarVolume == null) {
    throw new Error("Liquidity threshold (open decision 23) is not set; scoring is blocked.");
  }
  const zero: Score = { c: [0, 0, 0, 0, 0, 0, 0, 0], total: 0, grade: "C", gate: "ok" };
  // Items whose proof sentence is not in the article score 0.
  if (!i.proofVerified) return { ...zero, gate: "proof_failed" };
  // Only long trades on positive news: a negative event is never a trade.
  if (i.direction !== "positive") return { ...zero, gate: "negative" };

  const c1 = i.eventStatus === "confirmed" ? 20 : i.eventStatus === "clear" ? 10 : 0;
  const c2 = i.rehash ? 0 : i.ageHours < 12 ? 15 : i.ageHours < 24 ? 10 : i.ageHours < 48 ? 5 : 0;
  const c3 =
    i.surprise.kind === "earnings"
      ? i.surprise.epsBeat && i.surprise.revenueBeat ? 15 : i.surprise.epsBeat || i.surprise.revenueBeat ? 8 : 0
      : i.surprise.size === "large" ? 15 : i.surprise.size === "moderate" ? 8 : 0;
  const c4 = i.tonePositive && i.aboutFundamentals ? 10 : i.tonePositive ? 5 : 0;
  const c5 = i.volumeRatio == null ? 0 : i.volumeRatio >= 2 ? 10 : i.volumeRatio >= 1.5 ? 5 : 0;
  const c6 = i.expertConfirmation ? 10 : 0;
  const liquid = i.avgDailyDollarVolume != null && i.avgDailyDollarVolume >= i.minAvgDailyDollarVolume;
  const gappedTooMuch = i.gapPct != null && Math.abs(i.gapPct) > i.maxGapPct;
  const c7 = liquid && !gappedTooMuch ? 10 : 0;
  const trust = Math.min(1, Math.max(0.1, i.sourceTrust));
  const c8 = Math.round(trust * 10);

  const c: Score["c"] = [c1, c2, c3, c4, c5, c6, c7, c8];
  // Hard gate: condition 1 or 2 at 0 makes the total 0.
  if (c1 === 0) return { c, total: 0, grade: "C", gate: "c1_zero" };
  if (c2 === 0) return { c, total: 0, grade: "C", gate: "c2_zero" };
  const total = c.reduce((a, b) => a + b, 0);
  return { c, total, grade: gradeFor(total, c1, c2, thresholds), gate: "ok" };
}
