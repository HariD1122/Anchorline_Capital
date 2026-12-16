// Orders, fills, monitoring, exits and close-out. Every decision, including each skip and
// its reason, goes to the audit log. A rule-engine approval is required for every buy.
import type { Broker, BrokerOrder } from "../broker.ts";
import { PILOT } from "../../config/pilot.ts";
import { approveBuy, dailyLossLimitHit, exitsDue, monitorActions, type Portfolio, type RiskConfig, DEFAULT_RISK } from "../rules.ts";
import { isFinal, type Store, type TradeRow } from "../store.ts";
import { isTradingDay, monthOf, sessionDate, tradingDayNumber, type CalDay } from "../time.ts";
import { gradeFor } from "../scoring.ts";
import type { SignalRow } from "../store.ts";

export interface OpeningCheck { opening?(ticker: string, session: string): Promise<{ gapPct: number | null; volumeRatio: number | null; avgDollarVolume: number | null; last: number | null } | null> }
export interface Ctx { store: Store; broker: Broker; now: Date; cal: CalDay[]; risk?: RiskConfig; market?: OpeningCheck }
const r2 = (n: number) => Math.round(n * 100) / 100;

/** Run a job under a lock so two copies never run at once; a failure is logged and the next run still happens. */
export async function runLocked<T>(store: Store, job: string, session: string | undefined, fn: () => Promise<T>): Promise<{ ran: boolean; result?: T; error?: string }> {
  const release = await store.lock(job, session);
  if (!release) { await store.audit(job, "skipped: another copy is still running"); return { ran: false }; }
  try {
    const result = await fn(); await release("done"); return { ran: true, result };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await store.audit(job, "failed", { error: msg }); await release("failed", msg); return { ran: true, error: msg };
  }
}

async function portfolioView(ctx: Ctx, session: string) {
  const [acct, bpos, open, pendingBuys, prev] = await Promise.all([
    ctx.broker.getAccount(), ctx.broker.getPositions(), ctx.store.trades("open"), ctx.store.orders({ side: "buy", openOnly: true }), ctx.store.latestPortfolioBefore(session),
  ]);
  const dayStartValue = prev?.portfolio_value ?? PILOT.startingCash;
  const positions = bpos.filter((p) => p.qty > 0).map((p) => {
    const t = open.find((x) => x.ticker === p.ticker);
    return { ticker: p.ticker, qty: p.qty, entryPrice: t?.buy_price ?? p.avgEntry, lastPrice: p.lastPrice };
  });
  // Open limit buys reserve cash, so count them against what is free to spend.
  const reserved = pendingBuys.reduce((a, o) => a + (o.quantity ?? 0) * (o.limit_price ?? 0), 0);
  const pf: Portfolio = { value: acct.equity, cash: acct.cash - reserved, positions, dayStartValue };
  return { pf, acct, open, dayStartValue };
}

// ------------------------------------------------------------------ re-check at the open (bug 24)
/** The 6:00 pm scores use the last completed session. At 8:15 pm IST the news has met the market, so conditions 5 and 7 are measured
 *  again: the first 15 minutes' volume against its own 20-day average, and the move since the previous close. Planned buys that fall
 *  below Grade A are dropped. Nothing is added: a Grade B that would reach Grade A is logged only, because every trade must be in the
 *  evening email. Done once per signal. */
export async function recheckAtOpen(ctx: Ctx, session: string) {
  if (!ctx.market?.opening) return;
  const { store } = ctx; let changed = 0;
  const done = new Set(((await store.getSetting<{ session: string; ids: string[] }>("open_recheck")) ?? { session: "", ids: [] as string[] }).ids);
  const todo = (await store.signals(session)).filter((s) => (s.decision === "planned" || s.decision === "watch") && s.c1 != null && !done.has(s.id));
  for (const s of todo) {
    const o = await ctx.market.opening(s.ticker, session).catch(() => null); done.add(s.id);
    if (!o) { await store.audit("orders", "open re-check skipped: no market data", { ticker: s.ticker }); continue; }
    const c5 = o.volumeRatio == null ? s.c5 ?? 0 : o.volumeRatio >= 2 ? 10 : o.volumeRatio >= 1.5 ? 5 : 0;
    const liquid = o.avgDollarVolume != null && PILOT.minAvgDailyDollarVolume != null && o.avgDollarVolume >= PILOT.minAvgDailyDollarVolume;
    const gapped = o.gapPct != null && Math.abs(o.gapPct) > PILOT.maxGapPct;
    const c7 = o.gapPct == null && o.avgDollarVolume == null ? s.c7 ?? 0 : liquid && !gapped ? 10 : 0;
    const total = (s.c1 ?? 0) + (s.c2 ?? 0) + (s.c3 ?? 0) + (s.c4 ?? 0) + c5 + (s.c6 ?? 0) + c7 + (s.c8 ?? 0);
    const grade = (s.c1 ?? 0) > 0 && (s.c2 ?? 0) > 0 ? gradeFor(total, s.c1 ?? 0, s.c2 ?? 0) : "C";
    const detail = { ticker: s.ticker, from: s.total, to: total, grade, gapPct: o.gapPct, openVolumeRatio: o.volumeRatio };
    // Only a buy that was in the emailed plan can be placed: the re-check may remove a planned buy, never add one.
    if (s.decision === "watch") { await store.audit("orders", grade === "A" ? "would reach Grade A at the open; not in the emailed plan, so watch only" : "re-checked at the open (watch)", detail); continue; }
    const patch: Partial<SignalRow> = { c5, c7, total, grade };
    if (grade !== "A") patch.decision = "rejected";
    if (c5 !== s.c5 || c7 !== s.c7) { await store.updateSignal(s.id, patch); changed++; }
    await store.audit("orders", patch.decision === "rejected" ? "dropped at the open: no longer Grade A" : "re-checked at the open", detail);
  }
  await store.setSetting("open_recheck", { session, ids: [...done] });
  return { changed };
}

// ------------------------------------------------------------------ orders (8:15 pm IST)
export async function runOrders(ctx: Ctx) {
  const { store, broker } = ctx; const risk = ctx.risk ?? DEFAULT_RISK;
  const session = sessionDate(ctx.now);
  if (!isTradingDay(ctx.cal, session)) { await store.audit("orders", "skipped: market closed", { session }); return { placed: 0 }; }
  const { pf } = await portfolioView(ctx, session);
  await recheckAtOpen(ctx, session);
  const todays = await store.signals(session);
  const day = {
    boughtToday: todays.filter((s) => ["ordered", "bought"].includes(s.decision)).map((s) => s.ticker),
    newBuysToday: todays.filter((s) => ["ordered", "bought"].includes(s.decision)).length,
  };
  let placed = 0;
  for (const s of todays.filter((x) => x.decision === "planned")) {
    // One order per signal: the signal id is the client order id.
    if (await store.orderByClientId(s.id)) { await store.audit("orders", "duplicate prevented: order already exists", { signal: s.id, ticker: s.ticker }); continue; }
    let last: number;
    try { last = await broker.getLastPrice(s.ticker); } catch (e) { await store.audit("orders", "skipped: no live price", { ticker: s.ticker, error: String(e) }); continue; }
    const d = approveBuy(
      { signalId: s.id, ticker: s.ticker, grade: s.grade, c1: s.c1 ?? 0, c2: s.c2 ?? 0, total: s.total, lastPrice: last, direction: "positive", reason: s.reason ?? "", sourceName: s.source_name ?? "" },
      pf, day, risk,
    );
    await store.audit("orders", d.approved ? "approved" : "rejected", { signal: s.id, ticker: s.ticker, reasons: d.reasons });
    if (!d.approved || !d.order) { await store.updateSignal(s.id, { decision: "rejected" }); continue; }
    const o = d.order;
    const trade = await store.insertTrade({
      signal_id: s.id, ticker: s.ticker, company: s.company, buy_date: null, buy_price: null, quantity: null, planned_qty: o.qty, sell_date: null, sell_price: null, pnl: null,
      score: s.total, grade: s.grade, reason: s.reason ?? "", source_name: s.source_name ?? "", status: "planned", last_price: last, day_held: null, month: monthOf(session),
    });
    // Record the order first (client id is unique), then send it; a retry can never double-order.
    await store.insertOrder({ trade_id: trade.id, alpaca_order_id: null, client_order_id: o.clientOrderId, side: "buy", limit_price: o.limitPrice, quantity: o.qty, status: "new", filled_price: null, filled_at: null });
    try {
      const bo = await broker.placeOrder({ symbol: o.symbol, side: "buy", qty: o.qty, type: "limit", limitPrice: o.limitPrice, clientOrderId: o.clientOrderId });
      await store.updateOrder(o.clientOrderId, { alpaca_order_id: bo.id, status: bo.status });
    } catch (e) {
      // The broker refused this order: close it out cleanly and carry on with the next buy (bug 25).
      const msg = e instanceof Error ? e.message : String(e);
      await store.updateOrder(o.clientOrderId, { status: "rejected" }); await store.updateTrade(trade.id, { status: "cancelled" }); await store.updateSignal(s.id, { decision: "rejected" });
      await store.audit("orders", "broker refused the order", { signal: s.id, ticker: s.ticker, error: msg.slice(0, 200) });
      continue;
    }
    await store.updateSignal(s.id, { decision: "ordered" });
    pf.cash -= o.qty * o.limitPrice; day.newBuysToday++; day.boughtToday.push(s.ticker); placed++;
  }
  return { placed };
}

// ------------------------------------------------------------------ fills
/** Pull order state from the broker and apply each order's effect to its trade exactly once, when the order becomes final. */
export async function syncFills(ctx: Ctx) {
  const { store, broker } = ctx; let changed = 0;
  for (const o of await store.orders({ openOnly: true })) {
    if (!o.alpaca_order_id) continue;
    const bo = await broker.getOrder(o.alpaca_order_id);
    if (bo.status === o.status && (bo.filledAvgPrice ?? null) === (o.filled_price ?? null)) continue; // a part-fill can grow without a status change
    await store.updateOrder(o.client_order_id, { status: bo.status, filled_price: bo.filledAvgPrice, filled_at: bo.filledAt });
    // A part-filled buy is a real position: open the trade now so the stop-loss and the 10% cap watch it (bug 27).
    if (!isFinal(bo.status) && o.side === "buy" && o.trade_id && bo.filledQty > 0) {
      await store.updateTrade(o.trade_id, { status: "open", buy_date: sessionDate(bo.filledAt ? new Date(bo.filledAt) : ctx.now), buy_price: bo.filledAvgPrice, quantity: bo.filledQty });
      await store.audit("orders", "buy part-filled", { client_order_id: o.client_order_id, qty: bo.filledQty, price: bo.filledAvgPrice });
      changed++; continue;
    }
    if (!isFinal(bo.status) || !o.trade_id) continue;
    changed++;
    const trade = (await store.trades()).find((t) => t.id === o.trade_id)!;
    await applyFinalOrder(ctx, trade, o.side, bo);
  }
  return { changed };
}

async function applyFinalOrder(ctx: Ctx, t: TradeRow, side: "buy" | "sell", bo: BrokerOrder) {
  const { store } = ctx; const fillDate = sessionDate(bo.filledAt ? new Date(bo.filledAt) : ctx.now);
  if (side === "buy") {
    if (bo.filledQty > 0) {
      await store.updateTrade(t.id, { status: "open", buy_date: fillDate, buy_price: bo.filledAvgPrice, quantity: bo.filledQty });
      if (t.signal_id) await store.updateSignal(t.signal_id, { decision: "bought" });
      await store.audit("orders", "buy filled", { ticker: t.ticker, qty: bo.filledQty, price: bo.filledAvgPrice });
    } else {
      await store.updateTrade(t.id, { status: "cancelled" });
      if (t.signal_id) await store.updateSignal(t.signal_id, { decision: "cancelled_unfilled" });
      await store.audit("orders", "buy not filled", { ticker: t.ticker, status: bo.status });
    }
    return;
  }
  if (bo.filledQty <= 0 || bo.filledAvgPrice == null) return;
  const qtyLeft = Math.max(0, (t.quantity ?? 0) - bo.filledQty);
  const pnl = r2((t.pnl ?? 0) + (bo.filledAvgPrice - (t.buy_price ?? 0)) * bo.filledQty); // from the actual fills
  await store.updateTrade(t.id, qtyLeft === 0 ? { quantity: 0, pnl, status: "closed", sell_date: fillDate, sell_price: bo.filledAvgPrice } : { quantity: qtyLeft, pnl });
  await store.audit("orders", qtyLeft === 0 ? "position closed" : "position trimmed", { ticker: t.ticker, qty: bo.filledQty, price: bo.filledAvgPrice, pnl });
}

// ------------------------------------------------------------------ cancel unfilled (9:15 pm IST)
export async function cancelUnfilled(ctx: Ctx) {
  let n = 0;
  for (const o of await ctx.store.orders({ side: "buy", openOnly: true })) {
    if (!o.alpaca_order_id) continue;
    await ctx.broker.cancelOrder(o.alpaca_order_id); n++;
    await ctx.store.audit("orders", "cancelled unfilled buy", { client_order_id: o.client_order_id });
  }
  const s = await syncFills(ctx);
  return { cancelled: n, ...s };
}

async function sellOnce(ctx: Ctx, t: TradeRow, qty: number, clientId: string, reason: string, detail: string) {
  if ((await ctx.store.orders({ tradeId: t.id, side: "sell", openOnly: true })).length) {
    await ctx.store.audit("monitor", "skipped: a sell is already pending", { ticker: t.ticker, reason }); return false;
  }
  if (await ctx.store.orderByClientId(clientId)) return false;
  await ctx.store.insertOrder({ trade_id: t.id, alpaca_order_id: null, client_order_id: clientId, side: "sell", limit_price: null, quantity: qty, status: "new", filled_price: null, filled_at: null });
  const bo = await ctx.broker.placeOrder({ symbol: t.ticker, side: "sell", qty, type: "market", clientOrderId: clientId });
  await ctx.store.updateOrder(clientId, { alpaca_order_id: bo.id, status: bo.status });
  await ctx.store.audit("monitor", `sell placed: ${reason}`, { ticker: t.ticker, qty, detail });
  return true;
}

// ------------------------------------------------------------------ monitor (every 15 min)
export async function runMonitor(ctx: Ctx) {
  const { store, broker } = ctx; const risk = ctx.risk ?? DEFAULT_RISK;
  const session = sessionDate(ctx.now);
  if (!isTradingDay(ctx.cal, session)) { await store.audit("monitor", "skipped: market closed", { session }); return { sells: 0 }; }
  await syncFills(ctx);
  const { pf, acct, open, dayStartValue } = await portfolioView(ctx, session);
  let sells = 0;
  for (const t of open) {
    const p = pf.positions.find((x) => x.ticker === t.ticker);
    if (p) await store.updateTrade(t.id, { last_price: p.lastPrice, day_held: tradingDayNumber(ctx.cal, t.buy_date ?? session, session) });
  }
  for (const a of monitorActions(pf, risk)) {
    const t = open.find((x) => x.ticker === a.ticker); if (!t) continue;
    const n = (await store.orders({ tradeId: t.id, side: "sell" })).length;
    if (await sellOnce(ctx, t, a.qty, `${t.id}-${a.reason}-${session}-${n}`, a.reason, a.detail)) sells++;
  }
  if (dailyLossLimitHit(pf, risk)) {
    for (const o of await store.orders({ side: "buy", openOnly: true })) if (o.alpaca_order_id) await broker.cancelOrder(o.alpaca_order_id);
    await store.audit("monitor", "daily loss limit hit: new buys stopped for the day", { value: pf.value, dayStart: dayStartValue });
  }
  if (acct.cash < 0) { await store.raiseAlert("cash_negative", `Cash is below zero (${acct.cash})`); await store.audit("monitor", "ALERT cash below zero", { cash: acct.cash }); }
  else if (acct.cash < risk.cashFloorPct * acct.equity) await store.audit("monitor", "cash below the floor: no new buys", { cash: acct.cash, floor: risk.cashFloorPct * acct.equity });
  await snapshot(ctx, session, acct.equity, acct.cash, dayStartValue);
  return { sells };
}

async function snapshot(ctx: Ctx, session: string, value: number, cash: number, dayStart: number) {
  const closed = (await ctx.store.trades("closed")).length;
  await ctx.store.upsertPortfolio({
    session_date: session, portfolio_value: r2(value), cash: r2(cash), day_pnl: r2(value - dayStart), total_pnl: r2(value - PILOT.startingCash),
    completed_trades: closed, running_cost: await ctx.store.costForSession(session),
  });
}

// ------------------------------------------------------------------ day-3 exits (1:30 am IST; 11:00 pm IST on an early close)
export async function runExits(ctx: Ctx) {
  const { store, broker } = ctx; const session = sessionDate(ctx.now);
  if (!isTradingDay(ctx.cal, session)) { await store.audit("exits", "skipped: market closed", { session }); return { sells: 0 }; }
  const open = await store.trades("open"); const bpos = await broker.getPositions(); let sells = 0;
  const due = exitsDue(open.map((t) => ({ ticker: t.ticker, qty: bpos.find((p) => p.ticker === t.ticker)?.qty ?? 0, dayNumber: tradingDayNumber(ctx.cal, t.buy_date ?? session, session) })));
  for (const a of due) {
    const t = open.find((x) => x.ticker === a.ticker)!;
    if (await sellOnce(ctx, t, Math.min(a.qty, t.quantity ?? a.qty), `${t.id}-day3-${session}`, "day3_exit", a.detail)) sells++;
  }
  await store.audit("exits", "exit run complete", { session, due: due.map((d) => d.ticker), sells });
  return { sells };
}

// ------------------------------------------------------------------ close-out and learning (3:00 am IST)
export async function runCloseOut(ctx: Ctx) {
  const { store } = ctx; const session = sessionDate(ctx.now);
  if (!isTradingDay(ctx.cal, session)) { await store.audit("closeout", "skipped: market closed", { session }); return { learned: 0 }; }
  await syncFills(ctx);
  let learned = 0;
  for (const t of (await store.trades("closed")).filter((x) => !x.learned)) {
    const src = await store.source(t.source_name);
    if (src && t.pnl != null && t.pnl !== 0) {
      const win = t.pnl > 0;
      const trust = Math.min(PILOT.trustMax, Math.max(PILOT.trustMin, r2(src.trust + (win ? PILOT.trustStep : -PILOT.trustStep))));
      await store.updateSource(src.name, { trust, wins: src.wins + (win ? 1 : 0), losses: src.losses + (win ? 0 : 1) });
      await store.audit("closeout", "source trust updated", { source: src.name, from: src.trust, to: trust, win });
    }
    // The 8-part breakdown is deleted when the trade closes; total score and grade stay on the trade.
    if (t.signal_id) await store.updateSignal(t.signal_id, { c1: null, c2: null, c3: null, c4: null, c5: null, c6: null, c7: null, c8: null });
    await store.updateTrade(t.id, { learned: true }); learned++;
  }
  const acct = await ctx.broker.getAccount();
  const prev = await store.latestPortfolioBefore(session);
  await snapshot(ctx, session, acct.equity, acct.cash, prev?.portfolio_value ?? PILOT.startingCash);
  await store.audit("closeout", "close-out complete", { session, learned });
  return { learned };
}
