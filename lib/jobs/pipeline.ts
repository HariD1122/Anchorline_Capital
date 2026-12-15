// Pre-market pipeline (6:00 pm IST): purge, fetch, filter, extract, score, rule-check, save the shortlist.
import { PILOT } from "../../config/pilot.ts";
import type { Broker } from "../broker.ts";
import { extractBatch, type Extraction } from "../extract.ts";
import { AllKeysFailed } from "../gemini.ts";
import { approveBuy, DEFAULT_RISK } from "../rules.ts";
import { scoreSignal } from "../scoring.ts";
import { fetchAll, prefilter, toNewsRow, type RawItem } from "../sourcing.ts";
import type { NewsRow, Store } from "../store.ts";
import { isTradingDay, monthOf, sessionDate, type CalDay } from "../time.ts";

export interface MarketStats { avgDollarVolume: number | null; volumeRatio: number | null; gapPct: number | null; lastClose: number | null }
export interface MarketData { stats(ticker: string): Promise<MarketStats | null> }

/** Alpaca free IEX daily bars: volume is approximate (open decision 21). */
export class AlpacaMarketData implements MarketData {
  private env: Record<string, string | undefined>; private f: typeof fetch;
  constructor(env: Record<string, string | undefined> = process.env, f: typeof fetch = fetch) { this.env = env; this.f = f; }
  async stats(ticker: string): Promise<MarketStats | null> {
    const start = new Date(Date.now() - 45 * 86400e3).toISOString().slice(0, 10);
    const r = await this.f(`${(this.env.ALPACA_DATA_URL ?? "https://data.alpaca.markets").replace(/\/+$/, "")}/v2/stocks/${encodeURIComponent(ticker)}/bars?timeframe=1Day&start=${start}&limit=40&feed=iex`, {
      headers: { "APCA-API-KEY-ID": this.env.ALPACA_API_KEY_ID ?? "", "APCA-API-SECRET-KEY": this.env.ALPACA_API_SECRET_KEY ?? "" },
    });
    if (!r.ok) return null;
    const bars = ((await r.json()) as { bars?: { c: number; v: number }[] }).bars ?? [];
    if (bars.length < 6) return null;
    const last = bars[bars.length - 1]; const prior = bars.slice(-21, -1);
    const avgV = prior.reduce((a, b) => a + b.v, 0) / prior.length;
    const avgDollar = prior.reduce((a, b) => a + b.v * b.c, 0) / prior.length;
    return { avgDollarVolume: avgDollar, volumeRatio: avgV > 0 ? last.v / avgV : null, gapPct: prior.length ? (last.c - prior[prior.length - 1].c) / prior[prior.length - 1].c : null, lastClose: last.c };
  }
}

export interface PipelineCtx { store: Store; broker: Broker; market: MarketData; now: Date; cal: CalDay[]; fetchFn?: typeof fetch; env?: Record<string, string | undefined>; gapMs?: number; sleep?: (ms: number) => Promise<void> }

const hoursSince = (iso: string, now: Date) => (now.getTime() - +new Date(iso)) / 3600e3;

export async function runPipeline(ctx: PipelineCtx) {
  const { store, now } = ctx; const session = sessionDate(now);
  if (!isTradingDay(ctx.cal, session)) { await store.audit("pipeline", "skipped: market closed", { session }); return { status: "closed" as const, shortlist: [] as string[] }; }

  // Resumable: progress is tracked so a timeout resumes instead of restarting (and never re-purges mid-run).
  const prog = await store.getSetting<{ session: string; stage: "fetched" | "complete" }>("pipeline_progress");
  if (prog?.session === session && prog.stage === "complete") { await store.audit("pipeline", "skipped: today's pipeline already complete", { session }); return { status: "complete" as const, shortlist: [] as string[] }; }
  const resume = prog?.session === session && prog.stage === "fetched";
  let rows: NewsRow[]; const fetchedErrors: { source: string; error: string }[] = [];
  if (resume) { rows = await store.newsItems(); await store.audit("pipeline", "resuming after interruption", { session, items: rows.length }); }
  else {
    // 1. Retention: delete the previous run's news before fetching new items. (On closed days we returned above, so the last run's news stays.)
    const purged = await store.purgeNews();
    await store.audit("pipeline", "purged previous news", { purged });
    // 2. Fetch (one failing source never stops the others), pre-filter, store.
    const sources = await store.activeSources();
    const fetched = await fetchAll(sources, now, ctx.fetchFn, ctx.env);
    for (const e of fetched.errors) { await store.audit("pipeline", "source unavailable", e); fetchedErrors.push(e); }
    const { kept, dropped } = prefilter(fetched.items, now);
    rows = await store.insertNews(kept.map((k: RawItem) => toNewsRow(k, session)));
    await store.audit("pipeline", "news ready", { fetched: fetched.items.length, kept: rows.length, dropped });
    await store.setSetting("pipeline_progress", { session, stage: "fetched" });
  }

  // 3. Extraction, 10 per call.
  const ex = new Map<string, Extraction & { verified: boolean }>();
  let extractionStopped: string | null = null;
  const todo = rows.filter((r) => !r.extraction) as (NewsRow & { id: string })[];
  for (let i = 0; i < todo.length; i += PILOT.itemsPerGeminiCall) {
    const batch = todo.slice(i, i + PILOT.itemsPerGeminiCall);
    try { for (const [id, e] of await extractBatch(store, batch, { fetchFn: ctx.fetchFn, env: ctx.env, minGapMs: ctx.gapMs, sleep: ctx.sleep })) { ex.set(id, e); await store.updateNews(id, { ticker: e.ticker ?? undefined, extraction: e }); } }
    catch (e) {
      if (e instanceof AllKeysFailed) { extractionStopped = e.message; await store.audit("pipeline", "extraction stopped for the day: all Gemini keys failed", { error: e.message }); break; }
      await store.audit("pipeline", "extraction batch skipped", { error: String(e).slice(0, 200) });
    }
  }
  if (extractionStopped) await store.setSetting("extraction_stopped", { session, reason: extractionStopped }); else await store.setSetting("extraction_stopped", null);

  // 4. Candidates: one per ticker (the newest positive, verified event).
  const byTicker = new Map<string, { row: NewsRow & { id: string }; e: Extraction & { verified: boolean } }>();
  const all = (await store.newsItems()) as (NewsRow & { id: string })[];
  for (const row of all) {
    const e = ex.get(row.id) ?? (row.extraction as (Extraction & { verified: boolean }) | undefined); if (!e) continue;
    const ticker = e.ticker ?? row.ticker ?? null;
    if (!ticker) continue; // items with no company or ticker are dropped
    const cur = byTicker.get(ticker);
    if (e.direction === "positive" && e.verified && (!cur || +new Date(row.published_at) > +new Date(cur.row.published_at))) byTicker.set(ticker, { row, e });
  }

  // 5. Score every candidate.
  const acct = await ctx.broker.getAccount(); const positions = await ctx.broker.getPositions();
  const prev = await store.latestPortfolioBefore(session);
  const pf = { value: acct.equity, cash: acct.cash, dayStartValue: prev?.portfolio_value ?? PILOT.startingCash, positions: positions.map((p) => ({ ticker: p.ticker, qty: p.qty, entryPrice: p.avgEntry, lastPrice: p.lastPrice })) };
  const day = { boughtToday: [] as string[], newBuysToday: 0 };
  const gradeA: { sigId: string; ticker: string; c1: number; c2: number; total: number; last: number; reason: string; source: string }[] = [];
  const scored: { signalId: string; ticker: string; total: number; grade: string; decision: string }[] = [];

  const already = new Set((await store.signals(session)).map((x) => x.ticker));
  for (const [ticker, { row, e }] of byTicker) {
    if (already.has(ticker)) continue;
    const src = (await store.source(row.source_name)) ?? { trust: PILOT.trustStart };
    const edgar8k = all.some((n) => n.source_name === "SEC EDGAR" && (n.ticker === ticker || ex.get(n.id!)?.ticker === ticker) && /^8-K/i.test(n.title));
    const upgrade = all.some((n) => (n.ticker === ticker || ex.get(n.id!)?.ticker === ticker) && /analyst/i.test(`${n.title} ${n.excerpt ?? ""}`) && /upgrad/i.test(n.title) && hoursSince(n.published_at, now) <= 48);
    const m = await ctx.market.stats(ticker).catch(() => null);
    const s = scoreSignal({
      proofVerified: e.verified, direction: "positive",
      eventStatus: edgar8k ? "confirmed" : e.event_type && e.event_type.toLowerCase() !== "none" ? "clear" : "none",
      ageHours: hoursSince(row.published_at, now), rehash: e.is_rehash,
      surprise: e.earnings ? { kind: "earnings", epsBeat: !!e.earnings.eps_beat, revenueBeat: !!e.earnings.revenue_beat } : { kind: "other", size: e.size },
      tonePositive: e.tone_positive, aboutFundamentals: e.about_fundamentals, volumeRatio: m?.volumeRatio ?? null, expertConfirmation: upgrade,
      avgDailyDollarVolume: m?.avgDollarVolume ?? null, minAvgDailyDollarVolume: PILOT.minAvgDailyDollarVolume, gapPct: m?.gapPct ?? null, maxGapPct: PILOT.maxGapPct, sourceTrust: Number(src.trust),
    });
    const reason = `${e.proof_sentence} (${e.event_type}; ${row.source_name})`;
    const decision = s.grade === "A" ? "pending" : s.grade === "B" ? "watch" : "no_trade";
    const sig = await store.insertSignal({
      session_date: session, ticker, company: e.company, event_type: e.event_type, proof_sentence: e.proof_sentence, summary: e.summary, news_item_id: row.id,
      c1: s.c[0], c2: s.c[1], c3: s.c[2], c4: s.c[3], c5: s.c[4], c6: s.c[5], c7: s.c[6], c8: s.c[7], total: s.total, grade: s.grade, decision, reason, source_name: row.source_name,
    });
    if (s.grade !== "A") await store.audit("pipeline", `not bought: grade ${s.grade}`, { ticker, total: s.total, gate: s.gate });
    scored.push({ signalId: sig.id, ticker, total: s.total, grade: s.grade, decision });
    if (s.grade === "A") gradeA.push({ sigId: sig.id, ticker, c1: s.c[0], c2: s.c[1], total: s.total, last: m?.lastClose ?? 0, reason, source: row.source_name });
  }
  // First rule-engine pass, highest score first (the same checks run again with live prices at 8:15 pm IST).
  for (const g of gradeA.sort((x, y) => y.total - x.total)) {
    const d = approveBuy({ signalId: g.sigId, ticker: g.ticker, grade: "A", c1: g.c1, c2: g.c2, total: g.total, lastPrice: g.last, direction: "positive", reason: g.reason, sourceName: g.source }, pf, day, DEFAULT_RISK);
    const decision = d.approved ? "planned" : "rejected";
    await store.updateSignal(g.sigId, { decision });
    scored.find((x) => x.signalId === g.sigId)!.decision = decision;
    await store.audit("pipeline", d.approved ? "shortlisted" : "rejected by rule engine", { ticker: g.ticker, total: g.total, reasons: d.reasons });
    if (d.approved) { day.newBuysToday++; day.boughtToday.push(g.ticker); pf.cash -= d.order!.qty * d.order!.limitPrice; }
  }
  const shortlist = scored.filter((x) => x.decision === "planned").map((x) => x.ticker);
  if (!extractionStopped) await store.setSetting("pipeline_progress", { session, stage: "complete" });
  await store.audit("pipeline", "pipeline complete", { session, month: monthOf(session), items: rows.length, candidates: byTicker.size, shortlist });
  return { status: "ok" as const, shortlist, sourceErrors: fetchedErrors, extractionStopped };
}
