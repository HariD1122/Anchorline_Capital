// Grounding: text Gemini writes may only use names and numbers that appear in its sourced input.
// Anything else is treated as invented, and the caller falls back to the sourced text itself.

const norm = (s: string) => s.toLowerCase().replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, " ");

// Capitalised words that carry no factual claim on their own.
const PLAIN = new Set(("a an and the this that these those it its here there today no nothing none not our we us your you i " +
  "of on in at for to from by with as is are was were be been has have had will would can could should may might " +
  "paper account report daily planned buys buy sold open positions portfolio value cash completed trades trade grade score source " +
  "thank thanks please hello hi dear regards q pilot").split(" "));

// Ordinary words that often open a sentence; any other first word must be in the source like any name.
const STARTERS = new Set(("after before while despite following according however meanwhile also additionally overall besides furthermore moreover " +
  "shares stock stocks investors analysts traders markets market company companies firm firms revenue earnings sales profit profits results " +
  "one two three both each every all some several many most few another other such in on at for with as by from under over during since until " +
  "monitoring candidates updates update coverage summary key new recent latest current higher lower rising falling strong weak " +
  "is are was were will would can could should may might has have had do does did if when where why how what which who whose " +
  "they he she his her their them these those there here this that it its we our you your i a an the no nothing none not only just " +
  "officials regulators lawmakers executives leaders management board directors government shareholders customers").split(" "));

// Standard expansions of abbreviations: the long form is allowed when the short form is in the source.
// New names, places, dates or companies are never on this list, so they are still caught.
const ALIASES: Record<string, string[]> = {
  form: ["8-k", "10-k", "10-q", "form", "filing", "filer", "s-1", "13d", "13g"], filing: ["8-k", "10-k", "10-q", "filer", "form"],
  chief: ["ceo", "cfo", "coo", "cto", "cio", "chief"], executive: ["ceo", "executive", "exec"], financial: ["cfo", "financial", "finance"], operating: ["coo", "operating"], technology: ["cto", "technology", "tech"],
  officer: ["ceo", "cfo", "coo", "cto", "cio", "officer"], officers: ["ceo", "cfo", "coo", "cto", "officers"], ceo: ["chief executive"], cfo: ["chief financial"],
  senior: ["svp", "senior", "sr"], vice: ["svp", "evp", "vp", "vice"], president: ["svp", "evp", "vp", "president"], 
  u: ["us", "u.s", "united states", "american", "senat", "congress", "federal", "treasury", "nasdaq", "nyse", "social security"], us: ["u.s", "united states", "american", "senat", "congress", "federal", "treasury", "nasdaq", "nyse", "social security"], united: ["us", "u.s", "united"], states: ["us", "u.s", "states"], american: ["us", "u.s", "america"],
  washington: ["dc", "d.c", "washington", "white house", "congress", "senat", "lawmaker", "capitol"], congressional: ["congress", "senat", "lawmaker", "house"], policymakers: ["fed", "policy", "lawmaker", "officials"], wall: ["wall street", "analyst", "estimates", "consensus", "upgrade", "downgrade", "price target", "outperform", "underperform", "rating"], street: ["wall street", "street", "analyst", "estimates", "consensus", "upgrade", "downgrade", "price target", "outperform", "rating"],
  fda: ["food and drug"], food: ["fda"], drug: ["fda", "drug"], administration: ["fda", "administration"], sec: ["securities and exchange", "8-k", "10-k", "10-q", "filer"], securities: ["sec", "securities"], exchange: ["sec", "exchange"], commission: ["sec", "commission"],
  federal: ["fed", "federal"], central: ["fed", "federal reserve", "central bank", "ecb", "boj"], bank: ["fed", "bank", "ecb", "boj"], reserve: ["fed", "reserve"], fed: ["federal reserve"], eu: ["european union"], european: ["eu", "europe"], union: ["eu", "union"],
  ai: ["artificial intelligence", "a.i"], q: ["quarter", "q1", "q2", "q3", "q4"], quarter: ["q1", "q2", "q3", "q4", "quarter"], first: ["q1", "first"], second: ["q2", "second"], third: ["q3", "third"], fourth: ["q4", "fourth"],
};
const STATES: Record<string, string> = { alabama: "al", alaska: "ak", arizona: "az", arkansas: "ar", california: "ca", colorado: "co", connecticut: "ct", delaware: "de", florida: "fl", georgia: "ga", hawaii: "hi", idaho: "id", illinois: "il", indiana: "in", iowa: "ia", kansas: "ks", kentucky: "ky", louisiana: "la", maine: "me", maryland: "md", massachusetts: "ma", michigan: "mi", minnesota: "mn", mississippi: "ms", missouri: "mo", montana: "mt", nebraska: "ne", nevada: "nv", hampshire: "nh", jersey: "nj", mexico: "nm", york: "ny", carolina: "nc", dakota: "nd", ohio: "oh", oklahoma: "ok", oregon: "or", pennsylvania: "pa", rhode: "ri", island: "ri", tennessee: "tn", texas: "tx", utah: "ut", vermont: "vt", virginia: "va", wisconsin: "wi", wyoming: "wy" };
const hasToken = (src: string, t: string) => new RegExp(`(^|[^a-z0-9])${t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}($|[^a-z0-9])`).test(src);
const aliased = (word: string, src: string) => {
  const w = word.toLowerCase().replace(/'s$/, "").replace(/\./g, ""); // "U.S." -> "us"
  if (hasToken(src, w)) return true; // the same word without dots or possessive
  if ((ALIASES[w] ?? []).some((a) => src.includes(a))) return true;
  const st = STATES[w]; return !!st && (hasToken(src, st) || src.includes(w));
};

/** Initials of every run of 2-6 capitalised words in the source: "Amazon Web Services" gives AWS, so the abbreviation is not a new name. */
function acronyms(source: string): Set<string> {
  const out = new Set<string>(); const words = source.match(/[A-Za-z][A-Za-z&'-]*/g) ?? [];
  for (let i = 0; i < words.length; i++) {
    let ac = "";
    for (let j = i; j < Math.min(words.length, i + 6); j++) {
      const w = words[j]; if (/^(of|and|the|for|&)$/i.test(w) && ac) continue; if (!/^[A-Z]/.test(w)) break;
      ac += w[0].toLowerCase(); if (ac.length >= 2) out.add(ac);
    }
  }
  return out;
}
// A capitalised first word with an ordinary-word ending, followed by a lowercase word, is not a name ("Specific details", "Concerns about").
const COMMON_ENDING = /^[A-Z][a-z]+(ic|ns|ty|ety|ness|ance|ence|al|ive|ous|ful|able|ible|ant|ent)$/;

/** Names and numbers in `text` that do not appear in `source`. An empty list means the text is grounded. */
export function unsupported(text: string, source: string): string[] {
  const src = norm(source); const out: string[] = []; const initials = acronyms(source);
  for (const raw of text.match(/\d[\d,]*(?:\.\d+)?/g) ?? []) { const n = raw.replace(/,/g, ""); if (!src.replace(/,/g, "").includes(n)) out.push(raw); }
  for (const sentence of text.split(/(?<=[.!?])\s+|\n+/)) {
    const words = sentence.match(/[A-Za-z][A-Za-z.&'-]*/g) ?? [];
    words.forEach((w, i) => {
      const word0 = w.replace(/[.'-]+$/, ""); if (!word0) return;
      if (word0.includes("-")) { // AI-driven: only the capitalised parts are names
        const parts = word0.split("-").filter((p) => /^[A-Z]/.test(p) && !PLAIN.has(p.toLowerCase()));
        for (const p of parts) if (!src.includes(p.toLowerCase()) && !aliased(p, src)) out.push(p);
        return;
      }
      const word = word0;
      const isTicker = /^[A-Z]{2,6}$/.test(word);
      // A sentence's first word is capitalised anyway: it is checked too, unless it is a common opener.
      // Ordinary first words (Reaching, Resolving, Policymakers, Announced, Separately) are not names.
      const nextLower = /^[a-z]/.test(words[i + 1] ?? "");
      const ordinaryOpener = /^[A-Z][a-z]+(ing|ed|ly|ers|ors|ists|ments?|ions?|ies)$/.test(word) || STARTERS.has(word.toLowerCase()) || (COMMON_ENDING.test(word) && nextLower);
      const isName = /^[A-Z]/.test(word) && (i > 0 || isTicker || !ordinaryOpener);
      if (!isName || PLAIN.has(word.toLowerCase())) return;
      const stem = word.toLowerCase().replace(/'s$/, "").replace(/(ian|ean|an|s)$/, ""); // European ~ Europe, Tesla's ~ Tesla
      const bare = word.replace(/'s$/, "");
      if (/^[A-Z]{2,6}$/.test(bare) && initials.has(bare.toLowerCase())) return; // an abbreviation of a name in the source (AWS)
      if (!src.includes(bare.toLowerCase()) && !(stem.length >= 4 && src.includes(stem)) && !aliased(word, src)) out.push(word);
    });
  }
  return [...new Set(out)];
}

export const grounded = (text: string, source: string) => unsupported(text, source).length === 0;

/** Earnings-beat labels count only when the article itself says the company beat or topped expectations. */
export const BEAT_WORDS = /\b(beat|beats|beating|topped|tops|top(?:ped)? estimates|exceed(?:s|ed)?|surpass(?:es|ed)?|above (?:analyst |consensus |wall street )?(?:estimates|expectations|forecasts))\b/i;
