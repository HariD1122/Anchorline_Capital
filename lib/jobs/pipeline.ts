// Pre-market pipeline (6:00 pm IST): purge, fetch, filter, extract, score, rule-check, save the shortlist.
import { PILOT } from "../../config/pilot.ts";
import type { Broker } from "../broker.ts";
import { extractBatch, type Extraction } from "../extract.ts";
import { AllKeysFailed } from "../gemini.ts";
import { approveBuy, DEFAULT_RISK } from "../rules.ts";
import { scoreSignal } from "../scoring.ts";
import { fetchAll, fetchCandidateNews, prefilter, toNewsRow, type RawItem } from "../sourcing.ts";
import { checkTicker, companyReleaseConfirms, isUpgrade, mentionsCompany, type Asset, type Evidence } from "../confirm.ts";
import type { NewsRow, Store } from "../store.ts";
import { isTradingDay, monthOf, sessionDate, type CalDay } from "../time.ts";

export interface MarketStats { avgDollarVolume: number | null; volumeRatio: number | null; gapPct: number | null; lastClose: number | null; liquidityFeed?: "sip" | "iex" }
/** Checks repeated at the 8:15 pm IST order time, once the news has met the market (bug 24). */
export interface OpeningStats { gapPct: number | null; volumeRatio: number | null; avgDollarVolume: number | null; last: number | null }
export interface MarketData {
  stats(ticker: string, newsAt?: string): Promise<MarketStats | null>;
  asset?(ticker: string): Promise<Asset | null>;
  opening?(ticker: string, session: string): Promise<OpeningStats | null>;
}

type Bar = { t: string; c: number; v: number };
const nyDate = (iso: string) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
const nyTime = (iso: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));

/** Alpaca market data. Liquidity and gap (condition 7) use full-market SIP daily bars; unusual volume (condition 5) uses IEX, as the statement names. */
export class AlpacaMarketData implements MarketData {
  private env: Record<string, string | undefined>; private f: typeof fetch; private asOf?: Date;
  /** `asOf` replays the data as it stood at a past moment (used only by the replay script). */
  constructor(env: Record<string, string | undefined> = process.env, f: typeof fetch = fetch, asOf?: Date) { this.env = env; this.f = f; this.asOf = asOf; }
  private h() { return { "APCA-API-KEY-ID": this.env.ALPACA_API_KEY_ID ?? "", "APCA-API-SECRET-KEY": this.env.ALPACA_API_SECRET_KEY ?? "" }; }
  private data() { return (this.env.ALPACA_DATA_URL ?? "https://data.alpaca.markets").replace(/\/+$/, ""); }
  private async bars(ticker: string, feed: "sip" | "iex", timeframe = "1Day", days = 45, limit = 40): Promise<Bar[] | null> {
    const now = this.asOf?.getTime() ?? Date.now();
    const start = new Date(now - days * 86400e3).toISOString().slice(0, 10);
    const end = new Date(now - (feed === "sip" ? 16 * 60e3 : 0)).toISOString(); // the free plan serves SIP data older than 15 minutes
    const r = await this.f(`${this.data()}/v2/stocks/${encodeURIComponent(ticker)}/bars?timeframe=${timeframe}&start=${start}&end=${encodeURIComponent(end)}&limit=${limit}&feed=${feed}`, { headers: this.h() });
    if (!r.ok) return null;
    return ((await r.json()) as { bars?: Bar[] }).bars ?? [];
  }
  /** Volume and liquidity use completed sessions only. The gap is the latest price (pre-market included) against the close before the news. */
  async stats(ticker: string, newsAt?: string): Promise<MarketStats | null> {
    const today = nyDate(new Date(this.asOf?.getTime() ?? Date.now()).toISOString());
    const iexAll = await this.bars(ticker, "iex");
    let sipAll = await this.bars(ticker, "sip"); let liquidityFeed: "sip" | "iex" = "sip";
    if (!sipAll || sipAll.filter((b) => nyDate(b.t) < today).length < 6) { sipAll = iexAll; liquidityFeed = "iex"; } // SIP refused: fall back so the run never breaks (logged by the pipeline)
    if (!sipAll) return null;
    const sip = sipAll.filter((b) => nyDate(b.t) < today); if (sip.length < 6) return null;
    const prior = sip.slice(-20);
    const avgDollar = prior.reduce((a, b) => a + b.v * b.c, 0) / prior.length;
    let volumeRatio: number | null = null;
    const iex = (iexAll ?? []).filter((b) => nyDate(b.t) < today);
    if (iex.length >= 6) { const il = iex[iex.length - 1]; const ip = iex.slice(-21, -1); const avgV = ip.reduce((a, b) => a + b.v, 0) / ip.length; volumeRatio = avgV > 0 ? il.v / avgV : null; }
    const latest = sipAll[sipAll.length - 1].c;
    const newsDay = newsAt ? nyDate(newsAt) : sip[sip.length - 1].t.slice(0, 10);
    const before = sip.filter((b) => nyDate(b.t) < newsDay); const ref = (before.length ? before[before.length - 1] : sip[sip.length - 2]).c;
    return { avgDollarVolume: avgDollar, volumeRatio, gapPct: ref ? (latest - ref) / ref : null, lastClose: latest, liquidityFeed };
  }
  async asset(ticker: string): Promise<Asset | null> {
    const r = await this.f(`https://paper-api.alpaca.markets/v2/assets/${encodeURIComponent(ticker)}`, { headers: this.h() });
    if (!r.ok) return null;
    const a = (await r.json()) as Asset; return { name: a.name, exchange: a.exchange, tradable: a.tradable, status: a.status };
  }
  /** At the order time: the move since the previous close (live price) and the first 15 minutes' volume against its own 20-day average. */
  async opening(ticker: string, session: string): Promise<OpeningStats | null> {
    const daily = (await this.bars(ticker, "sip")) ?? (await this.bars(ticker, "iex")); if (!daily) return null;
    const before = daily.filter((b) => nyDate(b.t) < session); if (before.length < 6) return null;
    const prevClose = before[before.length - 1].c; const prior = before.slice(-20);
    const avgDollar = prior.reduce((a, b) => a + b.v * b.c, 0) / prior.length;
    const lt = await this.f(`${this.data()}/v2/stocks/${encodeURIComponent(ticker)}/trades/latest?feed=iex`, { headers: this.h() });
    const last = lt.ok ? ((await lt.json()) as { trade?: { p: number } }).trade?.p ?? null : null;
    const q = (await this.bars(ticker, "iex", "15Min", 35, 10000)) ?? [];
    const opens = q.filter((b) => nyTime(b.t) === "09:30");
    const today = opens.find((b) => nyDate(b.t) === session); const past = opens.filter((b) => nyDate(b.t) < session).slice(-20);
    const avg = past.length ? past.reduce((a, b) => a + b.v, 0) / past.length : 0;
    return { gapPct: last != null ? (last - prevClose) / prevClose : null, volumeRatio: today && avg > 0 ? today.v / avg : null, avgDollarVolume: avgDollar, last };
  }
}

export interface PipelineCtx { store: Store; broker: Broker; market: MarketData; now: Date; cal: CalDay[]; edgar?: { evidence(ticker: string, company: string | null, proof: string, now: Date): Promise<Evidence> }; fetchFn?: typeof fetch; env?: Record<string, string | undefined>; gapMs?: number; sleep?: (ms: number) => Promise<void> }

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
  // Yahoo Finance is a per-company feed: fetched for today's candidates only, and used as extra evidence for condition 6.
  const pending = [...byTicker.keys()].filter((t) => !already.has(t));
  const yahoo = await fetchCandidateNews(await store.source("Yahoo Finance"), pending, now, ctx.fetchFn).catch(() => [] as RawItem[]);
  if (pending.length) await store.audit("pipeline", "candidate news fetched (Yahoo Finance)", { candidates: pending.length, items: yahoo.length });
  const tickerOf = (n: NewsRow & { id?: string }) => (n.id ? ex.get(n.id)?.ticker : undefined) ?? (n.extraction as Extraction | undefined)?.ticker ?? n.ticker;
  for (const [ticker, { row, e }] of byTicker) {
    if (already.has(ticker)) continue;
    // Ticker check: a wrong or untradable ticker is never scored, so it can never be bought (bug 19).
    let listedName: string | null = null;
    if (ctx.market.asset) {
      const asset = await ctx.market.asset(ticker).catch(() => undefined); listedName = asset?.name ?? null;
      if (asset !== undefined) {
        const tc = checkTicker(ticker, e.company, row.title, asset);
        if (!tc.ok) { await store.audit("pipeline", "dropped: ticker check failed", { ticker, company: e.company, reason: tc.reason }); continue; }
      }
    }
    const src = (await store.source(row.source_name)) ?? { trust: PILOT.trustStart };
    // Condition 1: confirmed in the company's own 8-K (content must match the event) or in its own press release.
    const ev: Evidence = ctx.edgar ? await ctx.edgar.evidence(ticker, e.company, e.proof_sentence, now) : { confirmed8k: null, insiderBuy: null };
    const feed8k = !ctx.edgar && all.some((n) => n.source_name === "SEC EDGAR" && tickerOf(n) === ticker && /^8-K/i.test(n.title));
    const release = companyReleaseConfirms(ticker, e.company, e.proof_sentence, all.filter((n) => hoursSince(n.published_at, now) <= 48));
    const confirmed = !!ev.confirmed8k || release || feed8k;
    // Condition 6: an analyst upgrade of this company in the last 2 days (any source, Yahoo included), or a non-routine insider purchase.
    const upgradeItem = [...all, ...yahoo].find((n) => (n.ticker === ticker || tickerOf(n as NewsRow & { id?: string }) === ticker) && isUpgrade(n.title, n.excerpt) && mentionsCompany(`${n.title} ${n.excerpt ?? ""}`, [e.company, listedName], ticker) && hoursSince(n.published_at, now) <= 48);
    const upgrade = !!upgradeItem || !!ev.insiderBuy;
    if (confirmed || upgrade) await store.audit("pipeline", "evidence found", { ticker, sec8k: ev.confirmed8k, companyRelease: release, upgrade: upgradeItem ? { title: upgradeItem.title, url: upgradeItem.url } : null, insiderBuy: ev.insiderBuy });
    const m = await ctx.market.stats(ticker, row.published_at).catch(() => null);
    if (m?.liquidityFeed === "iex") await store.audit("pipeline", "full-market volume unavailable; IEX used for liquidity", { ticker });
    const s = scoreSignal({
      proofVerified: e.verified, direction: "positive",
      eventStatus: confirmed ? "confirmed" : e.event_type && e.event_type.toLowerCase() !== "none" ? "clear" : "none",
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
