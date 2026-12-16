// Confirmation checks used by the scoreboard, all from approved sources (Alpaca, SEC EDGAR, PR Newswire):
// - ticker check: the ticker exists, is tradable on a US exchange, and is the company the story is about (bug 19);
// - condition 1: the event is confirmed in the company's own SEC 8-K, or in the company's own press release (bugs 17, 18);
// - condition 6: an analyst upgrade, or a non-routine open-market insider purchase on Form 4 (bugs 20, 21).

/** Words in company names that say nothing about which company it is. */
const STOP = new Set(("inc incorporated corp corporation co company companies ltd limited plc llc lp l p sa nv ag se spa ab asa oyj kk the class a b c " +
  "common stock shares share ordinary american depositary depository receipts receipt adr ads unsponsored sponsored new de holdings holding group " +
  "and of com trust reit").split(" "));
/** First words that many unrelated companies share: when a name starts with one, the next word must match too. */
const GENERIC = new Set("american general united first national international global new north south east west pacific atlantic royal".split(" "));
/** Brands and units whose parent is listed under another name. */
const ALIAS: Record<string, string[]> = {
  GOOGL: ["google", "youtube", "waymo", "deepmind"], GOOG: ["google", "youtube", "waymo", "deepmind"], META: ["facebook", "instagram", "whatsapp", "threads"],
  AMZN: ["aws", "whole", "zoox"], MSFT: ["github", "linkedin", "xbox", "azure"], BRK: ["berkshire"], "BRK.B": ["berkshire"], "BRK.A": ["berkshire"],
  JNJ: ["johnson"], PG: ["procter"], KO: ["coca"], XOM: ["exxon", "exxonmobil"], CVX: ["chevron"], UNH: ["unitedhealthcare", "optum"], TSM: ["tsmc", "taiwan"],
};

export const nameTokens = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/&/g, " ").replace(/'s\b/g, "").replace(/[^a-z0-9 ]/g, " ").split(/\s+/).filter((t) => t.length >= 2 && !STOP.has(t));

/** True when the company named in the story and the listed name of the ticker are the same company. */
export function namesMatch(storyCompany: string, listedName: string, ticker: string): boolean {
  const a = nameTokens(storyCompany); const b = nameTokens(listedName);
  if (!a.length || !b.length) return false;
  if ((ALIAS[ticker.toUpperCase()] ?? []).some((x) => a.includes(x))) return true;
  // The leading word must appear in the other name; if it is a generic word (Royal, American) the next word must appear instead.
  const lead = (x: string[], y: string[]) => (GENERIC.has(x[0]) && x.length >= 2 ? y.includes(x[1]) : y.includes(x[0]));
  return lead(a, b) || lead(b, a);
}

export interface Asset { name: string; exchange: string; tradable: boolean; status: string }
const US_EXCHANGES = new Set(["NYSE", "NASDAQ", "AMEX", "ARCA", "BATS"]);

/** Ticker check before scoring: exists, active, tradable, on a US exchange (not OTC), and the listed name is the story's company. */
export function checkTicker(ticker: string, company: string | null, title: string, asset: Asset | null): { ok: boolean; reason: string } {
  if (!asset) return { ok: false, reason: `ticker ${ticker} does not exist on Alpaca` };
  if (asset.status !== "active" || !asset.tradable) return { ok: false, reason: `ticker ${ticker} (${asset.name}) is not tradable` };
  if (!US_EXCHANGES.has(asset.exchange)) return { ok: false, reason: `ticker ${ticker} (${asset.name}) trades on ${asset.exchange}, not a US exchange` };
  const story = company?.trim() || "";
  if (story ? namesMatch(story, asset.name, ticker) : namesMatch(title, asset.name, ticker)) return { ok: true, reason: `ticker ${ticker} is ${asset.name}` };
  return { ok: false, reason: `ticker ${ticker} is ${asset.name}, but the story is about ${story || "another company"}` };
}

// ------------------------------------------------------------------ same-event test
const COMMON = new Set(("that this with from have has had will would been were their there which while also into over under about after before than then they them " +
  "said says today announced announces company companies inc corp year years quarter including according per share shares stock new its it's".split(" ")));
const keyOf = (w: string) => (/^\d/.test(w) ? w : w.slice(0, 6));
/** Key words of a proof sentence: numbers and content words, without the company's own name. */
export function keyWords(proof: string, company: string | null): string[] {
  const own = new Set(nameTokens(company ?? ""));
  const words = proof.toLowerCase().replace(/[,$%]/g, "").match(/[a-z][a-z-]{3,}|\d+(?:\.\d+)?/g) ?? [];
  return [...new Set(words.filter((w) => !COMMON.has(w) && !own.has(w)).map(keyOf))];
}
/** Share of the proof's key words found in `text` (0-1), and how many matched. */
export function overlap(proof: string, company: string | null, text: string) {
  const keys = keyWords(proof, company); const t = text.toLowerCase().replace(/[,$%]/g, "");
  const hit = keys.filter((k) => t.includes(k)).length;
  return { share: keys.length ? hit / keys.length : 0, hit };
}
const NOT_NAMES = new Set("the a an this that its it in on at for with as by from and of to has have had will is are was were said says today new".split(" "));
/** Names in the proof (capitalised words other than the company's own name) and its numbers: the specifics a matching document must contain. */
export function specifics(proof: string, company: string | null) {
  const own = new Set(nameTokens(company ?? ""));
  const names = [...new Set((proof.match(/\b[A-Z][A-Za-z0-9&@.'-]*/g) ?? []).map((w) => w.replace(/[.'-]+$/, "").replace(/'s$/, "")).filter((w) => w.length >= 2 && !NOT_NAMES.has(w.toLowerCase()) && !own.has(w.toLowerCase()) && !nameTokens(w).every((t) => own.has(t))))];
  const numbers = [...new Set(proof.replace(/,/g, "").match(/\d+(?:\.\d+)?/g) ?? [])];
  return { names, numbers };
}
const word = (t: string, w: string) => new RegExp(`(^|[^a-z0-9])${w.toLowerCase().replace(/[.*+?^${}()|[\]\\@]/g, "\\$&")}($|[^a-z0-9])`).test(t);
/** Same event: most key words match, every number appears as a whole number, and the story's own names appear (one may be missing when there are four or more). */
export const sameEvent = (proof: string, company: string | null, text: string) => {
  const o = overlap(proof, company, text); if (o.hit < 3 || o.share < 0.5) return false;
  const t = text.toLowerCase().replace(/,/g, ""); const { names, numbers } = specifics(proof, company);
  if (!numbers.every((n) => word(t, n))) return false;
  const missing = names.filter((n) => !word(t, n)).length;
  return missing === 0 || (names.length >= 4 && missing <= 1);
};

/** The text names the company (its leading name word, a listed-name word, or its ticker): an upgrade headline about another company does not count. */
export function mentionsCompany(text: string, names: (string | null | undefined)[], ticker: string): boolean {
  const t = ` ${text.toLowerCase().replace(/[^a-z0-9 ]/g, " ")} `;
  if (new RegExp(`(^|[^A-Za-z])${ticker.replace(".", "\\.")}([^A-Za-z]|$)`).test(text)) return true;
  if ((ALIAS[ticker.toUpperCase()] ?? []).some((a) => t.includes(` ${a} `))) return true;
  return names.some((n) => { const k = nameTokens(n ?? "")[0]; return !!k && k.length >= 3 && !GENERIC.has(k) ? t.includes(` ${k} `) : !!k && t.includes(` ${nameTokens(n ?? "").slice(0, 2).join(" ")} `); });
}

/** Condition 1 via the company's own press release: a PR Newswire release that carries the company's exchange tag and reports the same event. */
export function companyReleaseConfirms(ticker: string, company: string | null, proof: string, releases: { source_name: string; title: string; excerpt: string | null }[]): boolean {
  const tag = new RegExp(`\\((?:NYSE|NASDAQ|Nasdaq|NYSE American|NYSE Arca|NYSE MKT|Cboe)(?:\\s*:\\s*|\\s+)${ticker.replace(".", "\\.")}\\b`);
  return releases.some((r) => r.source_name === "PR Newswire" && tag.test(`${r.title} ${r.excerpt ?? ""}`) && sameEvent(proof, company, `${r.title} ${r.excerpt ?? ""}`));
}

/** Condition 6, analyst half: a headline or summary reporting an upgrade of this company (not a downgrade, not an initiation). */
export const UPGRADE = /\bupgrad(?:e|es|ed|ing)\b/i;
export const isUpgrade = (title: string, excerpt: string | null) => UPGRADE.test(title) || (UPGRADE.test(excerpt ?? "") && !/\bdowngrad/i.test(excerpt ?? ""));

/** Condition 6, insider half: a Form 4 open-market purchase (code P, shares acquired) not made under a pre-set 10b5-1 trading plan. */
export function form4HasOpenMarketBuy(xml: string): boolean {
  if (/<aff10b5One>\s*(1|true)\s*<\/aff10b5One>/i.test(xml)) return false; // routine: made under a pre-set trading plan
  for (const m of xml.match(/<nonDerivativeTransaction>[\s\S]*?<\/nonDerivativeTransaction>/g) ?? []) {
    if (/<transactionCode>\s*P\s*<\/transactionCode>/.test(m) && /<transactionAcquiredDisposedCode>\s*<value>\s*A\s*<\/value>/.test(m)) return true;
  }
  return false;
}

// ------------------------------------------------------------------ SEC EDGAR (8-K and Form 4)
/** 8-K items that report a business event (not just officer changes or exhibits). */
const EVENT_ITEMS = ["1.01", "2.01", "2.02", "7.01", "8.01"];
const strip = (html: string) => html.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, " ").replace(/<[^>]+>/g, " ").replace(/&#\d+;|&nbsp;|&amp;/g, " ").replace(/\s+/g, " ");

export interface Evidence { confirmed8k: string | null; insiderBuy: string | null }

export class EdgarChecks {
  private ua: string; private f: typeof fetch; private last = 0;
  private map: Promise<Map<string, number>> | null = null;
  constructor(env: Record<string, string | undefined> = process.env, f: typeof fetch = fetch) {
    this.ua = (env.SEC_USER_AGENT ?? "Anchorline Capital").trim().replace(/^"(.*)"$/, "$1"); this.f = f;
  }
  private async get(url: string): Promise<Response> { // SEC asks for at most 10 requests a second
    const wait = this.last + 120 - Date.now(); if (wait > 0) await new Promise((r) => setTimeout(r, wait)); this.last = Date.now();
    return this.f(url, { headers: { "User-Agent": this.ua } });
  }
  private async cik(ticker: string): Promise<number | null> {
    this.map ??= this.get("https://www.sec.gov/files/company_tickers.json").then(async (r) => {
      const j = (await r.json()) as Record<string, { cik_str: number; ticker: string }>;
      return new Map(Object.values(j).map((x) => [x.ticker.toUpperCase(), Number(x.cik_str)]));
    });
    return (await this.map).get(ticker.toUpperCase().replace(".", "-")) ?? (await this.map).get(ticker.toUpperCase()) ?? null;
  }
  /** Looks up the company's own filings from the last 2 days. Never throws: an EDGAR problem means "not confirmed". */
  async evidence(ticker: string, company: string | null, proof: string, now: Date): Promise<Evidence> {
    const out: Evidence = { confirmed8k: null, insiderBuy: null };
    try {
      const cik = await this.cik(ticker); if (!cik) return out;
      const r = await this.get(`https://data.sec.gov/submissions/CIK${String(cik).padStart(10, "0")}.json`); if (!r.ok) return out;
      const rec = ((await r.json()) as { filings: { recent: { form: string[]; filingDate: string[]; acceptanceDateTime: string[]; accessionNumber: string[]; primaryDocument: string[]; items: string[] } } }).filings.recent;
      const since = now.getTime() - 48 * 3600e3;
      const recent = rec.form.map((form, i) => ({ form, i, at: +new Date(rec.acceptanceDateTime[i] || `${rec.filingDate[i]}T23:59:59Z`) })).filter((x) => x.at >= since && x.at <= now.getTime() + 3600e3).slice(0, 25);
      const base = (i: number) => `https://www.sec.gov/Archives/edgar/data/${cik}/${rec.accessionNumber[i].replace(/-/g, "")}`;
      for (const x of recent.filter((y) => y.form === "8-K" && (rec.items[y.i] ?? "").split(",").some((it) => EVENT_ITEMS.includes(it.trim()))).slice(0, 3)) {
        const idx = await this.get(`${base(x.i)}/index.json`); if (!idx.ok) continue;
        const files = ((await idx.json()) as { directory: { item: { name: string }[] } }).directory.item.map((d) => d.name)
          .filter((n) => /\.htm$/i.test(n) && (n === rec.primaryDocument[x.i] || /ex-?99|dex99/i.test(n))).slice(0, 3);
        let text = ""; for (const n of files) { const d = await this.get(`${base(x.i)}/${n}`); if (d.ok) text += " " + strip(await d.text()).slice(0, 60000); }
        if (sameEvent(proof, company, text)) { out.confirmed8k = `${base(x.i)}/${rec.primaryDocument[x.i]}`; break; }
      }
      for (const x of recent.filter((y) => y.form === "4").slice(0, 6)) {
        const file = rec.primaryDocument[x.i].replace(/^xslF345X\d+\//, "");
        const d = await this.get(`${base(x.i)}/${file}`); if (!d.ok) continue;
        if (form4HasOpenMarketBuy(await d.text())) { out.insiderBuy = `${base(x.i)}/${file}`; break; }
      }
    } catch { /* EDGAR unavailable: nothing is confirmed */ }
    return out;
  }
}
