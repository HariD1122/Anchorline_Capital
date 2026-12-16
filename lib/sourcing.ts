// Fetch, parse and pre-filter news. The app fetches the news itself; Gemini only reads what it is handed.
import { XMLParser } from "fast-xml-parser";
import { PILOT } from "../config/pilot.ts";
import type { NewsRow, SourceRow } from "./store.ts";

const xml = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@_", textNodeName: "#text" });
const arr = <T>(x: T | T[] | undefined): T[] => (x == null ? [] : Array.isArray(x) ? x : [x]);
const txt = (v: unknown): string => (v == null ? "" : typeof v === "object" ? String((v as Record<string, unknown>)["#text"] ?? "") : String(v));
const clean = (s: string) => s.replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();

export interface RawItem { source_name: string; url: string; title: string; published_at: string; excerpt: string | null; ticker?: string | null }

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

/** Pre-filter in code: drop items older than 48 hours, with no title or link, duplicates by URL or near-identical headline; cap at 150. */
export function prefilter(items: RawItem[], now: Date, max = PILOT.maxItemsPerDay, windowHours = PILOT.newsWindowHours) {
  const cutoff = now.getTime() - windowHours * 3600e3;
  const seenUrl = new Set<string>(); const seenTitle = new Set<string>(); const kept: RawItem[] = [];
  const dropped = { old: 0, invalid: 0, duplicate: 0, capped: 0 };
  const key = (t: string) => t.toLowerCase().replace(/[^a-z0-9 ]/g, "").replace(/\s+/g, " ").trim().slice(0, 80);
  for (const i of [...items].sort((a, b) => +new Date(b.published_at) - +new Date(a.published_at))) {
    const t = +new Date(i.published_at);
    if (!i.url || !i.title) { dropped.invalid++; continue; }
    if (t < cutoff || t > now.getTime() + 3600e3) { dropped.old++; continue; }
    const u = i.url.replace(/[?#].*$/, ""); const k = key(i.title);
    if (seenUrl.has(u) || seenTitle.has(k)) { dropped.duplicate++; continue; }
    seenUrl.add(u); seenTitle.add(k);
    if (kept.length >= max) { dropped.capped++; continue; }
    kept.push(i);
  }
  return { kept, dropped };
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
        const start = new Date(now.getTime() - PILOT.newsWindowHours * 3600e3).toISOString();
        const r = await f(`${s.feed_url}?start=${encodeURIComponent(start)}&limit=50&sort=desc`, { headers: { "APCA-API-KEY-ID": env.ALPACA_API_KEY_ID ?? "", "APCA-API-SECRET-KEY": env.ALPACA_API_SECRET_KEY ?? "" } });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const j = (await r.json()) as { news: { headline: string; summary: string; url: string; created_at: string; symbols: string[] }[] };
        for (const n of j.news ?? []) items.push({ source_name: s.name, url: n.url, title: clean(n.headline), published_at: n.created_at, excerpt: clean(n.summary ?? "") || null, ticker: n.symbols?.[0] ?? null });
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
