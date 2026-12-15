// Live extraction accuracy eval (phase 9): 10 hand-labelled headlines through the real Gemini call path.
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
console.log(`ticker ${tk}/10 (${tk * 10}%)  event type ${ev}/10 (${ev * 10}%)  ->  ${tk >= 9 && ev >= 8.5 ? "PASS" : "FAIL"} (bar: 90% / 85%)`);
