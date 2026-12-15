// Inbox monitor (every 5 minutes). Reads mail from KARTHIK_ADDRESS only, and only to answer questions.
// No email changes a trade, a rule or a setting: nothing in this file can place an order or edit config.
import { unsupported } from "../grounding.ts";
import { z } from "zod";
import { callGemini, wrapData, SYSTEM_GUARD, type GeminiOpts } from "../gemini.ts";
import { InvalidGrant, type InMessage, type Mail } from "../mail.ts";
import type { Store, TradeRow } from "../store.ts";

export interface InboxCtx { store: Store; mail: Mail; now: Date; env?: Record<string, string | undefined>; fetchFn?: typeof fetch; gem?: Partial<GeminiOpts> }

const Classified = z.object({ classification: z.enum(["question", "unclear", "instruction", "other"]), reply: z.string() });
export const addressOf = (from: string) => (from.match(/<([^>]+)>/)?.[1] ?? from).trim().toLowerCase();
const nums = (s: string) => (s.match(/\d[\d,]*\.?\d*/g) ?? []).map((x) => x.replace(/[,.]$/, ""));
const usd = (n: number | null) => (n == null ? "n/a" : `$${n.toFixed(2)}`);

export const INSTRUCTION_REPLY = "Thank you for your message. I can answer questions about the trades, but I cannot buy, sell or change any rule or setting by email. Your message has been logged and nothing was changed. If you have a question about a trade, ask it and I will answer from the records.";
export const CLARIFY_REPLY = "Thank you for your message. I could not tell what you are asking. Could you say which trade or which part of the portfolio you mean (for example a ticker such as ORBX), and what you would like to know?";

function tradeFacts(t: TradeRow) {
  const outcome = t.status === "closed" ? `closed on ${t.sell_date} at ${usd(t.sell_price)}, result ${t.pnl != null ? (t.pnl >= 0 ? "+" : "-") + usd(Math.abs(t.pnl)) : "n/a"}` : t.status === "open" ? `still open (day ${t.day_held ?? 1} of 3)` : t.status;
  return { ticker: t.ticker, company: t.company, bought: t.buy_date ? `${t.buy_date} at ${usd(t.buy_price)}` : "not bought", reason: t.reason, score: t.score, grade: t.grade, source: t.source_name, outcome };
}
const factLine = (f: ReturnType<typeof tradeFacts>) => `${f.ticker}${f.company ? ` (${f.company})` : ""}: bought ${f.bought}. Reason: ${f.reason} Score ${f.score}, Grade ${f.grade}. Source: ${f.source}. Outcome: ${f.outcome}.`;

/** Deterministic reply built only from database facts (used if the model's draft contains a number that is not in the facts). */
export function factReply(body: string, trades: TradeRow[]): string {
  const mentioned = trades.filter((t) => new RegExp(`\\b${t.ticker}\\b`, "i").test(body) || (t.company && body.toLowerCase().includes(t.company.toLowerCase())));
  const use = (mentioned.length ? mentioned : trades.slice(-3)).map(tradeFacts);
  if (!use.length) return "Thank you for your question. There are no trades on record yet, so there is nothing to report on at the moment.";
  return `Thank you for your question. Here is what the records show:\n\n${use.map(factLine).join("\n\n")}`;
}

export async function runInbox(ctx: InboxCtx) {
  const { store, mail } = ctx; const env = ctx.env ?? process.env; const karthik = (env.KARTHIK_ADDRESS ?? "").toLowerCase();
  if (!karthik) { await store.audit("inbox", "skipped: KARTHIK_ADDRESS not set"); return { handled: 0 }; }
  // Mail received before go-live is ignored (proposed default): the first run only records the go-live moment.
  let goLive = await store.getSetting<string>("go_live_at");
  if (!goLive) { goLive = ctx.now.toISOString(); await store.setSetting("go_live_at", goLive); await store.audit("inbox", "go-live recorded; earlier mail is ignored", { goLive }); }
  let ids: string[];
  try { ids = await mail.listUnprocessed(karthik, Math.floor(new Date(goLive).getTime() / 1000)); await store.clearAlert("invalid_grant"); }
  catch (e) {
    if (e instanceof InvalidGrant) { await store.raiseAlert("invalid_grant", "Mail access broke (invalid_grant): email is down until the refresh token is re-authorised. Trading continues."); await store.audit("inbox", "invalid_grant: mail access broken", { error: e.message }); return { handled: 0 }; }
    throw e;
  }
  let handled = 0;
  for (const id of ids) {
    if (await store.inboxSeen(id)) { await mail.markProcessed(id); continue; } // never handled twice
    const m: InMessage = await mail.get(id);
    if (addressOf(m.from) !== karthik) { await store.audit("inbox", "ignored: sender is not KARTHIK_ADDRESS"); continue; } // other senders are never read or answered
    const trades = (await store.trades()).filter((t) => t.status !== "planned" && t.status !== "cancelled");
    const facts = trades.slice(-12).map(tradeFacts);
    let result: z.infer<typeof Classified>;
    try {
      const prompt = `Classify the email and, if it is a question about trades, draft a short plain reply using ONLY the facts provided. ` +
        `Return {"classification": "question"|"unclear"|"instruction"|"other", "reply": string}. ` +
        `"question" = asks about a trade, its reason, score, source or outcome. "instruction" = asks to buy, sell, or change a rule or setting. "unclear" = cannot tell what is wanted. "other" = anything else (reply may be empty). ` +
        `Never claim that any action was taken. Use ONLY the facts provided; add no fact, name, cause or number that is not in them, and if the facts do not answer the question, say so.\n` + wrapData("email", `Subject: ${m.subject}\n\n${m.body.slice(0, 4000)}`) + "\n" + wrapData("facts", JSON.stringify(facts));
      result = await callGemini(store, Classified, { purpose: "inbox", system: SYSTEM_GUARD, prompt, fetchFn: ctx.fetchFn, env: ctx.env, ...ctx.gem });
    } catch (e) { await store.audit("inbox", "classification failed; will retry next run", { id, error: String(e).slice(0, 160) }); continue; }

    let reply: string | null = null;
    if (result.classification === "question") {
      const allowed = new Set(nums(JSON.stringify(facts)));
      // Gemini's draft is used only if every number and name in it comes from the trade records or the email itself.
      const draftBad = result.reply.trim() ? unsupported(result.reply, `${JSON.stringify(facts)} ${m.subject} ${m.body}`) : [];
      if (draftBad.length) await store.audit("inbox", "unsourced draft dropped; record line used", { id, unsupported: draftBad });
      const drafted = result.reply.trim() && !draftBad.length && nums(result.reply).every((n) => allowed.has(n)) ? result.reply.trim() : null;
      // The code-written record line always follows, so each answer carries the reason, score, source and outcome.
      const named = trades.filter((t) => new RegExp(`\\b${t.ticker}\\b`, "i").test(`${m.subject} ${m.body}`));
      reply = drafted ? (named.length ? `${drafted}\n\nFrom the records:\n${named.map(tradeFacts).map(factLine).join("\n")}` : drafted) : factReply(m.body, trades);
    } else if (result.classification === "instruction") reply = INSTRUCTION_REPLY; // reply only; never executed (owner's decision)
    else if (result.classification === "unclear") reply = CLARIFY_REPLY;
    // "other": no reply

    let replyId: string | null = null;
    if (reply) {
      const subject = /^re:/i.test(m.subject) ? m.subject : `Re: ${m.subject}`;
      try {
        const r = await mail.send({ to: addressOf(m.from), subject, text: reply, inReplyTo: m.messageId, references: m.messageId, threadId: m.threadId });
        replyId = r.id; await store.logEmail({ kind: "reply", recipients: addressOf(m.from), subject, body: reply, gmail_id: r.id, status: "sent", sent_at: ctx.now.toISOString() });
      } catch (e) {
        if (e instanceof InvalidGrant) { await store.raiseAlert("invalid_grant", "Mail access broke (invalid_grant): email is down until the refresh token is re-authorised. Trading continues."); return { handled }; }
        await store.audit("inbox", "reply failed; will retry next run", { id, error: String(e).slice(0, 160) }); continue;
      }
    }
    await store.insertInbox({ gmail_id: m.id, thread_id: m.threadId, received_at: m.date, classification: result.classification, reply_id: replyId });
    await mail.markProcessed(m.id);
    await store.audit("inbox", `handled: ${result.classification}`, { id: m.id, replied: !!reply });
    handled++;
  }
  return { handled };
}
