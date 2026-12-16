// Fetch, parse and pre-filter news. The app fetches the news itself; Gemini only reads what it is handed.
import { XMLParser } from "fast-xml-parser";
import { PILOT } from "../config/pilot.ts";
import type { NewsRow, SourceRow } from "./store.ts";

const xml = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@_", textNodeName: "#text" });
const arr = <T>(x: T | T[] | undefined): T[] => (x == null ? [] : Array.isArray(x) ? x : [x]);
const txt = (v: unknown): string => (v == null ? "" : typeof v === "object" ? String((v as Record<string, unknown>)["#text"] ?? "") : String(v));
const clean = (s: string) => s.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();

export interface RawItem { source_name: string; url: string; title: string; published_at: string; excerpt: string | null; ticker?: string | null; symbols?: number }

export function parseFeed(body: string, sourceName: string): RawItem[] {
  const d = xml.parse(body);
  const out: RawItem[] = [];
  for (const it of arr(d?.rss?.channel?.item)) {
    const when = new Date(txt(it.pubDate) || txt(it["dc:date"])); if (isNaN(+when)) continue;
    out.push({ source_name: sourceName, url: txt(it.link).trim(), title: clean(txt(it.title)), published_at: when.toISOString(), excerpt: clean(txt(it.description)) || null });
  }
  for (const it of arr(d?.feed?.entry)) {
    const link = arr(it.link)[0]; const href = typeof link === "object" ? (link as Record<string, string>)["@_href"] : String(link ?? "");
    const when = new Date(txt(it.updated) || txt(it.published)); if (isNaN(+when)) continue;
    out.push({ source_name: sourceName, url: (href ?? "").trim(), title: clean(txt(it.title)), published_at: when.toISOString(), excerpt: clean(txt(it.summary)) || null });
  }
  return out.filter((i) => i.url && i.title);
}

/** Words that mark a specific company event (used only to choose which 150 items Gemini reads). */
export const EVENT_WORDS = /\b(upgrad\w*|beats?|raises?|raised|guidance|outlook|forecast|contract|award\w*|approv\w*|FDA|acquir\w*|acquisition|merger|partnership|agreement|record|earnings|results|revenue|dividend|buyback|repurchase|launch\w*|wins?|order|expan\w*|initiat\w*)\b/i;
const PRIMARY = new Set(["SEC EDGAR", "PR Newswire"]);
/** Headlines that report bad news: never a buy (long only), so they rank lower for the cap. */
export const NEGATIVE_WORDS = /\b(downgrad\w*|cuts?|lowers?|lowered|miss(?:es|ed)?|falls?|fell|plunges?|slumps?|sinks?|drops?|warns?|lawsuit|probe|recalls?|delay\w*|layoffs?|halts?)\b/i;

/** Ranks an item for the daily cap: company-specific event news first, then primary sources, then the same freshness bands as
 *  condition 2 (under 12 h, 12-24 h, 24-48 h). Market round-ups naming many companies rank last. */
export function rankItem(i: RawItem, now: Date): number {
  const hours = Math.max(0, (now.getTime() - +new Date(i.published_at)) / 3600e3);
  const band = hours < 12 ? 15 : hours < 24 ? 10 : 5;
  return (i.ticker ? 40 : 0) + (EVENT_WORDS.test(i.title) ? 25 : 0) + (PRIMARY.has(i.source_name) ? 10 : 0) - ((i.symbols ?? 1) > 3 ? 45 : 0) - (NEGATIVE_WORDS.test(i.title) ? 30 : 0) + band - hours / 100;
}

/** Pre-filter in code: drop items older than 48 hours, with no title or link, duplicates by URL or near-identical headline;
 *  then keep the best-ranked 150 (at most 4 per ticker), so the whole 48-hour window competes, not just the newest hour. */
export function prefilter(items: RawItem[], now: Date, max = PILOT.maxItemsPerDay, windowHours = PILOT.newsWindowHours) {
  const cutoff = now.getTime() - windowHours * 3600e3;
  const seenUrl = new Set<string>(); const seenTitle = new Set<string>(); const fresh: RawItem[] = [];
  const dropped = { old: 0, invalid: 0, duplicate: 0, capped: 0 };
  const key = (t: string) => t.toLowerCase().replace(/[^a-z0-9 ]/g, "").replace(/\s+/g, " ").trim().slice(0, 80);
  for (const i of [...items].sort((a, b) => +new Date(b.published_at) - +new Date(a.published_at))) {
    const t = +new Date(i.published_at);
    if (!i.url || !i.title) { dropped.invalid++; continue; }
    if (t < cutoff || t > now.getTime() + 3600e3) { dropped.old++; continue; }
    const u = i.url.replace(/[?#].*$/, ""); const k = key(i.title);
    if (seenUrl.has(u) || seenTitle.has(k)) { dropped.duplicate++; continue; }
    seenUrl.add(u); seenTitle.add(k); fresh.push(i);
  }
  // One story per company first (each further story of the same company ranks 30 lower), and a spread across the hours
  // (after 10 stories from the same hour, each further 10 rank 2 lower), so the 150 are not just the newest busy hour.
  const seen = new Map<string, number>(); const perHour = new Map<number, number>();
  const ranked = fresh.map((x) => ({ x, r: rankItem(x, now) })).sort((a, b) => b.r - a.r)
    .map(({ x, r }) => {
      const k = x.ticker ? seen.get(x.ticker) ?? 0 : 0; if (x.ticker) seen.set(x.ticker, k + 1);
      const hr = Math.floor((now.getTime() - +new Date(x.published_at)) / 3600e3); const j = perHour.get(hr) ?? 0; perHour.set(hr, j + 1);
      return { x, r: r - 30 * k - 2 * Math.floor(j / 10) };
    })
    .sort((a, b) => b.r - a.r);
  const perTicker = new Map<string, number>(); const kept: RawItem[] = [];
  for (const i of ranked.map((y) => y.x)) {
    const n = i.ticker ? perTicker.get(i.ticker) ?? 0 : 0;
    if (kept.length >= max || n >= 4) { dropped.capped++; continue; }
    if (i.ticker) perTicker.set(i.ticker, n + 1);
    kept.push(i);
  }
  kept.sort((a, b) => +new Date(b.published_at) - +new Date(a.published_at));
  return { kept, dropped };
}

/** Yahoo Finance is a per-company feed: fetched only for candidates, after extraction. Never throws. */
export async function fetchCandidateNews(src: { name: string; feed_url: string | null } | null, tickers: string[], now: Date, f: typeof fetch = fetch): Promise<RawItem[]> {
  if (!src?.feed_url || !src.feed_url.includes("{ticker}")) return [];
  const cutoff = now.getTime() - PILOT.newsWindowHours * 3600e3; const out: RawItem[] = [];
  await Promise.all(tickers.map(async (t) => {
    try {
      const r = await f(src.feed_url!.replace("{ticker}", encodeURIComponent(t)), { headers: { "User-Agent": "Mozilla/5.0 (compatible; AnchorlineBot/1.0)" } });
      if (!r.ok) return;
      for (const i of parseFeed(await r.text(), src.name)) if (+new Date(i.published_at) >= cutoff) out.push({ ...i, ticker: t });
    } catch { /* one company failing never stops the others */ }
  }));
  return out;
}

export interface FetchResult { items: RawItem[]; errors: { source: string; error: string }[] }

/** SEC filings: ticker comes from the CIK in the title, via SEC's public ticker file. */
async function secTickerMap(f: typeof fetch, ua: string): Promise<Map<number, string>> {
  const r = await f("https://www.sec.gov/files/company_tickers.json", { headers: { "User-Agent": ua } });
  if (!r.ok) throw new Error(`SEC tickers ${r.status}`);
  const j = (await r.json()) as Record<string, { cik_str: number; ticker: string }>;
  return new Map(Object.values(j).map((x) => [Number(x.cik_str), x.ticker]));
}

/** One failing source never stops the others: each is fetched in its own try/catch and reported. */
export async function fetchAll(sources: SourceRow[], now: Date, f: typeof fetch = fetch, env: Record<string, string | undefined> = process.env): Promise<FetchResult> {
  const items: RawItem[] = []; const errors: FetchResult["errors"] = [];
  const secUa = (env.SEC_USER_AGENT ?? "Anchorline Capital").trim().replace(/^"(.*)"$/, "$1"); // a quoted setting is sent without the quotes
  await Promise.all(sources.filter((s) => s.active).map(async (s) => {
    try {
      if (!s.feed_url) throw new Error("no feed configured");
      if (s.feed_url.includes("{ticker}")) return; // Yahoo is a per-ticker feed, fetched for candidates only
      if (s.name.startsWith("Alpaca News")) {
        // Page through the whole 48-hour window (50 per page), not just the newest page.
        const start = new Date(now.getTime() - PILOT.newsWindowHours * 3600e3).toISOString();
        let token = ""; let pages = 0;
        do {
          const r = await f(`${s.feed_url}?start=${encodeURIComponent(start)}&limit=50&sort=desc${token ? `&page_token=${encodeURIComponent(token)}` : ""}`, { headers: { "APCA-API-KEY-ID": env.ALPACA_API_KEY_ID ?? "", "APCA-API-SECRET-KEY": env.ALPACA_API_SECRET_KEY ?? "" } });
          if (!r.ok) { if (pages) break; throw new Error(`HTTP ${r.status}`); }
          const j = (await r.json()) as { news: { headline: string; summary: string; url: string; created_at: string; symbols: string[] }[]; next_page_token?: string | null };
          for (const n of j.news ?? []) items.push({ source_name: s.name, url: n.url, title: clean(n.headline), published_at: n.created_at, excerpt: clean(n.summary ?? "") || null, ticker: n.symbols?.length === 1 ? n.symbols[0] : null, symbols: n.symbols?.length ?? 0 });
          token = j.next_page_token ?? ""; pages++;
        } while (token && pages < 100);
        return;
      }
      const isSec = s.name === "SEC EDGAR";
      const r = await f(s.feed_url, { headers: { "User-Agent": isSec ? secUa : "Mozilla/5.0 (compatible; AnchorlineBot/1.0)" } });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      let parsed = parseFeed(await r.text(), s.name);
      if (isSec) {
        const map = await secTickerMap(f, secUa);
        parsed = parsed.map((p) => { const m = p.title.match(/\((\d{7,10})\)/); const t = m ? map.get(Number(m[1])) : undefined; return { ...p, ticker: t ?? null }; }).filter((p) => p.ticker); // only filings we can map to a listed ticker
      }
      items.push(...parsed);
    } catch (e) { errors.push({ source: s.name, error: e instanceof Error ? e.message : String(e) }); }
  }));
  return { items, errors };
}

export const toNewsRow = (i: RawItem, runDate: string): NewsRow => ({
  run_date: runDate, source_name: i.source_name, url: i.url, title: i.title, published_at: i.published_at, excerpt: i.excerpt, ticker: i.ticker ?? null,
});
