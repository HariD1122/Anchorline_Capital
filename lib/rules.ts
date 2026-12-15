// Rule engine: approves or rejects every order before it reaches the broker.
// Enforces the hard rules in code. No email, page or setting can switch them off.
import { PILOT } from "../config/pilot.ts";

export interface RiskConfig {
  positionSizePct: number;
  maxPositionPct: number; // hard rule: never above 10%
  cashFloorPct: number;
  maxNewBuysPerDay: number;
  stopLossPct: number;
  dailyLossLimitPct: number;
  limitPriceMaxAbovePct: number;
}

export const DEFAULT_RISK: RiskConfig = {
  positionSizePct: PILOT.positionSizePct,
  maxPositionPct: PILOT.maxPositionPct,
  cashFloorPct: PILOT.cashFloorPct,
  maxNewBuysPerDay: PILOT.maxNewBuysPerDay,
  stopLossPct: PILOT.stopLossPct,
  dailyLossLimitPct: PILOT.dailyLossLimitPct,
  limitPriceMaxAbovePct: PILOT.limitPriceMaxAbovePct,
};

// The 10% cap is a hard rule: a mis-set config can lower it but never raise it.
const HARD_MAX_POSITION_PCT = 0.1;
const cap = (r: RiskConfig) => Math.min(r.maxPositionPct, HARD_MAX_POSITION_PCT);

export interface Position {
  ticker: string;
  qty: number;
  entryPrice: number;
  lastPrice: number;
}

export interface Portfolio {
  value: number; // total portfolio value (cash + positions)
  cash: number;
  positions: Position[];
  /** Portfolio value at the start of the session, for the daily loss limit. */
  dayStartValue: number;
}

export interface BuyCandidate {
  signalId: string;
  ticker: string;
  grade: "A" | "B" | "C";
  c1: number;
  c2: number;
  total: number;
  lastPrice: number;
  /** Direction of the news event. Only positive events can be bought. */
  direction: "positive" | "negative";
  reason: string;
  sourceName: string;
}

export interface BuyDecision {
  approved: boolean;
  reasons: string[]; // why rejected, or notes when approved
  order?: { side: "buy"; type: "limit"; timeInForce: "day"; symbol: string; qty: number; limitPrice: number; clientOrderId: string };
}

export interface DayState {
  boughtToday: string[]; // tickers already bought this session
  newBuysToday: number;
}

export const limitPriceFor = (last: number, r: RiskConfig = DEFAULT_RISK) =>
  Math.round(last * (1 + r.limitPriceMaxAbovePct) * 100) / 100;

/** The daily loss limit: stop new buys if the portfolio is down by the limit from the session start. */
export function dailyLossLimitHit(p: Portfolio, r: RiskConfig = DEFAULT_RISK): boolean {
  return p.dayStartValue > 0 && p.value <= p.dayStartValue * (1 - r.dailyLossLimitPct);
}

export function approveBuy(c: BuyCandidate, p: Portfolio, day: DayState, r: RiskConfig = DEFAULT_RISK): BuyDecision {
  const why: string[] = [];
  if (c.direction !== "positive") why.push("negative news is never a trade (no shorting)");
  if (c.grade !== "A" || c.c1 <= 0 || c.c2 <= 0) why.push(`not Grade A with conditions 1 and 2 passed (grade ${c.grade}, c1 ${c.c1}, c2 ${c.c2})`);
  if (p.positions.some((x) => x.ticker === c.ticker)) why.push("ticker already held");
  if (day.boughtToday.includes(c.ticker)) why.push("ticker already bought today");
  if (day.newBuysToday >= r.maxNewBuysPerDay) why.push(`daily cap of ${r.maxNewBuysPerDay} new buys reached`);
  if (dailyLossLimitHit(p, r)) why.push("daily loss limit hit; no new buys today");
  if (!(c.lastPrice > 0) || !(p.value > 0)) why.push("no valid price or portfolio value");
  if (!c.signalId?.trim() || !c.reason?.trim() || !c.sourceName?.trim()) why.push("every order must carry a signal id, a reason and a source name");
  if (why.length) return { approved: false, reasons: why };

  const limit = limitPriceFor(c.lastPrice, r);
  const floor = r.cashFloorPct * p.value;
  // Paid from cash only, never margin. Size is the smallest of: target size, hard cap, and cash above the floor.
  const budget = Math.min(r.positionSizePct * p.value, cap(r) * p.value, p.cash - floor);
  const qty = Math.floor(budget / limit);
  if (qty < 1) return { approved: false, reasons: ["not enough cash above the cash floor for one share at the limit price"] };

  const cost = qty * limit;
  // Defence in depth: re-check every invariant on the final numbers.
  if (cost > cap(r) * p.value + 1e-9) return { approved: false, reasons: ["position would exceed the 10% cap"] };
  if (p.cash - cost < floor - 1e-9) return { approved: false, reasons: ["cash after the buy would be below the cash floor"] };
  if (p.cash - cost < 0) return { approved: false, reasons: ["cash after the buy would be below zero"] };

  return {
    approved: true,
    reasons: [`size ${(cost / p.value * 100).toFixed(2)}% of portfolio, cash after buy ${(p.cash - cost).toFixed(2)}`],
    order: { side: "buy", type: "limit", timeInForce: "day", symbol: c.ticker, qty, limitPrice: limit, clientOrderId: c.signalId },
  };
}

export interface SellAction {
  ticker: string;
  qty: number;
  reason: "trim_over_cap" | "stop_loss" | "day3_exit";
  detail: string;
}

/** Monitoring: trim any position above the cap; sell any position that fell to the stop-loss. Never sells more than is held. */
export function monitorActions(p: Portfolio, r: RiskConfig = DEFAULT_RISK): SellAction[] {
  const out: SellAction[] = [];
  for (const pos of p.positions) {
    if (pos.qty <= 0) continue;
    if (pos.lastPrice <= pos.entryPrice * (1 - r.stopLossPct)) {
      out.push({ ticker: pos.ticker, qty: pos.qty, reason: "stop_loss", detail: `price ${pos.lastPrice} at or below ${(pos.entryPrice * (1 - r.stopLossPct)).toFixed(2)} (${(r.stopLossPct * 100).toFixed(0)}% below entry ${pos.entryPrice})` });
      continue;
    }
    const mv = pos.qty * pos.lastPrice;
    if (mv > cap(r) * p.value + 1e-9) {
      const excess = Math.ceil((mv - cap(r) * p.value) / pos.lastPrice);
      const qty = Math.min(pos.qty, Math.max(1, excess));
      out.push({ ticker: pos.ticker, qty, reason: "trim_over_cap", detail: `position is ${(mv / p.value * 100).toFixed(2)}% of portfolio, over the ${(cap(r) * 100).toFixed(0)}% cap` });
    }
  }
  return out;
}

/** Day-3 exits: sell every position whose trading-day number has reached the maximum hold. */
export function exitsDue(positions: { ticker: string; qty: number; dayNumber: number }[], maxHoldDays = PILOT.maxHoldTradingDays): SellAction[] {
  return positions
    .filter((x) => x.qty > 0 && x.dayNumber >= maxHoldDays)
    .map((x) => ({ ticker: x.ticker, qty: x.qty, reason: "day3_exit" as const, detail: `day ${x.dayNumber} of ${maxHoldDays}` }));
}
