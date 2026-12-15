// Live extraction accuracy eval (phase 9): 30 hand-labelled headlines (10 at build time + 20 real ones from 15 Dec) through the real Gemini call path.
// Pass bar: ticker >= 90%, event type >= 85%. Run: node --experimental-strip-types --env-file=.env.local scripts/eval-extract.ts
import { MemoryStore, type NewsRow } from "../lib/store.ts";
import { extractBatch } from "../lib/extract.ts";

type Case = { title: string; excerpt: string; ticker: string | null; kind: RegExp };
const C: Case[] = [
  { title: "Apple posts record quarterly revenue, beats analyst estimates", excerpt: "Apple Inc (AAPL) reported quarterly revenue and earnings per share above Wall Street expectations.", ticker: "AAPL", kind: /earn|beat|result/i },
  { title: "FDA approves Vertex Pharmaceuticals' new cystic fibrosis therapy", excerpt: "Vertex Pharmaceuticals (VRTX) announced FDA approval of its latest treatment.", ticker: "VRTX", kind: /fda|approv|regulat/i },
  { title: "Lockheed Martin wins $2.1 billion Navy contract", excerpt: "Lockheed Martin Corp (LMT) was awarded a multi-year contract by the U.S. Navy.", ticker: "LMT", kind: /contract|award|win/i },
  { title: "Morgan Stanley upgrades Nvidia to overweight, raises price target", excerpt: "Analysts at Morgan Stanley raised their rating on NVIDIA Corp (NVDA).", ticker: "NVDA", kind: /upgrade|analyst|rating|target/i },
  { title: "Tesla CEO buys $10 million of company shares in open-market purchase", excerpt: "A Form 4 filing shows Tesla Inc (TSLA) insider purchase by its chief executive.", ticker: "TSLA", kind: /insider|purchase|buy|form 4/i },
  { title: "Boeing shares fall after regulators open new probe into 737 production", excerpt: "Boeing Co (BA) faces a fresh investigation by federal aviation regulators.", ticker: "BA", kind: /probe|investig|regulat|negative|legal/i },
  { title: "Fed holds interest rates steady, signals patience on cuts", excerpt: "The Federal Reserve left its benchmark rate unchanged at the conclusion of its meeting.", ticker: null, kind: /none|macro|fed|rate|general/i },
  { title: "Microsoft raises full-year guidance on strong cloud demand", excerpt: "Microsoft Corp (MSFT) lifted its annual outlook after cloud revenue growth accelerated.", ticker: "MSFT", kind: /guid|outlook|earn/i },
  { title: "Pfizer to acquire biotech firm in $5 billion deal", excerpt: "Pfizer Inc (PFE) agreed to buy a smaller drug developer in an all-cash transaction.", ticker: "PFE", kind: /acqui|merger|deal|m&a/i },
  { title: "Top five weekend travel tips for the holidays", excerpt: "Pack light, book early and check airline baggage rules before you fly.", ticker: null, kind: /none|general|no/i },
  // 20 real headlines from the live feeds on 15 Dec 2026 (Benzinga, CNBC, MarketWatch, PR Newswire, Google News), hand-labelled.
  { title: "Bank of America Securities Maintains Buy Rating on Bread Financial, Raises Price Target", excerpt: "Bank of America Securities analyst Mihir Bhatia has maintained a 'Buy' rating on Bread Financial (BFH) while increasing the price target to $132 from $115.", ticker: "BFH", kind: /analyst|target|rating|upgrade/i },
  { title: "Wells Fargo Adjusts Price Target on Rockwell Automation to $390", excerpt: "Wells Fargo analyst Stephen Tusa maintained a hold rating on Rockwell Automation while lowering the price target from $426 to $390.", ticker: "ROK", kind: /analyst|target|rating|downgrade/i },
  { title: "Stephens Adjusts Huntington Bancshares Price Target to $17 From $18", excerpt: "Stephens has revised its price target for Huntington Bancshares Incorporated, lowering it from $18 to $17.", ticker: "HBAN", kind: /analyst|target|rating|downgrade/i },
  { title: "Goldman Sachs Adjusts Cognex Price Target", excerpt: "Goldman Sachs has lowered its price target for Cognex Corporation from $87.00 to $73.00.", ticker: "CGNX", kind: /analyst|target|rating|downgrade/i },
  { title: "Keefe, Bruyette & Woods Downgrades Meritage Homes to Underperform", excerpt: "Keefe, Bruyette & Woods has downgraded Meritage Homes from Market Perform to Underperform, setting a price target of $57.", ticker: "MTH", kind: /downgrade|analyst|rating/i },
  { title: "Pfizer issues soft 2027 forecast, expecting $5 billion hit from patent expirations", excerpt: "The company specifically cited a $5 billion year-over-year revenue hit next year from the loss of exclusivity of certain older products.", ticker: "PFE", kind: /guid|forecast|outlook/i },
  { title: "Celldex Therapeutics Names Robert Mecca as Chief Financial Officer", excerpt: "Celldex Therapeutics has appointed Robert Mecca as its new Senior Vice President and Chief Financial Officer, effective January 4, 2027.", ticker: "CLDX", kind: /exec|management|appoint|leader|personnel|officer|hire/i },
  { title: "Palvella Therapeutics Doses First Patient in Phase 3 VIRTA Trial of QTORIN Rapamycin", excerpt: "Palvella Therapeutics has initiated dosing in its Phase 3 VIRTA clinical trial evaluating QTORIN rapamycin anhydrous gel.", ticker: "PVLA", kind: /trial|clinical|study|milestone/i },
  { title: "Bernstein Upgrades BellRing Brands to Outperform From Market Perform, Price Target is $23", excerpt: "Bernstein has upgraded BellRing Brands, Inc. from Market Perform to Outperform, setting a new price target of $23.", ticker: "BRBR", kind: /upgrade|analyst|rating/i },
  { title: "First Bancorp Declares Cash Dividend", excerpt: "The Board of Directors of First Bancorp (NASDAQ: FBNC) has declared a cash dividend on its common stock.", ticker: "FBNC", kind: /dividend|capital|return|payout/i },
  { title: "Why Oracle's earnings beat could bring good news for the AI trade", excerpt: "Oracle's second-quarter results showed investors that the company is executing quickly on building and bringing data centers online.", ticker: "ORCL", kind: /earn|beat|result/i },
  { title: "Kyndryl Launches AI-Powered Cybersecurity Service Using Anthropic's Claude Mythos", excerpt: "Kyndryl has introduced a new cybersecurity service designed for mission-critical systems, leveraging Anthropic's Claude Mythos AI model.", ticker: "KD", kind: /product|launch|service|announce/i },
  { title: "Baird Initiates Coverage on FactSet Research Systems With Neutral Rating", excerpt: "Baird has initiated coverage on FactSet Research Systems Inc. with a Neutral rating.", ticker: "FDS", kind: /analyst|coverage|rating|initiat/i },
  { title: "Morgan Stanley Adjusts PPL Corporation Price Target", excerpt: "Morgan Stanley has revised its price target for PPL Corporation from $43 to $41 while maintaining an Overweight rating.", ticker: "PPL", kind: /analyst|target|rating|downgrade/i },
  { title: "Exxon told senators a proposed oil windfall tax would raise fuel costs", excerpt: "CNBC reviewed six oil companies' replies to a Senate inquiry into Iran war profits. Exxon warned that an excessive windfall tax would raise fuel costs.", ticker: "XOM", kind: /regulat|policy|tax|politic|legal|government|legislat/i },
  { title: "GameStop Extends Stockholder Approval Deadline for Ryan Cohen Award", excerpt: "GameStop extends the stockholder approval deadline for its CEO performance award to 36 months.", ticker: "GME", kind: /govern|compens|award|exec|management|shareholder|corporate/i },
  { title: "Immunic, Inc. (IMUX) Securities Investigation Notice - Levi & Korsinsky", excerpt: "Levi & Korsinsky is investigating potential securities law violations at Immunic, Inc. after both pivotal Phase 3 ENSURE trials of its lead candidate failed.", ticker: "IMUX", kind: /legal|lawsuit|investig|litig|trial|clinical/i },
  { title: "Principal 401(k) customers can transact again after nearly two weeks of disruptions", excerpt: "Principal Financial Group on Tuesday said its core systems have been restored after a roughly 12-day outage.", ticker: "PFG", kind: /operat|outage|disrupt|restor|system|incident/i },
  { title: "The economy isn't doing Main Street many favors", excerpt: "Corporate profits are booming and the economy is growing, but everyday workers and small businesses don't feel like they're reaping the benefits.", ticker: null, kind: /none|macro|econom|general/i },
  { title: "A new Social Security proposal would raise taxes but also benefits for the most vulnerable", excerpt: "Sen. Jeff Merkley's proposal could extend the program's solvency another 50 years, one analysis says.", ticker: null, kind: /none|macro|policy|politic|legislat|general|government/i },
];
const store = new MemoryStore();
const items = C.map((c, i) => ({ id: `e${i}`, run_date: "2026-12-15", source_name: "eval", url: `https://eval.test/${i}`, title: c.title, published_at: new Date().toISOString(), excerpt: c.excerpt } as NewsRow & { id: string }));
const out = await extractBatch(store, items, {});
let tk = 0, ev = 0;
C.forEach((c, i) => {
  const e = out.get(`e${i}`); const t = e?.ticker ? String(e.ticker).toUpperCase() : null;
  const okT = c.ticker === null ? !t : t === c.ticker; const okE = c.kind.test(e?.event_type ?? "none");
  if (okT) tk++; if (okE) ev++;
  console.log(`${okT && okE ? "OK  " : "MISS"} ${c.title.slice(0, 55).padEnd(55)} ticker=${t ?? "-"} event=${e?.event_type ?? "-"}`);
});
const n = C.length, pt = (100 * tk) / n, pe = (100 * ev) / n;
console.log(`ticker ${tk}/${n} (${pt.toFixed(1)}%)  event type ${ev}/${n} (${pe.toFixed(1)}%)  ->  ${pt >= 90 && pe >= 85 ? "PASS" : "FAIL"} (bar: 90% / 85%)`);
const withSummary = [...out.values()].filter((e) => e.summary);
const kept = withSummary.filter((e) => e.summary !== e.proof_sentence).length;
console.log(`grounding: ${kept}/${withSummary.length} Gemini summaries kept as sourced; ${withSummary.length - kept} replaced by the article's own proof sentence`);
console.log(`tokens logged to llm_usage: ${store.llm.length} call(s)`);
