// Grounding: text Gemini writes may only use names and numbers that appear in its sourced input.
// Anything else is treated as invented, and the caller falls back to the sourced text itself.

const norm = (s: string) => s.toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, " ");

// Capitalised words that carry no factual claim on their own.
const PLAIN = new Set(("a an and the this that these those it its here there today no nothing none not our we us your you i " +
  "of on in at for to from by with as is are was were be been has have had will would can could should may might " +
  "paper account report daily planned buys buy sold open positions portfolio value cash completed trades trade grade score source " +
  "thank thanks please hello hi dear regards q pilot").split(" "));

/** Names and numbers in `text` that do not appear in `source`. An empty list means the text is grounded. */
export function unsupported(text: string, source: string): string[] {
  const src = norm(source); const out: string[] = [];
  for (const raw of text.match(/\d[\d,]*(?:\.\d+)?/g) ?? []) { const n = raw.replace(/,/g, ""); if (!src.replace(/,/g, "").includes(n)) out.push(raw); }
  for (const sentence of text.split(/(?<=[.!?])\s+|\n+/)) {
    const words = sentence.match(/[A-Za-z][A-Za-z.&'-]*/g) ?? [];
    words.forEach((w, i) => {
      const word = w.replace(/[.'-]+$/, ""); if (!word) return;
      const isTicker = /^[A-Z]{2,6}$/.test(word);
      const isName = /^[A-Z]/.test(word) && (i > 0 || isTicker); // a sentence's first word is capitalised anyway
      if (!isName || PLAIN.has(word.toLowerCase())) return;
      const stem = word.toLowerCase().replace(/'s$/, "").replace(/(ian|ean|an|s)$/, ""); // European ~ Europe, Tesla's ~ Tesla
      if (!src.includes(word.toLowerCase().replace(/'s$/, "")) && !(stem.length >= 4 && src.includes(stem))) out.push(word);
    });
  }
  return [...new Set(out)];
}

export const grounded = (text: string, source: string) => unsupported(text, source).length === 0;

/** Earnings-beat labels count only when the article itself says the company beat or topped expectations. */
export const BEAT_WORDS = /\b(beat|beats|beating|topped|tops|top(?:ped)? estimates|exceed(?:s|ed)?|surpass(?:es|ed)?|above (?:analyst |consensus |wall street )?(?:estimates|expectations|forecasts))\b/i;
