// Daily report (7:00 pm IST, every trading day). Numbers come from the database; Gemini writes only wording
// (and is rejected if it writes any number). Code verifies the finished email before it is sent.
import { unsupported } from "../grounding.ts";
import { z } from "zod";
import { PILOT } from "../../config/pilot.ts";
import { callGemini, wrapData, SYSTEM_GUARD, type GeminiOpts } from "../gemini.ts";
import { InvalidGrant, type Mail } from "../mail.ts";
import type { Store } from "../store.ts";
import { isTradingDay, sessionDate, tradingDayNumber, type CalDay } from "../time.ts";

export interface ReportCtx {
  store: Store; mail: Mail; now: Date; cal: CalDay[]; env?: Record<string, string | undefined>;
  fetchFn?: typeof fetch; gem?: Partial<GeminiOpts>; checkLinks?: boolean;
  /** Owner-run only: send an updated report even though today's has gone (the subject says "updated"). Never set by the scheduler. */
  resend?: boolean;
}

const usd = (n: number) => `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const signed = (n: number) => `${n >= 0 ? "+" : "-"}${usd(Math.abs(n))}`;
const hasDigit = (s: string) => /\d/.test(s);
export const numbersIn = (s: string) => (s.match(/\d[\d,]*\.?\d*/g) ?? []).map((x) => x.replace(/[,.]$/, ""));

/** The 8 scoreboard checks, named as in the statement, with their maximum points. */
export const CHECKS: [string, number][] = [["Specific, verified event", 20], ["Fresh news", 15], ["Size of the surprise", 15], ["Positive tone about fundamentals", 10],
  ["Unusual volume", 10], ["Expert confirmation", 10], ["Tradeable, not hype", 10], ["Source trust", 10]];
export interface ScoredLine { ticker: string; company: string | null; event: string; c: (number | null)[]; total: number; grade: string }
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const legend = () => `Columns: company, event, the ${CHECKS.length} checks (${CHECKS.map(([n, w], i) => `${i + 1} ${n} /${w}`).join("; ")}), total and grade. Grade A (${PILOT.gradeAMin} or more) is bought.`;

export interface PlannedLine { ticker: string; company: string | null; total: number; grade: string; reason: string; source: string; link: string | null }
export interface Facts {
  session: string; planned: PlannedLine[]; sold: { ticker: string; pnl: number; sellPrice: number; sellDate: string }[];
  open: { ticker: string; day: number }[]; value: number; cash: number; completed: number; quietReason: string | null; sourceNotes: string[]; scored: ScoredLine[];
}

export async function buildFacts(store: Store, session: string, cal: CalDay[]): Promise<Facts> {
  const [signals, trades, news] = [await store.signals(session), await store.trades(), await store.newsItems()];
  const planned = signals.filter((s) => s.decision === "planned").map((s) => ({
    ticker: s.ticker, company: s.company, total: s.total, grade: s.grade, reason: s.reason ?? "", source: s.source_name ?? "",
    link: news.find((n) => n.id === s.news_item_id)?.url ?? null,
  }));
  const last = await store.lastEmail("report");
  const sinceDate = last ? sessionDate(new Date(last.sent_at)) : "0000-00-00";
  const sold = trades.filter((t) => t.status === "closed" && t.sell_date && t.sell_date >= sinceDate && t.sell_price != null).map((t) => ({ ticker: t.ticker, pnl: t.pnl ?? 0, sellPrice: t.sell_price!, sellDate: t.sell_date! }));
  const open = trades.filter((t) => t.status === "open").map((t) => ({ ticker: t.ticker, day: tradingDayNumber(cal, t.buy_date ?? session, session) }));
  const pf = (await store.latestPortfolioBefore("9999-12-31"));
  const stopped = await store.getSetting<{ session: string; reason: string } | null>("extraction_stopped");
  let quietReason: string | null = null;
  if (!planned.length) {
    const graded = signals.filter((s) => s.decision !== "planned");
    quietReason = stopped?.session === session ? "the AI service that reads the news was unavailable, so no news could be assessed"
      : graded.length ? `${graded.length} candidate${graded.length > 1 ? "s were" : " was"} scored, but none reached Grade A or the rules rejected them`
      : "no news today passed the checks for a specific, fresh, verified event";
  }
  return { session, planned, sold, open, value: pf?.portfolio_value ?? PILOT.startingCash, cash: pf?.cash ?? PILOT.startingCash, completed: trades.filter((t) => t.status === "closed").length, quietReason, sourceNotes: [],
    scored: signals.map((s) => ({ ticker: s.ticker, company: s.company, event: s.event_type ?? "", c: [s.c1, s.c2, s.c3, s.c4, s.c5, s.c6, s.c7, s.c8], total: s.total, grade: s.grade })) };
}

const Wording = z.object({ intro: z.string(), why: z.array(z.object({ ticker: z.string(), sentence: z.string() })) });

async function wording(store: Store, f: Facts, ctx: ReportCtx) {
  const fallback = { intro: f.planned.length ? "Here is today's plan and where earlier trades stand." : "Nothing is being traded today.", why: new Map(f.planned.map((p) => [p.ticker, p.reason])) };
  try {
    const prompt = `Write the wording for a short daily email to an investment head. Return {"intro": string (one or two plain sentences), "why": [{"ticker": string, "sentence": string (one plain sentence rewording the reason)}]}. ` +
      `Use ONLY the facts given: add no fact, name, cause, claim or opinion that is not in them, and do not guess. Do NOT write any digits or numbers anywhere; they are added separately. No greeting or sign-off and no time-of-day words (the email is read in the evening in India); start with the substance.\n` + wrapData("facts", JSON.stringify({ planned: f.planned.map((p) => ({ ticker: p.ticker, company: p.company, reason: p.reason })), quiet: f.quietReason }));
    const w = await callGemini(store, Wording, { purpose: "report", system: SYSTEM_GUARD, prompt, fetchFn: ctx.fetchFn, env: ctx.env, ...ctx.gem });
    if (hasDigit(w.intro) || w.why.some((x) => hasDigit(x.sentence))) throw new Error("model wrote numbers");
    // Grounding: every name in Gemini's wording must come from the sourced facts; anything else uses the sourced reason.
    const allFacts = JSON.stringify({ planned: f.planned.map((p) => [p.ticker, p.company, p.reason, p.source]), quiet: f.quietReason });
    const introBad = unsupported(w.intro, allFacts);
    const why = new Map(f.planned.map((p) => [p.ticker, p.reason]));
    for (const x of w.why) {
      const p = f.planned.find((q) => q.ticker === x.ticker.toUpperCase()); if (!p) continue;
      const bad = unsupported(x.sentence, `${p.ticker} ${p.company ?? ""} ${p.reason} ${p.source ?? ""}`);
      if (bad.length) await store.audit("report", "unsourced wording dropped; sourced reason used", { ticker: p.ticker, unsupported: bad }); else why.set(p.ticker, x.sentence);
    }
    if (introBad.length) await store.audit("report", "unsourced intro dropped", { unsupported: introBad });
    return { intro: introBad.length ? fallback.intro : w.intro, why };
  } catch (e) {
    await store.audit("report", "wording fallback used", { error: String(e).slice(0, 160) });
    return fallback;
  }
}

export function renderBody(f: Facts, w: { intro: string; why: Map<string, string> }): { body: string; numbers: string[]; html: string } {
  const L: string[] = []; const numbers: string[] = [];
  const num = (s: string) => { numbers.push(...numbersIn(s)); return s; };
  L.push(w.intro, "");
  L.push("PLANNED BUYS");
  if (f.planned.length) for (const p of f.planned) {
    L.push(num(`- ${p.ticker}${p.company ? ` (${p.company})` : ""}: score ${p.total}, Grade ${p.grade}. ${w.why.get(p.ticker) ?? p.reason}`), `  Source: ${p.source}${p.link ? ` - ${p.link}` : ""}`);
  } else L.push(`- No trades planned today: ${f.quietReason ?? "no candidate reached Grade A"}.`);
  const head = L.length;
  // Today's scoring table: every candidate scored in this session, highest first (plain-text copy here; HTML table below).
  L.push("", "TODAY'S SCORING", num(legend()));
  if (f.scored.length) for (const r of f.scored) L.push(num(`- ${r.company ?? r.ticker} (${r.ticker}) | ${r.event || "-"} | ${r.c.map((x) => (x == null ? "-" : String(x))).join(", ")} | total ${r.total} | Grade ${r.grade}`));
  else L.push("- No candidates were scored today.");
  const mid = L.length;
  L.push("", "SOLD SINCE THE LAST REPORT");
  if (f.sold.length) for (const s of f.sold) L.push(num(`- ${s.ticker}: sold at ${usd(s.sellPrice)} on ${s.sellDate}, result ${signed(s.pnl)}`)); else L.push("- Nothing sold.");
  L.push("", "OPEN POSITIONS");
  if (f.open.length) for (const o of f.open) L.push(num(`- ${o.ticker}: day ${o.day} of ${PILOT.maxHoldTradingDays}`)); else L.push("- None.");
  L.push("", num(`Portfolio value: ${usd(f.value)}. Cash: ${usd(f.cash)}.`), num(`Completed trades: ${f.completed} of ${PILOT.targetCompletedTrades} targeted.`));
  L.push("", "Paper account only. This is a learning exercise and not investment advice.");
  return { body: L.join("\n"), numbers, html: renderHtml(L.slice(0, head), f, L.slice(mid)) };
}

const HEADINGS = new Set(["PLANNED BUYS", "SOLD SINCE THE LAST REPORT", "OPEN POSITIONS", "TODAY'S SCORING"]);
const linesToHtml = (lines: string[]) => lines.map((l) => (HEADINGS.has(l) ? `<h3 style="margin:18px 0 6px;font-size:14px">${esc(l)}</h3>` : l === "" ? "" : `<div>${esc(l).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>')}</div>`)).join("\n");

/** The whole email as HTML: the same code-written lines, with the scoring table as a real table. */
export function renderHtml(head: string[], f: Facts, tail: string[]): string {
  const th = (t: string, left = false) => `<th style="border:1px solid #ccc;padding:4px 6px;background:#f2f2f2;font-size:12px;text-align:${left ? "left" : "center"};vertical-align:bottom">${t}</th>`;
  const td = (t: string, left = false, extra = "") => `<td style="border:1px solid #ccc;padding:4px 6px;font-size:12px;text-align:${left ? "left" : "center"}${extra}">${t}</td>`;
  const header = `<tr>${th("Company", true)}${th("Event", true)}${CHECKS.map(([n, w]) => th(`${esc(n)}<br>(${w})`)).join("")}${th("Total<br>(100)")}${th("Grade")}</tr>`;
  const rows = f.scored.map((r) => `<tr>${td(`${esc(r.company ?? r.ticker)} (${esc(r.ticker)})`, true)}${td(esc(r.event || "-"), true)}${r.c.map((x) => td(x == null ? "-" : String(x))).join("")}` +
    `${td(`<b>${r.total}</b>`)}${td(`<b>${esc(r.grade)}</b>`, false, r.grade === "A" ? ";background:#e3f4e3" : "")}</tr>`).join("\n");
  const table = f.scored.length
    ? `<p style="font-size:12px;color:#555;margin:0 0 6px">Every company scored today, highest first. Grade A (${PILOT.gradeAMin} or more) is bought; B (${PILOT.gradeBMin}-${PILOT.gradeAMin - 1}) is watched; C is not traded.</p><table style="border-collapse:collapse">${header}\n${rows}</table>`
    : "<div>- No candidates were scored today.</div>";
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;color:#222">${linesToHtml(head)}<h3 style="margin:18px 0 6px;font-size:14px">TODAY'S SCORING</h3>${table}${linesToHtml(tail)}</div>`;
}

/** Before sending: every number in the code-written lines matches the database, Gemini's wording has no digits, every trade line has a source and a link. */
export function verifyReport(f: Facts, body: string, w: { intro: string; why: Map<string, string> }): string[] {
  const problems: string[] = [];
  if (hasDigit(w.intro)) problems.push("intro contains digits");
  const expected = new Set<string>([...f.planned.flatMap((p) => numbersIn(`${p.total}`)), ...f.sold.flatMap((s) => numbersIn(`${usd(s.sellPrice)} ${s.sellDate} ${signed(s.pnl)}`)),
    ...f.open.flatMap((o) => numbersIn(`${o.day} ${PILOT.maxHoldTradingDays}`)), ...numbersIn(`${usd(f.value)} ${usd(f.cash)} ${f.completed} ${PILOT.targetCompletedTrades}`), ...f.planned.flatMap((p) => numbersIn(p.reason)), ...numbersIn(f.quietReason ?? ""),
    ...numbersIn(legend()), ...f.scored.flatMap((r) => numbersIn(`${r.company ?? ""} ${r.ticker} ${r.event} ${r.c.filter((x) => x != null).join(" ")} ${r.total}`))]); // the quiet-day reason carries the candidate count from the database
  const bodyNums = body.split("\n").filter((l) => !l.startsWith("  Source:") && !l.includes("Source:")).flatMap(numbersIn);
  for (const n of bodyNums) if (!expected.has(n)) problems.push(`number ${n} is not from the database`);
  for (const p of f.planned) { if (!p.source) problems.push(`${p.ticker} has no source`); if (!p.link || !/^https?:\/\//.test(p.link)) problems.push(`${p.ticker} has no news link`); }
  return problems;
}

async function linkOpens(url: string, f: typeof fetch): Promise<boolean> {
  try { const r = await f(url, { method: "GET", redirect: "follow", headers: { "User-Agent": "Mozilla/5.0 (compatible; AnchorlineBot/1.0)" } }); return r.status === 200; } catch { return false; }
}

export async function runReport(ctx: ReportCtx) {
  const { store, mail, now, cal } = ctx; const env = ctx.env ?? process.env; const session = sessionDate(now);
  if (!isTradingDay(cal, session)) { await store.audit("report", "no email: market closed", { session }); return { sent: false, reason: "market closed" }; }
  const prior = await store.lastEmail("report");
  if (!ctx.resend && prior && sessionDate(new Date(prior.sent_at)) === session) { await store.audit("report", "skipped: today's report already sent", { session }); return { sent: false, reason: "already sent" }; }

  const facts = await buildFacts(store, session, cal);
  if (ctx.checkLinks !== false) for (const p of facts.planned) if (p.link && !(await linkOpens(p.link, ctx.fetchFn ?? fetch))) await store.audit("report", "news link did not open (HTTP 200)", { ticker: p.ticker, link: p.link });
  let w = await wording(store, facts, ctx);
  let { body, html } = renderBody(facts, w);
  let problems = verifyReport(facts, body, w);
  if (problems.length) { // fall back to the plain database wording and re-check
    await store.audit("report", "verification failed; plain wording used", { problems });
    w = { intro: facts.planned.length ? "Here is today's plan and where earlier trades stand." : "Nothing is being traded today.", why: new Map(facts.planned.map((p) => [p.ticker, p.reason])) };
    ({ body, html } = renderBody(facts, w)); problems = verifyReport(facts, body, w);
    if (problems.length) { await store.audit("report", "NOT SENT: verification failed", { problems }); await store.raiseAlert("report_failed_verification", problems.join("; ")); return { sent: false, reason: "verification failed" }; }
  }
  const subject = `Anchorline Capital daily report${ctx.resend ? " (updated)" : ""} - ${new Intl.DateTimeFormat("en-GB", { timeZone: "America/New_York", weekday: "short", day: "numeric", month: "short", year: "numeric" }).format(new Date(`${session}T12:00:00Z`))}`;
  const to = env.REPORT_TO!; const bcc = env.REPORT_BCC;
  try {
    let r; let usedBcc = !!bcc;
    try { r = await mail.send({ to, bcc, subject, text: body, html }); }
    catch (e) { if (e instanceof InvalidGrant || !bcc) throw e; usedBcc = false; await store.audit("report", "BCC failed; sending without it", { error: String(e).slice(0, 120) }); r = await mail.send({ to, subject, text: body, html }); } // a failed BCC never blocks the main email
    await store.logEmail({ kind: "report", recipients: usedBcc ? `${to}; bcc ${bcc}` : to, subject, body, gmail_id: r.id, status: "sent", sent_at: now.toISOString() });
    await store.clearAlert("invalid_grant"); await store.clearAlert("gmail_send_failed");
    await store.audit("report", "report sent", { session, gmail_id: r.id, planned: facts.planned.length });
    return { sent: true, subject };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    await store.logEmail({ kind: "report", recipients: to, subject, body, gmail_id: null, status: "failed", sent_at: now.toISOString() });
    await store.audit("report", "send failed", { error: msg });
    await store.raiseAlert(e instanceof InvalidGrant ? "invalid_grant" : "gmail_send_failed", e instanceof InvalidGrant ? "Mail access broke (invalid_grant): email is down until the refresh token is re-authorised. Trading continues." : `Daily report could not be sent: ${msg}`);
    return { sent: false, reason: msg };
  }
}
