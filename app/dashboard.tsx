"use client";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { sampleData, tick } from "./demo";
import {
  AreaChart, CRITERIA, Count, ScoreRing, Sparkline, TickerTape, FAMILIES, Logo, Moon, START, Spark, Sun, dayLabel, istDay, istTime, longDay, num, pct, sgnUsd, tone, usd,
  type Data, type Row,
} from "./ui";

const TABS = [["karthik", "Karthik"], ["family", "Family"], ["anand", "Mr Anand"], ["news", "News"]] as const;
type Tab = (typeof TABS)[number][0];
const PILOT_START = "2026-12-16";
const TRADE_DECISIONS = new Set(["planned", "ordered", "bought", "rejected", "cancelled_unfilled"]);
const DECISION_LABEL: Record<string, string> = { planned: "planned", ordered: "ordered", bought: "bought", rejected: "rejected", cancelled_unfilled: "unfilled", watch: "watch", no_trade: "no trade", pending: "pending" };

export default function Dashboard() {
  const [tab, setTab] = useState<Tab>("karthik");
  const [theme, setTheme] = useState<"dark" | "light">("dark");
  const [demo, setDemo] = useState(false);
  const [live, setLive] = useState<Data | null>(null);
  const [sample, setSample] = useState<Data | null>(null);
  const [err, setErr] = useState("");

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- client-only reads after mount (storage, URL, timers)
    try { const t = localStorage.getItem("theme"); if (t === "light" || t === "dark") setTheme(t); } catch { /* storage blocked: stay dark */ }
    const h = location.hash.slice(1); if (TABS.some(([k]) => k === h)) setTab(h as Tab);
    if (new URLSearchParams(location.search).get("demo") === "1") setDemo(true);
  }, []);
  useEffect(() => { document.documentElement.dataset.theme = theme; }, [theme]);
  const flipTheme = () => { const n = theme === "dark" ? "light" : "dark"; setTheme(n); try { localStorage.setItem("theme", n); } catch { /* ignore */ } };
  const go = (t: Tab) => { setTab(t); history.replaceState(null, "", `${location.pathname}${location.search}#${t}`); };
  const setDemoMode = (on: boolean) => { setDemo(on); const u = new URL(location.href); if (on) u.searchParams.set("demo", "1"); else u.searchParams.delete("demo"); history.replaceState(null, "", u); };

  const load = useCallback(async () => {
    try { const r = await fetch("/api/data", { cache: "no-store" }); const j = await r.json(); if (!r.ok) throw new Error(j.error); setLive(j); setErr(""); }
    catch (e) { setErr(e instanceof Error ? e.message : "could not load"); }
  }, []);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- client-only reads after mount (storage, URL, timers)
  useEffect(() => { load(); const t = setInterval(load, 15000); return () => clearInterval(t); }, [load]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- client-only reads after mount (storage, URL, timers)
    if (!demo) return; setSample(sampleData());
    const t = setInterval(() => setSample((d) => (d ? tick(d) : d)), 2500); return () => clearInterval(t);
  }, [demo]);

  const d = demo ? sample : live;
  const navRef = useRef<HTMLElement>(null); const [ind, setInd] = useState({ left: 0, width: 0 });
  useEffect(() => {
    const place = () => { const b = navRef.current?.querySelector<HTMLElement>('[aria-selected="true"]'); if (b) setInd({ left: b.offsetLeft, width: b.offsetWidth }); };
    place(); document.fonts?.ready.then(place);
    const ro = new ResizeObserver(place); if (navRef.current) ro.observe(navRef.current);
    return () => ro.disconnect();
  }, [tab]);
  useEffect(() => {
    const move = (e: PointerEvent) => { const c = (e.target as Element | null)?.closest?.<HTMLElement>(".card"); if (!c) return; const r = c.getBoundingClientRect(); c.style.setProperty("--mx", `${e.clientX - r.left}px`); c.style.setProperty("--my", `${e.clientY - r.top}px`); };
    addEventListener("pointermove", move, { passive: true }); return () => removeEventListener("pointermove", move);
  }, []);
  const mailBroken = !!live?.alerts.some((a) => a.kind === "invalid_grant");

  return (
    <>
      <header className="bar"><div className="bar-in">
        <div className="logo"><Logo />Anchorline Capital</div>
        <nav ref={navRef} className="nav" role="tablist" aria-label="Dashboard tabs">
          <span className="ind" style={{ left: ind.left, width: ind.width }} aria-hidden="true" />
          {TABS.map(([k, n]) => <button key={k} role="tab" aria-selected={tab === k} onClick={() => go(k)}>{n}</button>)}
        </nav>
        <div className="spacer" />
        <span className="pill amber" title={demo ? "Numbers are the owner's sample design, simulated to move" : "Live data from the paper account"}>
          {!demo && <span className="dot-live" style={{ background: "var(--warn)" }} />}Paper account<span className="long"> · {demo ? "sample data" : "live"}</span>
        </span>
        <button className="theme" onClick={flipTheme} aria-label="Toggle light and dark theme">{theme === "dark" ? <Moon /> : <Sun />}{theme === "dark" ? "Dark" : "Light"}</button>
      </div>
        {d && <TickerTape items={d.open.map((o) => ({ t: o.ticker, v: num(o.unrealised_pnl), p: num(o.unrealised_pct, (100 * num(o.unrealised_pnl)) / Math.max(1, (num(o.pct_of_portfolio) / 100) * num(d.latest?.portfolio_value, START))) }))} />}
      </header>

      {mailBroken && !demo && <div className="page" style={{ paddingBottom: 0 }}><div className="banner"><b>Email is down.</b> Mail access broke (invalid_grant). Reports and replies pause until access is renewed. Trading continues.</div></div>}
      {err && !demo && <div className="page" style={{ paddingBottom: 0 }}><div className="banner">Could not load the latest data: {err}</div></div>}
      {!d ? <Skeleton /> : (
        <main key={tab + String(demo)}>
          {tab === "karthik" && <Karthik d={d} />}
          {tab === "family" && <Family d={d} />}
          {tab === "anand" && <Anand d={d} />}
          {tab === "news" && <News d={d} demo={demo} reload={load} />}
        </main>
      )}
      <footer className="foot">
        <span>Paper account only · not investment advice</span>
        <button onClick={() => setDemoMode(!demo)}>{demo ? "Back to live data" : "Preview with sample data"}</button>
        {d && <span>{demo ? "Sample ticks every 2.5 s" : `Live · refreshes every 15 s · ${istTime(d.asOf)} IST`}</span>}
      </footer>
    </>
  );
}

function Skeleton() {
  return <div className="page"><div className="skel" style={{ height: 34, width: 220, marginBottom: 24 }} /><div className="grid g4">{[0, 1, 2, 3].map((i) => <div key={i} className="skel" style={{ height: 110 }} />)}</div><div className="skel mt" style={{ height: 280 }} /></div>;
}

/* ---------- shared bits ---------- */
function months(d: Data) {
  const set = new Set<string>([...d.trades.map((t) => String(t.trade_date).slice(0, 7)), ...d.history.map((h) => String(h.session_date).slice(0, 7)), PILOT_START.slice(0, 7)]);
  return [...set].sort().reverse();
}
const monthName = (m: string) => new Date(`${m}-01T12:00:00Z`).toLocaleString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });

function MonthExport({ d, who }: { d: Data; who: "karthik" | "anand" }) {
  const ms = months(d); const [m, setM] = useState(ms[0]);
  return (
    <div className="controls">
      <span className="label">Month</span>
      <select className="sel" value={m} onChange={(e) => setM(e.target.value)} aria-label="Month">{ms.map((x) => <option key={x} value={x}>{monthName(x)}</option>)}</select>
      <a className="btn primary" href={`/api/export/${who}?month=${m}`}>Export PDF</a>
    </div>
  );
}

function valueSeries(d: Data) {
  const pts = [{ label: `${dayLabel(PILOT_START)} open`, value: START }];
  for (const h of d.history) pts.push({ label: `${dayLabel(h.session_date)} close`, value: num(h.portfolio_value) });
  return d.history.length ? pts : [];
}
function stageOf(d: Data) {
  const r = d.run;
  if (r.status === "running") return r.extracted < r.itemsRead ? 1 : 2;
  if (r.status === "done") return 5;
  if (r.status === "failed") return -1;
  return 0;
}

function AiStrip({ d, compact }: { d: Data; compact?: boolean }) {
  const r = d.run; const stage = stageOf(d);
  const scored = d.news.length; const gradeA = d.news.filter((n) => n.grade === "A").length;
  const steps = ["Fetch news", "AI reads & labels", "Score 8 checks", "Rule engine", "Daily email"];
  const title = stage === 1 ? "Gemini is reading today's news" : stage === 2 ? "Scoring what the AI found" : stage === 5 ? `Gemini read ${r.itemsRead} news items in the latest run` : stage === -1 ? "The latest run stopped; it resumes on the next 10-minute retry" : "No run yet today";
  const detail = stage === 1 ? `${r.extracted} of ${r.itemsRead} items labelled` : stage === 5 ? `${scored} companies scored · ${gradeA} reached Grade A${r.startedAt ? ` · ${istDay(r.startedAt)}, ${istTime(r.startedAt)} IST` : ""}` : "Runs at 6:00 pm IST each trading day: AI labels every headline, code scores it, the rule engine decides";
  return (
    <div className="ai" role="status" aria-live="polite">
      <div className="spark"><Spark /></div>
      <div className="txt"><b>{title}</b><span>{detail}</span>
        {stage === 1 && <div className="progress"><i style={{ width: `${(100 * r.extracted) / Math.max(1, r.itemsRead)}%` }} /></div>}
      </div>
      {!compact && <div className="steps">{steps.map((s, i) => <span key={s} className={`step ${stage === 5 || (stage > 0 && i < stage) ? "done" : stage === i ? "now" : ""}`}>{s}</span>)}</div>}
      <span className="pill green"><Spark />{d.activeKey}</span>
    </div>
  );
}

/* ---------- Karthik ---------- */
function mailTitle(e: Row) {
  if (e.kind === "reply") return `Reply: ${String(e.subject).replace(/^re:\s*/i, "")}`;
  const body = String(e.body ?? ""); const sec = (h: string) => (body.split(h)[1] ?? "").split(/\n\n[A-Z ]+\n/)[0];
  const planned = (sec("PLANNED BUYS").match(/^- [A-Z]/gm) ?? []).length; const sold = (sec("SOLD SINCE THE LAST REPORT").match(/^- [A-Z]{1,5}:/gm) ?? []).length;
  return `Daily report · ${planned ? `${planned} buy${planned > 1 ? "s" : ""} planned` : "no trades"}${sold ? `, ${sold} sold` : ""}`;
}

/** Keeps the last readings of a live number so the small trend lines move while the page is open. */
function useTrail(v: number, n = 16) {
  const [t, setT] = useState<number[]>([v]);
  if (t[t.length - 1] !== v) setT([...t, v].slice(-n)); // record a new reading during render (React's "adjust state on prop change")
  return t;
}

function Karthik({ d }: { d: Data }) {
  const L = d.latest; const value = num(L?.portfolio_value, START); const day = num(L?.day_pnl); const cash = num(L?.cash, START);
  const closes = [START, ...d.history.slice(0, -1).map((h) => num(h.portfolio_value))];
  const valueTrail = useTrail(value); const dayTrail = useTrail(day);
  const valueLine = [...closes, ...valueTrail]; const dayLine = [0, ...closes.slice(1).map((c, i) => c - closes[i]), ...dayTrail];
  const [filter, setFilter] = useState<"all" | "buy" | "sell">("all"); const [openMail, setOpenMail] = useState<string | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const selTicker = sel ?? d.breakdown[0]?.ticker ?? null;
  const bd = d.breakdown.find((b) => b.ticker === selTicker); const selTrade = d.trades.find((t) => t.ticker === selTicker);
  const trust = (name?: string) => d.sources.find((s) => s.name === name)?.trust;
  const rows = d.trades.filter((t) => filter === "all" || t.side === filter);
  const exitTime = L?.session_date === "2026-12-24" ? "11:00 pm" : "1:30 am";
  return (
    <div className="page">
      <div className="head">
        <div><h1>Full picture</h1><div className="sub">{L ? `US session ${longDay(L.session_date).replace(",", "")}` : "Pilot 16–30 Dec 2026 · first run 6:00 pm IST, 16 Dec"} · last updated {istTime(d.asOf)} IST</div></div>
        <MonthExport d={d} who="karthik" />
      </div>
      <div className="grid g4">
        <div className="card stat hov"><div className="l">Portfolio value</div><Sparkline values={valueLine} up={value >= START} /><div className="v"><Count value={value} format={(n) => usd(n)} /></div><div className={`s ${tone(value - START)}`}>{pct(((value - START) / START) * 100)} since 16 Dec start</div></div>
        <div className="card stat hov"><div className="l">Today&apos;s P&amp;L</div><Sparkline values={dayLine} up={day >= 0} /><div className={`v ${tone(day)}`}><Count value={day} format={(n) => sgnUsd(n)} /></div><div className={`s ${tone(day)}`}>{pct((day / Math.max(1, value - day)) * 100)} today</div></div>
        <div className="card stat hov"><div className="l">Cash</div><div className="v"><Count value={cash} format={(n) => usd(n)} /></div><div className="s">{((cash / Math.max(1, value)) * 100).toFixed(1)}% of portfolio · floor 20%</div></div>
        <div className="card stat hov"><div className="l">Today&apos;s running cost</div><div className="v"><Count value={num(L?.running_cost)} format={(n) => usd(n)} /></div><div className="s">Gemini tokens, estimated at list price</div></div>
      </div>
      <div className="mt"><AiStrip d={d} compact /></div>
      <div className="grid split">
        <div className="card"><h2>Open positions</h2>
          {d.open.length ? <div className="tw"><table><thead><tr><th>Ticker</th><th>% of portfolio</th><th>Day held</th><th className="r">Unrealised P&amp;L</th></tr></thead><tbody>
            {d.open.map((o) => <tr key={o.ticker} className={o.ticker === selTicker ? "sel" : ""} onClick={() => setSel(o.ticker)} style={{ cursor: "pointer" }}>
              <td><span className="tk">{o.ticker}</span><span className="co">{o.company}</span></td><td>{num(o.pct_of_portfolio).toFixed(1)}%</td>
              <td className={num(o.day_held) >= 3 ? "warn" : ""}>{num(o.day_held) >= 3 ? `Day 3 · exits ${exitTime}` : `Day ${o.day_held} of 3`}</td>
              <td className={`r ${tone(num(o.unrealised_pnl))}`}><Count value={num(o.unrealised_pnl)} format={(n) => sgnUsd(n)} /><span className="pnlbar" style={{ width: Math.min(60, 4 + Math.abs(num(o.unrealised_pnl)) / 8), background: num(o.unrealised_pnl) >= 0 ? "var(--pos)" : "var(--neg)" }} /></td></tr>)}
          </tbody></table></div> : <div className="empty">No open positions. Buys are placed at 8:15 pm IST after a Grade A signal.</div>}
        </div>
        <div className="card"><details className="em" open><summary><span className="tri">▸</span>Emails · {d.emails.filter((e) => e.status === "sent").length} sent</summary>
          <div className="sub" style={{ margin: "8px 0 2px" }}>To: Karthik (squad address) · BCC: owner&apos;s copy</div>
          {d.emails.length ? d.emails.slice(0, 8).map((e) => <div key={e.id} className="mail" onClick={() => setOpenMail(openMail === e.id ? null : e.id)}>
            <b>{mailTitle(e)}</b><span>{istDay(e.sent_at)}, {istTime(e.sent_at)} IST · <span className={e.status === "sent" ? "" : "neg"}>{e.status === "sent" ? (e.kind === "reply" ? "answered in thread" : "sent") : "failed"}</span></span>
            {openMail === e.id && <pre>{e.body}</pre>}</div>) : <div className="empty">No emails yet. The first report goes at 7:00 pm IST, 16 Dec.</div>}
        </details></div>
      </div>
      <div className="card mt"><div className="head" style={{ marginBottom: 6, alignItems: "center" }}><h2 style={{ margin: 0 }}>Trade log</h2>
        <div className="chips">{(["all", "buy", "sell"] as const).map((f) => <button key={f} className="chip" aria-pressed={filter === f} onClick={() => setFilter(f)}>{f === "all" ? "All" : f === "buy" ? "Buys" : "Sells"}</button>)}</div></div>
        {rows.length ? <div className="tw"><table><thead><tr><th>Date</th><th>Ticker</th><th>Side</th><th>Price</th><th>P&amp;L</th><th>Score</th><th>Reason</th></tr></thead><tbody>
          {rows.map((t) => <tr key={`${t.trade_id}-${t.side}`} className={t.ticker === selTicker ? "sel" : ""}>
            <td>{dayLabel(t.trade_date)}</td><td className="tk">{t.ticker}</td><td className={t.side === "sell" ? "neg" : "pos"}>{t.side === "sell" ? "Sell" : "Buy"}</td><td>{usd(num(t.price))}</td>
            <td className={t.pnl == null ? "mut" : tone(num(t.pnl))}>{t.pnl == null ? "open" : sgnUsd(num(t.pnl))}</td>
            <td><button className={`grade ${String(t.grade).toLowerCase() === "a" ? "" : String(t.grade).toLowerCase()}`} onClick={() => setSel(t.ticker)} aria-label={`Show score breakdown for ${t.ticker}`}>{t.score} · {t.grade}</button></td>
            <td style={{ minWidth: 260 }}>{t.reason}</td></tr>)}
        </tbody></table></div> : <div className="empty">No trades yet.</div>}
      </div>
      <div className="card mt">
        <div className="bd-head"><div><h2 style={{ marginBottom: 2 }}>Score breakdown{selTicker ? ` · ${selTicker}` : ""}</h2>
        <div className="sub" style={{ margin: 0 }}>{bd ? `${bd.total} of 100 · Grade ${bd.grade} · tap any score in the trade log to open its breakdown` : selTrade ? `${selTrade.score} of 100 · Grade ${selTrade.grade} · closed trades keep the total only (the 8-part breakdown is deleted when a trade closes)` : "Tap any score in the trade log to open its 8-part breakdown"}</div></div>
        {(bd || selTrade) && <ScoreRing key={selTicker ?? ""} value={num(bd?.total ?? selTrade?.score)} grade={String(bd?.grade ?? selTrade?.grade)} />}</div>
        <div className="bars" key={`b-${selTicker}`}>{CRITERIA.map(([name, max], i) => {
          const v = bd ? num(bd[`c${i + 1}`]) : 0; const label = i === 7 && bd?.source_name ? `${name} (${bd.source_name} ${trust(bd.source_name) != null ? num(trust(bd.source_name)).toFixed(2) : ""})` : name;
          return <div key={name} className="bar-row"><div className="t">{label}<span>{bd ? `${v} / ${max}` : `– / ${max}`}</span></div><div className="track"><i style={{ width: `${(100 * v) / max}%` }} /></div></div>;
        })}</div>
      </div>
    </div>
  );
}

/* ---------- Family ---------- */
function Family({ d }: { d: Data }) {
  const startShare = START / FAMILIES; const value = num(d.latest?.portfolio_value, START); const share = value / FAMILIES;
  const pts = d.history.length ? [{ label: `${dayLabel(PILOT_START)} open`, value: startShare }, ...d.family.map((f) => ({ label: `${dayLabel(f.session_date)} close`, value: num(f.share_value) }))] : [];
  return (
    <div className="page narrow">
      <div className="head"><div><h1>Your family&apos;s share</h1><div className="sub">Each of the {FAMILIES} families holds an equal 1/{FAMILIES} of the portfolio · updated {istTime(d.asOf)} IST, {istDay(d.asOf)}</div></div></div>
      <div className="grid g2">
        <div className="card stat hov"><div className="l">Share value</div><div className="v"><Count value={share} format={(n) => usd(n)} /></div><div className="s">Started at {usd(startShare)} on {dayLabel(PILOT_START)}</div></div>
        <div className="card stat hov"><div className="l">Return</div><div className={`v ${tone(share - startShare)}`}><Count value={((share - startShare) / startShare) * 100} format={(n) => pct(n)} /></div><div className={`s ${tone(share - startShare)}`}>{sgnUsd(share - startShare)} since the start</div></div>
      </div>
      <div className="card mt"><h2>Share value over time</h2><AreaChart points={pts} format={(n) => usd(n)} /></div>
    </div>
  );
}

/* ---------- Mr Anand ---------- */
function Anand({ d }: { d: Data }) {
  const value = num(d.latest?.portfolio_value, START); const ret = ((value - START) / START) * 100; const done = num(d.latest?.completed_trades);
  return (
    <div className="page narrow">
      <div className="head"><div><h1>Portfolio summary</h1><div className="sub">Pilot 16–30 Dec 2026 · updated {istTime(d.asOf)} IST, {istDay(d.asOf)}</div></div><MonthExport d={d} who="anand" /></div>
      <div className="grid g3">
        <div className="card stat hov"><div className="l">Total value</div><div className="v"><Count value={value} format={(n) => usd(n)} /></div><div className="s">Started at {usd(START)}</div></div>
        <div className="card stat hov"><div className="l">Return</div><div className={`v ${tone(ret)}`}><Count value={ret} format={(n) => pct(n)} /></div><div className={`s ${tone(ret)}`}>{sgnUsd(value - START)} since {dayLabel(PILOT_START)}</div></div>
        <div className="card stat hov"><div className="l">Completed trades</div><div className="v">{done} <span className="mut" style={{ fontSize: 16, fontWeight: 500 }}>of 20 target</span></div><div className="progress"><i style={{ width: `${Math.min(100, (done / 20) * 100)}%` }} /></div></div>
      </div>
      <div className="card mt"><h2>Portfolio value over time</h2><AreaChart points={valueSeries(d)} format={(n) => usd(n)} compact={(n) => usd(n, 0)} /></div>
    </div>
  );
}

/* ---------- News ---------- */
function News({ d, demo, reload }: { d: Data; demo: boolean; reload: () => void }) {
  const [modal, setModal] = useState<null | { mode: "add" | "edit" | "delete"; s?: Row }>(null);
  const [keyMsg, setKeyMsg] = useState("");
  const trades = d.news.filter((n) => TRADE_DECISIONS.has(n.decision) || n.grade === "A");
  const others = d.news.filter((n) => !trades.includes(n));
  const bought = d.news.filter((n) => ["ordered", "bought"].includes(n.decision)).length;
  const runAt = d.run.startedAt;
  const setKey = async (k: string) => {
    if (demo) return;
    const r = await fetch("/api/key", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key: k }) });
    setKeyMsg(r.ok ? `${k} is now tried first` : "Could not change the key"); reload(); setTimeout(() => setKeyMsg(""), 3000);
  };
  const links = (n: Row): { t: string; u: string }[] => n.links ?? (n.link_url ? [{ t: `${n.source_name}${n.link_title ? ` · ${String(n.link_title).slice(0, 48)}` : ""}`, u: n.link_url }] : []);
  return (
    <div className="page">
      <div className="head">
        <div><h1>News behind the trades</h1><div className="sub">{runAt ? `Latest run: ${istDay(runAt)}, ${istTime(runAt)} IST · ${d.run.itemsRead} items read, ${bought} bought` : "No run yet · first run 6:00 pm IST, 16 Dec"}</div></div>
        <div className="keybox">
          <span className="label">Gemini key</span>
          <select className="sel" value={d.activeKey} onChange={(e) => setKey(e.target.value)} disabled={demo} aria-label="Gemini key">
            {["Key 1", "Key 2", "Key 3"].map((k) => <option key={k} value={k}>{k}{k === d.activeKey ? " (active)" : ""}{k === "Key 1" ? " · unavailable" : ""}</option>)}
          </select>
          <span className="pill green">Auto-failover on</span>
          {keyMsg && <span className="sub" style={{ margin: 0 }}>{keyMsg}</span>}
        </div>
      </div>
      <AiStrip d={d} />
      {trades.length ? <div className="grid g2">{trades.map((n) => (
        <div key={n.ticker} className="card ncard hov">
          <div className="top"><div><span className="tk">{n.ticker}</span><span className="co">{n.company}</span></div>
            <span className={`pill ${n.grade === "A" ? "green" : "grey"}`}>{n.total} · Grade {n.grade} · {DECISION_LABEL[n.decision] ?? n.decision}</span></div>
          <p>{n.summary}</p>
          <div className="links">{links(n).map((l) => <a key={l.u + l.t} href={l.u} target="_blank" rel="noopener noreferrer">{l.t}</a>)}<span className="ai-tag"><Spark />Summary by Gemini</span></div>
        </div>))}</div>
        : <div className="card empty">{runAt ? "No trade candidates in the latest run: nothing reached Grade A." : "Trade cards appear after the first run, about 6:10 pm IST on 16 Dec."}</div>}
      {others.length > 0 && <details className="card mt em"><summary><span className="tri">▸</span>Also scored by AI, not traded · {others.length}</summary>
        <div className="tw mt"><table><thead><tr><th>Ticker</th><th>Score</th><th>Decision</th><th>What happened</th></tr></thead><tbody>
          {others.map((n) => <tr key={n.ticker}><td><span className="tk">{n.ticker}</span><span className="co">{n.company}</span></td><td><span className={`grade ${String(n.grade).toLowerCase() === "a" ? "" : String(n.grade).toLowerCase()}`}>{n.total} · {n.grade}</span></td><td className="mut">{DECISION_LABEL[n.decision] ?? n.decision}</td><td style={{ minWidth: 280 }}>{n.summary}</td></tr>)}
        </tbody></table></div></details>}
      <div className="card mt">
        <div className="head" style={{ marginBottom: 8, alignItems: "center" }}><h2 style={{ margin: 0 }}>Sources and trust</h2>
          <button className="btn primary" onClick={() => setModal({ mode: "add" })} disabled={demo} title={demo ? "Editing is off in the sample preview" : ""}>+ Add source</button></div>
        <div className="tw"><table><thead><tr><th>Source</th><th>Kind</th><th>Trust</th><th>Wins / losses</th><th className="r">Actions</th></tr></thead><tbody>
          {d.sources.map((s) => { const t = num(s.trust); return (
            <tr key={s.id}><td><b>{s.name}</b>{!s.active && <span className="pill grey" style={{ marginLeft: 8 }}>off</span>}</td><td className="mut">{s.kind}</td>
              <td className={t < 0.7 ? "neg" : t > 0.7 ? "pos" : ""} style={{ fontWeight: 600 }}>{t.toFixed(2)}{t < 0.7 ? " ↓" : t > 0.7 ? " ↑" : ""}</td>
              <td>{s.wins} / {s.losses}</td>
              <td className="r" style={{ whiteSpace: "nowrap" }}><button className="btn sm" onClick={() => setModal({ mode: "edit", s })} disabled={demo}>Edit</button> <button className="btn sm" onClick={() => setModal({ mode: "delete", s })} disabled={demo}>Delete</button></td></tr>); })}
          <tr><td><b>Company official site</b></td><td className="mut">Confirmation</td><td className="mut">n/a</td><td className="mut">n/a</td><td className="r mut">Built in</td></tr>
        </tbody></table></div>
      </div>
      {modal && <SourceModal modal={modal} close={() => setModal(null)} done={() => { setModal(null); reload(); }} />}
    </div>
  );
}

function SourceModal({ modal, close, done }: { modal: { mode: "add" | "edit" | "delete"; s?: Row }; close: () => void; done: () => void }) {
  const s = modal.s; const [f, setF] = useState({ name: s?.name ?? "", kind: s?.kind ?? "", feed_url: s?.feed_url ?? "", trust: s ? num(s.trust).toFixed(2) : "0.70", active: s?.active ?? true });
  const [err, setErr] = useState(""); const [busy, setBusy] = useState(false);
  useEffect(() => { const k = (e: KeyboardEvent) => e.key === "Escape" && close(); addEventListener("keydown", k); return () => removeEventListener("keydown", k); }, [close]);
  const submit = async () => {
    setBusy(true); setErr("");
    const body = modal.mode === "delete" ? { id: s!.id } : modal.mode === "add" ? { name: f.name, kind: f.kind, feed_url: f.feed_url || null, trust: Number(f.trust) } : { id: s!.id, name: f.name, kind: f.kind, feed_url: f.feed_url || null, trust: Number(f.trust), active: f.active };
    const r = await fetch("/api/sources", { method: modal.mode === "add" ? "POST" : modal.mode === "edit" ? "PATCH" : "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({})); setBusy(false); if (r.ok) done(); else setErr(j.error ?? "Could not save");
  };
  const title = useMemo(() => (modal.mode === "add" ? "Add a source" : modal.mode === "edit" ? `Edit ${s?.name}` : `Delete ${s?.name}?`), [modal.mode, s?.name]);
  return (
    <div className="modal-bg" onClick={close}><div className="modal" role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
      <h3>{title}</h3>
      {modal.mode === "delete" ? <div className="sub">It is removed from future news runs. Past trades keep their source name. This cannot be undone here; you can add it again later.</div> : <>
        <label>Name</label><input className="inp" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoFocus />
        <label>Kind</label><input className="inp" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })} placeholder="Press releases, News…" />
        <label>Feed URL (RSS or Atom)</label><input className="inp" value={f.feed_url} onChange={(e) => setF({ ...f, feed_url: e.target.value })} placeholder="https://…" />
        <label>Trust (0.10 – 1.00)</label><input className="inp" type="number" step="0.05" min="0.1" max="1" value={f.trust} onChange={(e) => setF({ ...f, trust: e.target.value })} />
        {modal.mode === "edit" && <div style={{ display: "flex", alignItems: "center", gap: 10, marginTop: 14 }}><button className="toggle" role="switch" aria-checked={f.active} onClick={() => setF({ ...f, active: !f.active })} aria-label="Source active" /><span>{f.active ? "Used in news runs" : "Switched off"}</span></div>}
      </>}
      {err && <div className="err">{err}</div>}
      <div className="acts"><button className="btn" onClick={close}>Cancel</button><button className="btn primary" onClick={submit} disabled={busy}>{busy ? "Saving…" : modal.mode === "delete" ? "Delete" : "Save"}</button></div>
    </div></div>
  );
}
