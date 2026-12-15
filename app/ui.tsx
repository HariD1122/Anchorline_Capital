"use client";
import { useEffect, useId, useRef, useState } from "react";

export type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
export interface Run { itemsRead: number; extracted: number; status: string; startedAt: string | null; endedAt: string | null }
export interface Data {
  latest: Row | null; history: Row[]; family: Row[]; open: Row[]; breakdown: Row[]; trades: Row[]; emails: Row[]; alerts: Row[];
  news: Row[]; sources: Row[]; activeKey: string; asOf: string; run: Run;
}

export const START = 100_000;
export const FAMILIES = 14;
export const CRITERIA: [string, number][] = [
  ["Verified event", 20], ["Fresh news", 15], ["Size of surprise", 15], ["Positive fundamental tone", 10],
  ["Unusual volume", 10], ["Expert confirmation", 10], ["Tradeable, not hype", 10], ["Source trust", 10],
];

const fmt = (n: number, d = 2) => Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
export const usd = (n: number, d = 2) => `${n < 0 ? "-" : ""}$${fmt(n, d)}`;
export const sgnUsd = (n: number, d = 2) => `${n >= 0 ? "+" : "-"}$${fmt(n, d)}`;
export const pct = (n: number, d = 2) => `${n >= 0 ? "+" : "-"}${fmt(n, d)}%`;
export const tone = (n: number) => (n > 0 ? "pos" : n < 0 ? "neg" : "mut");
export const num = (v: unknown, dflt = 0) => (v == null || v === "" || Number.isNaN(Number(v)) ? dflt : Number(v));
export const istTime = (s: string | Date) => new Date(s).toLocaleString("en-GB", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit", hour12: true }).replace(" ", " ").toLowerCase();
export const istDay = (s: string | Date) => new Date(s).toLocaleString("en-GB", { timeZone: "Asia/Kolkata", day: "numeric", month: "short" });
export const dayLabel = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
export const longDay = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** Smoothly animates a number toward its target whenever the target changes. */
export function useTween(target: number, ms = 800) {
  const [v, setV] = useState(target); const from = useRef(target); const raf = useRef(0);
  useEffect(() => {
    const start = performance.now(); const a = from.current; const b = target;
    cancelAnimationFrame(raf.current);
    const step = (t: number) => { const k = Math.max(0, Math.min(1, (t - start) / ms)); const e = 1 - Math.pow(1 - k, 3); const x = a + (b - a) * e; setV(x); from.current = x; if (k < 1) raf.current = requestAnimationFrame(step); };
    raf.current = requestAnimationFrame(step); return () => cancelAnimationFrame(raf.current);
  }, [target, ms]);
  return v;
}

/** A number that counts to its new value and flashes green or red when it changes. */
export function Count({ value, format, className = "" }: { value: number; format: (n: number) => string; className?: string }) {
  const v = useTween(value); const prev = useRef(value); const [flash, setFlash] = useState("");
  useEffect(() => { if (value !== prev.current) { setFlash(value > prev.current ? "flash-up" : "flash-down"); prev.current = value; const t = setTimeout(() => setFlash(""), 1200); return () => clearTimeout(t); } }, [value]);
  return <span className={`${className} ${flash}`} style={{ borderRadius: 6 }}>{format(v)}</span>;
}

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null); const [w, setW] = useState(0);
  useEffect(() => { const el = ref.current; if (!el) return; const ro = new ResizeObserver(([e]) => setW(e.contentRect.width)); ro.observe(el); setW(el.clientWidth); return () => ro.disconnect(); }, []);
  return [ref, w] as const;
}

function useTweenArray(target: number[], ms = 900) {
  const [vals, setVals] = useState(target); const cur = useRef(target); const raf = useRef(0); const key = target.join(",");
  useEffect(() => {
    const a = cur.current; const b = target; const start = performance.now(); cancelAnimationFrame(raf.current);
    const step = (t: number) => { const k = Math.max(0, Math.min(1, (t - start) / ms)); const e = 1 - Math.pow(1 - k, 3); const x = b.map((bv, i) => (a[i] ?? a[a.length - 1] ?? bv) + (bv - (a[i] ?? a[a.length - 1] ?? bv)) * e); setVals(x); cur.current = x; if (k < 1) raf.current = requestAnimationFrame(step); };
    raf.current = requestAnimationFrame(step); return () => cancelAnimationFrame(raf.current);
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return vals;
}

/** Area chart in the sample's style: mint line, soft fill, labelled points, hover tooltip, animated draw and value changes. */
export function AreaChart({ points, format, compact }: { points: { label: string; value: number }[]; format: (n: number) => string; compact?: (n: number) => string }) {
  const [ref, w] = useWidth<HTMLDivElement>(); const [hover, setHover] = useState<number | null>(null);
  const vals = useTweenArray(points.map((p) => p.value));
  const gid = `g${useId().replace(/:/g, "")}`;
  const h = w < 500 ? 240 : 330; const padL = w < 500 ? 16 : 80, padR = w < 500 ? 16 : 80, padT = 60, padB = 50;
  if (!points.length) return <div ref={ref} className="chart"><div className="empty">The chart starts after the first market close.</div></div>;
  const lo0 = Math.min(...vals), hi0 = Math.max(...vals); const span = hi0 - lo0 || Math.max(1, hi0 * 0.01);
  const lo = lo0 - span * 0.05, hi = hi0 + span * 0.05;
  const X = (i: number) => (points.length === 1 ? (w || 1) / 2 : padL + (i / (points.length - 1)) * Math.max(1, (w || 1) - padL - padR));
  const Y = (v: number) => padT + (1 - (v - lo) / (hi - lo)) * (h - padT - padB);
  const line = vals.map((v, i) => `${i ? "L" : "M"}${X(i).toFixed(1)},${Y(v).toFixed(1)}`).join(" ");
  const area = `${line} L${X(vals.length - 1).toFixed(1)},${h - padB} L${X(0).toFixed(1)},${h - padB} Z`;
  const showLabel = (i: number) => i === 0 || i === points.length - 1 || w >= 640;
  const onMove = (e: React.MouseEvent<SVGSVGElement>) => { const x = e.clientX - e.currentTarget.getBoundingClientRect().left; let best = 0; for (let i = 1; i < points.length; i++) if (Math.abs(X(i) - x) < Math.abs(X(best) - x)) best = i; setHover(best); };
  return (
    <div ref={ref} className="chart" style={{ height: h }}>
      {w > 0 && <svg onMouseMove={onMove} onMouseLeave={() => setHover(null)} onTouchStart={() => setHover(points.length - 1)} role="img" aria-label="Value over time">
        <defs><linearGradient id={gid} x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stopColor="var(--accent)" stopOpacity=".22" /><stop offset="100%" stopColor="var(--accent)" stopOpacity=".04" /></linearGradient></defs>
        {[0.33, 0.66].map((f) => <line key={f} x1={padL} x2={w - padR} y1={padT + f * (h - padT - padB)} y2={padT + f * (h - padT - padB)} stroke="var(--line2)" strokeDasharray="4 6" />)}
        <line x1={padL} x2={w - padR} y1={h - padB} y2={h - padB} stroke="var(--line2)" />
        <path d={area} fill={`url(#${gid})`} className="fade-in" />
        <path d={line} fill="none" stroke="var(--accent)" strokeWidth={3} strokeLinejoin="round" strokeLinecap="round" pathLength={1} className="line-draw" />
        {hover != null && <line x1={X(hover)} x2={X(hover)} y1={padT - 10} y2={h - padB} stroke="var(--accent)" strokeOpacity=".35" />}
        {vals.map((v, i) => (
          <g key={i}>
            <circle cx={X(i)} cy={Y(v)} r={hover === i || i === vals.length - 1 ? 7 : 5.5} fill="var(--accent)" stroke="var(--panel)" strokeWidth={hover === i ? 3 : 0} style={{ transition: "r .15s" }} />
            {showLabel(i) && <text x={X(i)} y={Y(v) - 16} textAnchor="middle" fontSize={i === vals.length - 1 ? 15 : 14} fontWeight={i === vals.length - 1 ? 700 : 400} fill={i === vals.length - 1 ? "var(--text)" : "var(--muted)"}>{(compact ?? format)(v)}</text>}
            <text x={X(i)} y={h - padB + 28} textAnchor="middle" fontSize={w < 500 ? 11 : 14} fill="var(--muted)">{points.length > 6 && w < 640 && i % 2 && i !== points.length - 1 ? "" : points[i].label}</text>
          </g>
        ))}
      </svg>}
      {hover != null && w > 0 && (
        <div className="tip" style={{ left: X(hover), top: Y(vals[hover]) }}>
          <span className="mut">{points[hover].label}</span><b>{format(points[hover].value)}</b>
          {hover > 0 && <span className={tone(points[hover].value - points[0].value)}>{sgnUsd(points[hover].value - points[0].value)} since start</span>}
        </div>
      )}
    </div>
  );
}

/** Small trend line for stat cards: draws in, then moves with the data. */
export function Sparkline({ values, up }: { values: number[]; up: boolean }) {
  const vals = useTweenArray(values.length > 1 ? values : [0, 0]); const W = 120, H = 36;
  const lo = Math.min(...vals), hi = Math.max(...vals), sp = hi - lo || 1;
  const pts = vals.map((v, i) => [(i / (vals.length - 1)) * W, H - 3 - ((v - lo) / sp) * (H - 6)]);
  const d = pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  const c = up ? "var(--pos)" : "var(--neg)"; const id = `s${useId().replace(/:/g, "")}`; const last = pts[pts.length - 1];
  return (
    <svg className="sparkline" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
      <defs><linearGradient id={id} x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stopColor={c} stopOpacity=".28" /><stop offset="100%" stopColor={c} stopOpacity="0" /></linearGradient></defs>
      <path d={`${d} L${W},${H} L0,${H} Z`} fill={`url(#${id})`} />
      <path d={d} fill="none" stroke={c} strokeWidth="2" strokeLinecap="round" pathLength={1} className="line-draw" vectorEffect="non-scaling-stroke" />
      <circle cx={last[0]} cy={last[1]} r="3" fill={c} className="beat" />
    </svg>
  );
}

/** Ring gauge for a score out of 100, animated around the circle. */
export function ScoreRing({ value, grade }: { value: number; grade: string }) {
  const v = useTween(value, 1100); const r = 34, c = 2 * Math.PI * r;
  return (
    <div className="ring" aria-label={`Score ${value} of 100, grade ${grade}`}>
      <svg viewBox="0 0 84 84"><circle cx="42" cy="42" r={r} stroke="var(--line2)" strokeWidth="7" fill="none" />
        <circle cx="42" cy="42" r={r} stroke="url(#ringg)" strokeWidth="7" fill="none" strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c * (1 - v / 100)} transform="rotate(-90 42 42)" />
        <defs><linearGradient id="ringg" x1="0" x2="1"><stop offset="0%" stopColor="var(--accent)" /><stop offset="100%" stopColor="#4fe3ff" /></linearGradient></defs></svg>
      <div><b>{Math.round(v)}</b><span>Grade {grade}</span></div>
    </div>
  );
}

/** Scrolling strip of open positions with live P&L, like a market ticker. */
export function TickerTape({ items }: { items: { t: string; v: number; p: number }[] }) {
  if (!items.length) return null;
  const row = items.map((x) => <span key={x.t} className="tick-item"><b>{x.t}</b><span className={tone(x.v)}>{x.v >= 0 ? "▲" : "▼"} {sgnUsd(x.v)}</span><span className={`mut ${tone(x.p)}`}>{pct(x.p)}</span></span>);
  return <div className="tape" aria-label="Open positions, live"><div className="tape-in">{row}{row}{row}{row}</div></div>;
}

export const Spark = () => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 2l2.2 6.3L20.5 10l-6.3 2.2L12 18.5l-2.2-6.3L3.5 10l6.3-1.7z" /><path d="M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9z" opacity=".7" /></svg>
);
export const Moon = () => <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z" /></svg>;
export const Sun = () => <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></svg>;
export const Logo = () => <i><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="var(--accent-ink)" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M6 16l6-8 6 8" /></svg></i>;
