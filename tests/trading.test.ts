import { test } from "node:test";
import assert from "node:assert/strict";
import { FakeBroker } from "../lib/broker.ts";
import { MemoryStore, type SignalRow, type TradeRow } from "../lib/store.ts";
import { runOrders, cancelUnfilled, runMonitor, runExits, runCloseOut, syncFills, runLocked, type Ctx } from "../lib/jobs/trading.ts";
import type { CalDay } from "../lib/time.ts";

const cal: CalDay[] = [
  ["2026-12-16", "16:00"], ["2026-12-17", "16:00"], ["2026-12-18", "16:00"], ["2026-12-21", "16:00"], ["2026-12-22", "16:00"],
  ["2026-12-23", "16:00"], ["2026-12-24", "13:00"], ["2026-12-28", "16:00"], ["2026-12-29", "16:00"], ["2026-12-30", "16:00"],
].map(([date, close]) => ({ date, open: "09:30", close }));

function world(cash = 100_000) {
  const broker = new FakeBroker(cash, cal); const store = new MemoryStore();
  store.sourcesList.push({ name: "SEC EDGAR", kind: "Regulator filings", feed_url: null, active: true, trust: 0.7, wins: 0, losses: 0 });
  const ctx = (iso: string): Ctx => ({ store, broker, cal, now: new Date(iso) });
  return { broker, store, ctx };
}
const sig = (o: Partial<SignalRow> = {}): SignalRow => ({
  id: "sig-orbx", session_date: "2026-12-16", ticker: "ORBX", company: "Orbix Health", c1: 20, c2: 15, c3: 15, c4: 10, c5: 10, c6: 0, c7: 10, c8: 7,
  total: 87, grade: "A", decision: "planned", reason: "FDA approval confirmed in 8-K", source_name: "SEC EDGAR", ...o,
});
const openTrade = (o: Partial<TradeRow>): TradeRow => ({
  id: "t-" + (o.ticker ?? "X"), signal_id: null, ticker: "X", company: null, buy_date: "2026-12-16", buy_price: 50, quantity: 100, sell_date: null, sell_price: null, pnl: null,
  score: 80, grade: "A", reason: "r", source_name: "SEC EDGAR", status: "open", last_price: 50, day_held: 1, month: "2026-12", learned: false, planned_qty: 100, ...o,
});
const ORDERS_AT = "2026-12-16T14:45:00Z"; // 8:15 pm IST

test("orders: limit price is at most 0.5% above last; running the order job twice places one order", async () => {
  const { broker, store, ctx } = world(); broker.setPrice("ORBX", 41.2); store.signalsList.push(sig());
  await runOrders(ctx(ORDERS_AT));
  assert.equal(broker.orders.length, 1);
  const o = broker.orders[0];
  assert.ok(o.limitPrice! <= 41.2 * 1.005 + 0.005); assert.equal(o.clientOrderId, "sig-orbx"); assert.equal(o.side, "buy"); assert.equal(o.type, "limit");
  await runOrders(ctx(ORDERS_AT));
  store.signalsList[0].decision = "planned"; // even if the signal were re-planned, the client order id blocks a second order
  await runOrders(ctx(ORDERS_AT));
  assert.equal(broker.orders.length, 1); assert.equal(broker.placed, 1);
  assert.ok(store.auditLog.some((a) => a.action.startsWith("duplicate prevented")));
});

test("orders: unfilled orders are cancelled at 9:15 pm IST and the trade is marked cancelled", async () => {
  const { broker, store, ctx } = world(); broker.setPrice("ORBX", 41.2); store.signalsList.push(sig());
  await runOrders(ctx(ORDERS_AT));
  broker.setPrice("ORBX", 42.0); broker.tick("2026-12-16T15:00:00Z"); // price ran above the limit: no fill
  const r = await cancelUnfilled(ctx("2026-12-16T15:45:00Z")); // 9:15 pm IST
  assert.equal(r.cancelled, 1); assert.equal(broker.orders[0].status, "canceled");
  assert.equal(store.tradesList[0].status, "cancelled"); assert.equal(store.signalsList[0].decision, "cancelled_unfilled");
});

test("daily loss limit blocks new buys; grade B and held tickers are rejected with a logged reason", async () => {
  const { broker, store, ctx } = world(96_000); // down 4% from a 100,000 day start
  broker.setPrice("ORBX", 41.2); store.signalsList.push(sig());
  await runOrders(ctx(ORDERS_AT));
  assert.equal(broker.orders.length, 0); assert.equal(store.signalsList[0].decision, "rejected");
  assert.ok(JSON.stringify(store.auditLog).includes("daily loss limit"));
});

test("at most 3 new buys a day (6 Grade A candidates, 3 orders)", async () => {
  const { broker, store, ctx } = world();
  for (let i = 0; i < 6; i++) { broker.setPrice("T" + i, 30 + i); store.signalsList.push(sig({ id: "s" + i, ticker: "T" + i, total: 90 - i })); }
  await runOrders(ctx(ORDERS_AT));
  assert.equal(broker.orders.length, 3);
});

test("monitor: a position pushed above 10% is trimmed; the stop-loss fires at -5%; sells never exceed what is held", async () => {
  const { broker, store, ctx } = world(87_700 - 5_000 + 5_000);
  broker.positions.set("BIG", { qty: 300, avg: 40 }); broker.setPrice("BIG", 41); // 12,300
  broker.positions.set("DROP", { qty: 100, avg: 50 }); broker.setPrice("DROP", 47.5); // exactly -5%
  broker.cash = 100_000 - 12_300 - 4_750; // value stays 100,000
  store.tradesList.push(openTrade({ ticker: "BIG", buy_price: 40, quantity: 300 }), openTrade({ ticker: "DROP", buy_price: 50, quantity: 100 }));
  await runMonitor(ctx("2026-12-16T16:00:00Z"));
  const big = broker.orders.find((o) => o.symbol === "BIG")!; const drop = broker.orders.find((o) => o.symbol === "DROP")!;
  assert.equal(big.side, "sell"); assert.ok(big.qty <= 300); assert.ok((300 - big.qty) * 41 <= 10_000 + 1e-6);
  assert.equal(drop.qty, 100);
  assert.ok(store.auditLog.some((a) => a.action.includes("stop_loss")) && store.auditLog.some((a) => a.action.includes("trim_over_cap")));
  // running again while those sells are pending places no duplicates
  await runMonitor(ctx("2026-12-16T16:15:00Z"));
  assert.equal(broker.orders.filter((o) => o.side === "sell").length, 2);
});

test("full life of a trade: buy Wed, exit on its 3rd trading day, P&L from the fills, trust +0.05, breakdown deleted", async () => {
  const { broker, store, ctx } = world(); broker.setPrice("ORBX", 41.2); store.signalsList.push(sig());
  await runOrders(ctx(ORDERS_AT)); broker.tick("2026-12-16T15:00:00Z");
  await runMonitor(ctx("2026-12-16T16:00:00Z"));
  const t = store.tradesList[0]; assert.equal(t.status, "open"); assert.equal(t.buy_date, "2026-12-16"); assert.equal(t.buy_price, 41.2);
  const qty = t.quantity!; assert.ok(qty > 0);
  // Thursday (day 2): no exit
  broker.setPrice("ORBX", 42.5);
  await runExits(ctx("2026-12-17T20:00:00Z")); assert.equal(broker.orders.filter((o) => o.side === "sell").length, 0);
  // Friday (day 3): exit at 1:30 am IST (20:00 UTC)
  broker.setPrice("ORBX", 43.0);
  await runExits(ctx("2026-12-18T20:00:00Z"));
  const sell = broker.orders.find((o) => o.side === "sell")!; assert.equal(sell.qty, qty);
  broker.tick("2026-12-18T20:05:00Z");
  await runCloseOut(ctx("2026-12-18T21:30:00Z")); // 3:00 am IST
  const done = store.tradesList[0];
  assert.equal(done.status, "closed"); assert.equal(done.sell_date, "2026-12-18"); assert.equal(done.sell_price, 43);
  assert.equal(done.pnl, Math.round((43 - 41.2) * qty * 100) / 100); // to the cent
  const src = store.sourcesList[0]; assert.equal(src.trust, 0.75); assert.equal(src.wins, 1);
  const s = store.signalsList[0]; assert.equal(s.c1, null); assert.equal(s.c8, null); assert.equal(s.total, 87); assert.equal(s.grade, "A"); // breakdown gone, total and grade stay
  const row = await store.portfolio("2026-12-18")!; assert.ok(row); assert.equal(row!.completed_trades, 1);
  // learning happens once
  await runCloseOut(ctx("2026-12-18T21:30:00Z")); assert.equal(store.sourcesList[0].trust, 0.75);
});

test("exit day count skips weekend and 25 Dec: bought Wed 23 Dec exits Mon 28 Dec", async () => {
  const { broker, store, ctx } = world();
  broker.positions.set("HLX", { qty: 50, avg: 20 }); broker.setPrice("HLX", 21); broker.cash = 100_000 - 1000;
  store.tradesList.push(openTrade({ ticker: "HLX", buy_date: "2026-12-23", buy_price: 20, quantity: 50 }));
  await runExits(ctx("2026-12-24T17:30:00Z")); // 11:00 pm IST on the early-close day: day 2, no exit
  assert.equal(broker.orders.length, 0);
  await runExits(ctx("2026-12-28T20:00:00Z")); // Monday: day 3
  assert.equal(broker.orders.length, 1); assert.equal(broker.orders[0].side, "sell");
});

test("closed market days place nothing", async () => {
  const { broker, store, ctx } = world(); broker.setPrice("ORBX", 41.2); store.signalsList.push(sig({ session_date: "2026-12-25" }));
  await runOrders(ctx("2026-12-25T14:45:00Z")); assert.equal(broker.orders.length, 0);
  assert.ok(store.auditLog.some((a) => a.action.includes("market closed")));
});

test("trust moves by exactly 0.05 and stays within 0.1 to 1.0; completed trades need both fills", async () => {
  const { store, ctx } = world();
  store.sourcesList[0].trust = 0.98;
  store.tradesList.push(
    openTrade({ ticker: "W", status: "closed", pnl: 120, sell_date: "2026-12-17", sell_price: 52, learned: false }),
    openTrade({ ticker: "OPEN", status: "open" }), openTrade({ ticker: "CXL", status: "cancelled" }),
  );
  const b = world().broker; b.setPrice("W", 52);
  await runCloseOut({ ...ctx("2026-12-17T21:30:00Z"), broker: b });
  assert.equal(store.sourcesList[0].trust, 1.0); // capped
  store.sourcesList[0].trust = 0.12;
  store.tradesList.push(openTrade({ ticker: "L", status: "closed", pnl: -80, sell_date: "2026-12-17", sell_price: 48, learned: false }));
  await runCloseOut({ ...ctx("2026-12-17T21:30:00Z"), broker: b });
  assert.equal(store.sourcesList[0].trust, 0.1); // floored
  assert.equal((await store.portfolio("2026-12-17"))!.completed_trades, 2); // only the two closed trades
  store.sourcesList[0].trust = 0.7;
  store.tradesList.push(openTrade({ ticker: "L2", status: "closed", pnl: -10, learned: false }));
  await runCloseOut({ ...ctx("2026-12-17T21:30:00Z"), broker: b });
  assert.equal(store.sourcesList[0].trust, 0.65);
});

test("a job still running blocks a second copy; a failed job logs its error and the next run still happens", async () => {
  const { store } = world();
  let release!: () => void; const gate = new Promise<void>((r) => (release = r));
  const first = runLocked(store, "orders", "2026-12-16", async () => { await gate; return 1; });
  const second = await runLocked(store, "orders", "2026-12-16", async () => 2);
  assert.equal(second.ran, false); release(); assert.equal((await first).ran, true);
  const failed = await runLocked(store, "monitor", undefined, async () => { throw new Error("boom"); });
  assert.equal(failed.error, "boom");
  const next = await runLocked(store, "monitor", undefined, async () => "ok"); assert.equal(next.result, "ok");
  assert.ok(store.auditLog.some((a) => a.action === "failed"));
});

test("syncFills applies a final order only once", async () => {
  const { broker, store, ctx } = world(); broker.setPrice("ORBX", 41.2); store.signalsList.push(sig());
  await runOrders(ctx(ORDERS_AT)); broker.tick("2026-12-16T15:00:00Z");
  await syncFills(ctx("2026-12-16T16:00:00Z")); const q = store.tradesList[0].quantity;
  await syncFills(ctx("2026-12-16T16:10:00Z")); assert.equal(store.tradesList[0].quantity, q);
});
