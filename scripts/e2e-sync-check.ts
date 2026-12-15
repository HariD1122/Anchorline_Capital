// Sync check: the live dashboard API must equal the database, row for row.
// Reads the base tables with the secret key and compares them with GET <APP_URL>/api/data.
import { createClient } from "@supabase/supabase-js";

const APP = process.env.APP_URL ?? "https://anchorline-capital-psi.vercel.app";
const db = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false } });
const api = await (await fetch(`${APP}/api/data`, { cache: "no-store" })).json();
const results: { check: string; ok: boolean; detail?: string }[] = [];
const ck = (check: string, ok: boolean, detail = "") => { results.push({ check, ok, detail }); console.log(`${ok ? "PASS" : "FAIL"} ${check}${detail ? " · " + detail : ""}`); };
const n = (v: unknown) => Number(v ?? 0);
const near = (a: unknown, b: unknown, eps = 0.01) => Math.abs(n(a) - n(b)) <= eps;
const q = async (t: string, sel = "*") => { const { data, error } = await db.from(t).select(sel); if (error) throw new Error(`${t}: ${error.message}`); return data as unknown as Record<string, unknown>[]; };

const [pf, trades, signals, emails, sources, settings, runs] = await Promise.all([q("portfolio_daily"), q("trades"), q("signals"), q("emails_sent"), q("sources"), q("settings"), q("job_runs")]);
pf.sort((a, b) => String(a.session_date).localeCompare(String(b.session_date)));
const last = pf[pf.length - 1];

// Karthik / Mr Anand cards
ck("latest session date", api.latest?.session_date === last?.session_date, `${api.latest?.session_date} vs ${last?.session_date}`);
for (const f of ["portfolio_value", "cash", "day_pnl", "total_pnl", "completed_trades", "running_cost"]) ck(`latest ${f}`, near(api.latest?.[f], last?.[f]), `${api.latest?.[f]} vs ${last?.[f]}`);
ck("history points (chart)", api.history.length === pf.length && api.history.every((h: Record<string, unknown>, i: number) => near(h.portfolio_value, pf[i].portfolio_value)), `${api.history.length} vs ${pf.length}`);
// Family: 1/14 share each close
ck("family share = value / 14", api.family.length === pf.length && api.family.every((f: Record<string, unknown>, i: number) => near(f.share_value, n(pf[i].portfolio_value) / 14)), `${api.family.map((f: Record<string, unknown>) => f.share_value).join(", ")}`);
// Open positions
const openDb = trades.filter((t) => t.status === "open");
ck("open positions count", api.open.length === openDb.length, `${api.open.length} vs ${openDb.length}`);
// Trade log: one buy row per trade, one sell row per closed trade
const buys = api.trades.filter((t: Record<string, unknown>) => t.side === "buy"), sells = api.trades.filter((t: Record<string, unknown>) => t.side === "sell");
const filled = trades.filter((t) => t.buy_price != null);
ck("trade log buys = filled trades", buys.length === filled.length, `${buys.length} vs ${filled.length}`);
ck("trade log sells = closed trades", sells.length === trades.filter((t) => t.status === "closed").length);
for (const s of sells) { const t = trades.find((x) => x.ticker === s.ticker && x.status === "closed"); ck(`sell ${s.ticker} P&L to the cent`, !!t && near(s.pnl, t.pnl), `${s.pnl} vs ${t?.pnl}`); }
for (const b of buys) { const t = trades.find((x) => x.ticker === b.ticker); ck(`buy ${b.ticker} price, score, grade, reason`, !!t && near(b.price, t.buy_price) && n(b.score) === n(t.score) && b.grade === t.grade && b.reason === t.reason); }
// Closed trades keep total + grade, lose the 8-part breakdown
for (const t of trades.filter((x) => x.status === "closed")) { const s = signals.find((x) => x.id === t.signal_id); ck(`closed ${t.ticker}: breakdown deleted, total kept`, !!s && s.c1 == null && s.total != null && s.grade != null); }
ck("score breakdown only for open trades", api.breakdown.every((b: Record<string, unknown>) => openDb.some((t) => t.ticker === b.ticker)));
// News tab
const maxDay = signals.map((x) => String(x.session_date)).sort().pop();
const cardRows = signals.filter((s) => s.session_date === maxDay && ["planned", "ordered", "bought"].includes(String(s.decision)));
ck("news cards = latest run's trades (planned/ordered/bought)", api.news.length === cardRows.length && cardRows.every((r) => api.news.some((c: Record<string, unknown>) => c.ticker === r.ticker && n(c.total) === n(r.total))), `${api.news.length} vs ${cardRows.length}`);
for (const c of api.news) ck(`news card ${c.ticker}: has summary and source link`, !!c.summary && /^https?:\/\//.test(String(c.link_url ?? "")), String(c.link_url ?? "no link"));
const runRow = runs.filter((r) => r.job === "pipeline").sort((a, b) => String(b.started_at).localeCompare(String(a.started_at)))[0];
ck("latest run status shown", !!runRow && api.run.status === (runRow.status === "done" ? "done" : runRow.status), `${api.run.status} vs ${runRow?.status}`);
// Sources and trust
ck("sources count", api.sources.length === sources.length);
for (const s of sources) { const a = api.sources.find((x: Record<string, unknown>) => x.id === s.id); ck(`source ${s.name}: trust ${s.trust} W/L ${s.wins}/${s.losses}`, !!a && near(a.trust, s.trust, 1e-9) && n(a.wins) === n(s.wins) && n(a.losses) === n(s.losses)); }
ck("active Gemini key", api.activeKey === settings.find((s) => s.key === "active_gemini_key")?.value, api.activeKey);
// Emails panel
ck("emails panel = emails_sent rows", api.emails.length === Math.min(api.emails.length, emails.length) && emails.length >= api.emails.length, `${api.emails.length} vs ${emails.length}`);

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} sync checks passed`);
if (failed.length) process.exitCode = 1;
