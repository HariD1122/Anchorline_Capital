// Extraction: Gemini labels each news item; code then checks the proof sentence really appears in the article.
import { z } from "zod";
import { callGemini, wrapData, SYSTEM_GUARD, type GeminiOpts } from "./gemini.ts";
import type { NewsRow, Store } from "./store.ts";

export const ExtractionItem = z.object({
  id: z.number().int(),
  ticker: z.string().nullable(),
  company: z.string().nullable(),
  event_type: z.string(),
  direction: z.enum(["positive", "negative", "neutral"]),
  about_fundamentals: z.boolean(),
  tone_positive: z.boolean(),
  earnings: z.object({ eps_beat: z.boolean().nullable(), revenue_beat: z.boolean().nullable() }).nullable(),
  size: z.enum(["large", "moderate", "small"]),
  is_rehash: z.boolean(),
  summary: z.string(),
  proof_sentence: z.string(),
});
export const ExtractionBatch = z.object({ items: z.array(ExtractionItem) });
export type Extraction = z.infer<typeof ExtractionItem>;
import { BEAT_WORDS, unsupported } from "./grounding.ts";

/** Gemini sometimes writes a placeholder ("NULL", "N/A") instead of leaving the ticker empty: that is no ticker. */
export const cleanTicker = (t: string | null | undefined) => {
  const v = (t ?? "").toUpperCase().replace(/[^A-Z.]/g, "");
  return !v || /^(NULL|NONE|NA|N\.A|UNKNOWN|UNSURE|TBD|NIL|NOTICKER)$/.test(v) ? null : v;
};

const norm = (s: string) => s.toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, " ").trim();

/** The exact sentence must really appear in the article text (title plus excerpt); otherwise the item scores 0. */
export const proofVerified = (proof: string, article: { title: string; excerpt: string | null }) => {
  const p = norm(proof); if (p.length < 12) return false;
  return norm(`${article.title}. ${article.excerpt ?? ""}`).includes(p);
};

const INSTRUCTIONS = `For each DATA item return one object in "items" with: id (the DATA id, as a number), ticker (US stock ticker the news is about, or null if unsure), company (name or null), ` +
  `event_type (short label such as "FDA approval", "earnings beat", "contract win", "analyst upgrade", "insider purchase", "none" if no specific event), direction ("positive", "negative" or "neutral" for the company's shareholders), ` +
  `about_fundamentals (true if the story is about earnings, revenue, products, contracts or regulatory outcomes), tone_positive (true if the wording is positive), ` +
  `earnings ({eps_beat, revenue_beat} booleans or null when not earnings news), size ("large"|"moderate"|"small" relative to the company's size), is_rehash (true if it repeats an older story), ` +
  `summary (2 plain sentences on what happened and why it matters), proof_sentence (the EXACT sentence copied word for word from the article that proves the event; empty string if none). Return {"items":[...]}.`;

export async function extractBatch(store: Store, items: (NewsRow & { id: string })[], opts: Partial<GeminiOpts> = {}) {
  const numbered = items.map((n, i) => ({ n, idx: i + 1 }));
  const prompt = `${INSTRUCTIONS}\n\n` + numbered.map(({ n, idx }) => wrapData(idx, `Source: ${n.source_name}\nPublished: ${n.published_at}\nTitle: ${n.title}\n${n.excerpt ?? ""}`)).join("\n");
  const res = await callGemini(store, ExtractionBatch, { purpose: "extraction", system: SYSTEM_GUARD, prompt, ...opts });
  const out = new Map<string, Extraction & { verified: boolean }>();
  for (const e of res.items) {
    const hit = numbered.find((x) => x.idx === e.id); if (!hit) continue;
    const article = `${hit.n.source_name}. ${hit.n.title}. ${hit.n.excerpt ?? ""}`;
    const verified = proofVerified(e.proof_sentence, hit.n);
    // The summary may only use names and numbers from the article; otherwise the verified proof sentence is shown instead.
    const notInSource = e.summary ? unsupported(e.summary, article) : [];
    if (notInSource.length) await store.audit("pipeline", "unsourced summary replaced by proof sentence", { title: hit.n.title.slice(0, 120), unsupported: notInSource });
    const summary = e.summary && !notInSource.length ? e.summary : verified ? e.proof_sentence : "";
    // An earnings beat counts only if the article itself says so.
    const saysBeat = BEAT_WORDS.test(article);
    const earnings = e.earnings ? { eps_beat: !!e.earnings.eps_beat && saysBeat, revenue_beat: !!e.earnings.revenue_beat && saysBeat } : e.earnings;
    out.set(hit.n.id, { ...e, summary, earnings, ticker: cleanTicker(e.ticker), verified });
  }
  return out;
}
