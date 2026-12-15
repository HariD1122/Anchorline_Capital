"use client";
import { useCallback, useEffect, useState } from "react";

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
interface Data { latest: Row | null; history: Row[]; family: Row[]; open: Row[]; breakdown: Row[]; trades: Row[]; emails: Row[]; alerts: Row[]; news: Row[]; sources: Row[]; activeKey: string; asOf: string }

const usd = (n: unknown) => (n == null || n === "" ? "-" : `${Number(n) < 0 ? "-" : ""}$${Math.abs(Number(n)).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const sgn = (n: unknown) => (n == null ? "-" : `${Number(n) >= 0 ? "+" : "-"}$${Math.abs(Number(n)).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const cls = (n: unknown) => (Number(n) > 0 ? "pos" : Number(n) < 0 ? "neg" : "mut");
const when = (s: string) => new Date(s).toLocaleString("en-GB", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) + " IST";
const CRIT = ["Verified, specific event", "Confirmed by a second source", "Earnings / size of event", "Fresh news (< 48h)", "Volume spike", "Source trust", "Liquidity", "Price gap"];

function Chart({ pts, label }: { pts: { x: string; y: number }[]; label: string }) {
  if (pts.length < 2) return <div className="empty">The chart appears after the second trading day.</div>;
  const w = 600, h = 170, p = 8; const ys = pts.map((q) => q.y); const lo = Math.min(...ys), hi = Math.max(...ys), span = hi - lo || 1;
  const d = pts.map((q, i) => `${i ? "L" : "M"}${(p + (i / (pts.length - 1)) * (w - 2 * p)).toFixed(1)},${(h - p - ((q.y - lo) / span) * (h - 2 * p)).toFixed(1)}`).join(" ");
  return <svg className="chart" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" role="img" aria-label={label}><path d={d} fill="none" stroke="var(--accent)" strokeWidth="2" vectorEffect="non-scaling-stroke" /></svg>;
}

export default function Dashboard() {
  const [tab, setTab] = useState("karthik"); const [theme, setTheme] = useState("dark"); const [d, setD] = useState<Data | null>(null); const [err, setErr] = useState("");
  useEffect(() => { try { const t = localStorage.getItem("theme"); if (t === "light" || t === "dark") setTheme(t); } catch { /* storage blocked: stay dark */ } }, []);
  useEffect(() => { document.documentElement.dataset.theme = theme; }, [theme]);
  const flip = () => { const n = theme === "dark" ? "light" : "dark"; setTheme(n); try { localStorage.setItem("theme", n); } catch { /* ignore */ } };
  const load = useCallback(async () => { try { const r = await fetch("/api/data", { cache: "no-store" }); const j = await r.json(); if (!r.ok) throw new Error(j.error); setD(j); setErr(""); } catch (e) { setErr(e instanceof Error ? e.message : "could not load"); } }, []);
  useEffect(() => { load(); const t = setInterval(load, 60000); return () => clearInterval(t); }, [load]);

  const L = d?.latest ?? null; const completed = d?.trades.filter((t) => t.side === "sell") ?? [];
  const mailBroken = d?.alerts.some((a) => a.kind === "invalid_grant");
  return (
    <div className="wrap">
      <header className="top">
        <div><div className="brand">Anchorline Capital</div><div className="sub">Paper account · pilot 16–30 Dec 2026{d ? ` · updated ${when(d.asOf)}` : ""}</div></div>
        <button className="btn" onClick={flip} aria-label="Toggle light and dark theme">{theme === "dark" ? "Light" : "Dark"}</button>
      </header>
      <nav className="tabs" role="tablist">
        {[["karthik", "Karthik"], ["family", "Family"], ["anand", "Mr Anand"], ["news", "News"]].map(([k, n]) => <button key={k} role="tab" aria-selected={tab === k} className="tab" onClick={() => setTab(k)}>{n}</button>)}
      </nav>
      {err && <div className="banner">Could not load the latest data: {err}</div>}
      {mailBroken && <div className="banner"><b>Email is down.</b> Mail access broke (invalid_grant). Reports and replies are paused until the access is renewed. Trading continues.</div>}
      {d?.alerts.filter((a) => a.kind !== "invalid_grant").map((a) => <div className="banner" key={a.id}>{a.message}</div>)}
      {!d && !err && <div className="empty">Loading…</div>}
      {d && tab === "karthik" && <Karthik d={d} L={L} />}
      {d && tab === "family" && <Family d={d} L={L} />}
      {d && tab === "anand" && <Anand d={d} L={L} completed={completed} />}
      {d && tab === "news" && <News d={d} reload={load} />}
    </div>
  );
}

function ExportPdf({ who }: { who: string }) {
  const [m, setM] = useState("");
  return <span className="row" style={{ gap: 6, justifyContent: "flex-end" }}><input type="month" value={m} onChange={(e) => setM(e.target.value)} aria-label="Month to export" /><a className="btn" href={`/api/export/${who}${m ? `?month=${m}` : ""}`}>Export PDF</a></span>;
}

function Karthik({ d, L }: { d: Data; L: Row | null }) {
  const [openId, setOpenId] = useState<string | null>(null);
  const bd = (t: string) => d.breakdown.find((b) => b.ticker === t);
  return <>
    <div className="cards">
      <div className="card"><div className="l">Portfolio value</div><div className="v">{usd(L?.portfolio_value ?? 100000)}</div></div>
      <div className="card"><div className="l">Today&apos;s P&amp;L</div><div className={`v ${cls(L?.day_pnl)}`}>{sgn(L?.day_pnl ?? 0)}</div></div>
      <div className="card"><div className="l">Cash</div><div className="v">{usd(L?.cash ?? 100000)}</div></div>
      <div className="card"><div className="l">Running cost (AI)</div><div className="v">{usd(L?.running_cost ?? 0)}</div></div>
    </div>
    <div className="panel"><h2>Open positions</h2>
      {d.open.length ? <div className="scroll"><table><thead><tr><th>Ticker</th><th>Day</th><th>Value</th><th>% of portfolio</th><th>Unrealised</th></tr></thead><tbody>
        {d.open.map((o) => <tr key={o.ticker}><td><b>{o.ticker}</b> <span className="mut">{o.company}</span></td><td>{o.day_held} of 3</td><td>{usd(o.market_value)}</td><td>{Number(o.pct_of_portfolio).toFixed(1)}%</td><td className={cls(o.unrealised_pnl)}>{sgn(o.unrealised_pnl)}</td></tr>)}
      </tbody></table></div> : <div className="empty">No open positions.</div>}
    </div>
    <div className="panel"><div className="row"><h2>Trade log</h2><ExportPdf who="karthik" /></div>
      {d.trades.length ? <div className="scroll"><table><thead><tr><th>Date</th><th>Ticker</th><th>Side</th><th>Price</th><th>P&amp;L</th><th>Score</th></tr></thead><tbody>
        {d.trades.map((t) => <>
          <tr key={t.trade_id + t.side} style={{ cursor: "pointer" }} onClick={() => setOpenId(openId === t.trade_id + t.side ? null : t.trade_id + t.side)}>
            <td>{t.trade_date}</td><td><b>{t.ticker}</b></td><td>{t.side}</td><td>{usd(t.price)}</td><td className={cls(t.pnl)}>{t.pnl != null ? sgn(t.pnl) : "-"}</td><td>{t.score} <span className="pill">{t.grade}</span></td></tr>
          {openId === t.trade_id + t.side && <tr key={t.trade_id + t.side + "x"}><td colSpan={6}><div className="mut">{t.reason}</div>
            {bd(t.ticker) ? <div style={{ marginTop: 6 }}>{CRIT.map((c, i) => <div key={c} className="row"><span>{c}</span><span>{bd(t.ticker)![`c${i + 1}`]}</span></div>)}</div> : <div className="mut" style={{ marginTop: 6 }}>Score breakdown is shown while the position is open and is cleared when the trade closes (the learning step consumes it).</div>}
          </td></tr>}
        </>)}
      </tbody></table></div> : <div className="empty">No trades yet. The first run is 6:00 pm IST on 16 Dec 2026.</div>}
    </div>
    <div className="panel"><h2>Emails</h2>
      <details className="d"><summary>Recipients and log ({d.emails.length})</summary>
        <div className="mut" style={{ margin: "8px 0" }}>Daily report to the squad address (owner copied by BCC). Replies go only to Karthik&apos;s address.</div>
        {d.emails.length ? d.emails.map((e) => <div className="news" key={e.id}><div className="row"><b>{e.subject}</b><span className={e.status === "sent" ? "pos" : "neg"}>{e.status}</span></div><div className="mut">{e.kind} · {e.recipients} · {when(e.sent_at)}</div>
          <details className="d"><summary>Open</summary><pre style={{ whiteSpace: "pre-wrap", font: "inherit" }}>{e.body}</pre></details></div>) : <div className="empty">No emails yet.</div>}
      </details>
    </div>
  </>;
}

function Family({ d, L }: { d: Data; L: Row | null }) {
  const share = d.family.length ? Number(d.family[d.family.length - 1].share_value) : (L?.portfolio_value ?? 100000) / 14;
  const first = d.family[0] ? Number(d.family[0].share_value) : 100000 / 14;
  return <>
    <div className="cards"><div className="card"><div className="l">Your 1/14 share</div><div className="v">{usd(share)}</div></div>
      <div className="card"><div className="l">Gain since start</div><div className={`v ${cls(share - first)}`}>{sgn(share - first)}</div></div></div>
    <div className="panel"><h2>Share value over time</h2><Chart label="Family share value" pts={d.family.map((r) => ({ x: r.session_date, y: Number(r.share_value) }))} /></div>
    <div className="sub">Each family share is one fourteenth of the paper portfolio. Paper money only.</div>
  </>;
}

function Anand({ d, L, completed }: { d: Data; L: Row | null; completed: Row[] }) {
  const total = L?.portfolio_value ?? 100000; const ret = ((total - 100000) / 100000) * 100;
  return <>
    <div className="cards">
      <div className="card"><div className="l">Total value</div><div className="v">{usd(total)}</div></div>
      <div className="card"><div className="l">Return</div><div className={`v ${cls(ret)}`}>{ret >= 0 ? "+" : ""}{ret.toFixed(2)}%</div></div>
      <div className="card"><div className="l">Completed trades</div><div className="v">{L?.completed_trades ?? 0} of 20</div></div>
    </div>
    <div className="panel"><h2>Portfolio value</h2><Chart label="Portfolio value" pts={d.history.map((r) => ({ x: r.session_date, y: Number(r.portfolio_value) }))} /></div>
    <div className="panel"><div className="row"><h2>Completed trades</h2><ExportPdf who="anand" /></div>
      {completed.length ? <div className="scroll"><table><thead><tr><th>Sold</th><th>Trade</th><th>Score</th><th>Sell price</th><th>Result</th></tr></thead><tbody>
        {completed.map((t) => <tr key={t.trade_id}><td>{t.trade_date}</td><td><b>{t.ticker}</b></td><td>{t.score}</td><td>{usd(t.price)}</td><td className={cls(t.pnl)}>{sgn(t.pnl)}</td></tr>)}
      </tbody></table></div> : <div className="empty">No completed trades yet.</div>}
    </div>
  </>;
}

function News({ d, reload }: { d: Data; reload: () => void }) {
  const [msg, setMsg] = useState(""); const [f, setF] = useState({ name: "", kind: "", feed_url: "" });
  const call = async (url: string, method: string, body: unknown) => { setMsg(""); const r = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), cache: "no-store" }); const j = await r.json().catch(() => ({})); if (!r.ok) setMsg(j.error ?? "failed"); else reload(); return r.ok; };
  return <>
    <div className="panel"><div className="row"><h2>AI key in use</h2>
      <select value={d.activeKey} onChange={(e) => call("/api/key", "POST", { key: e.target.value })} aria-label="Gemini key">{["Key 1", "Key 2", "Key 3"].map((k) => <option key={k}>{k}</option>)}</select></div>
      <div className="sub">The system moves to the next key by itself if one runs out or fails. Key 1 is currently unavailable.</div></div>
    <div className="panel"><h2>Trade cards</h2>
      {d.news.length ? d.news.map((n, i) => <div className="news" key={i}><div className="row"><b>{n.ticker}{n.company ? ` · ${n.company}` : ""}</b><span><span className="pill">{n.grade}</span> <span className="pill">{n.total}</span> <span className="pill">{n.decision}</span></span></div>
        <div>{n.summary}</div><div className="mut">{n.source_name} · {n.session_date}{n.link_url && <> · <a href={n.link_url} target="_blank" rel="noopener noreferrer">{n.link_title || "Source"}</a></>}</div></div>) : <div className="empty">No news cards yet.</div>}
    </div>
    <div className="panel"><h2>Sources and trust</h2>
      <div className="scroll"><table><thead><tr><th>Source</th><th>Trust</th><th>W / L</th><th>On</th><th></th></tr></thead><tbody>
        {d.sources.map((s) => <tr key={s.id}><td><b>{s.name}</b><div className="mut">{s.kind}{s.feed_url ? "" : " · no feed"}</div></td>
          <td><input type="number" step="0.05" min="0.1" max="1" defaultValue={Number(s.trust).toFixed(2)} style={{ width: 70 }} onBlur={(e) => Number(e.target.value) !== Number(s.trust) && call("/api/sources", "PATCH", { id: s.id, trust: Number(e.target.value) })} /></td>
          <td>{s.wins} / {s.losses}</td><td><input type="checkbox" checked={!!s.active} onChange={(e) => call("/api/sources", "PATCH", { id: s.id, active: e.target.checked })} /></td>
          <td><button className="btn" onClick={() => confirm(`Delete ${s.name}?`) && call("/api/sources", "DELETE", { id: s.id })}>Delete</button></td></tr>)}
      </tbody></table></div>
      <form className="inline" onSubmit={async (e) => { e.preventDefault(); if (await call("/api/sources", "POST", { name: f.name, kind: f.kind, feed_url: f.feed_url || null })) setF({ name: "", kind: "", feed_url: "" }); }}>
        <input placeholder="Name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required /><input placeholder="Type (e.g. Press releases)" value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })} required />
        <input placeholder="Feed URL (https://…)" value={f.feed_url} onChange={(e) => setF({ ...f, feed_url: e.target.value })} style={{ minWidth: 220 }} /><button className="btn primary">Add source</button></form>
      {msg && <div className="err">{msg}</div>}
    </div>
  </>;
}
