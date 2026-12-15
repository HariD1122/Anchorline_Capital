// Sample data from the owner's design (numbers are made up). Shown only in "sample data" preview mode,
// clearly labelled, never written anywhere. Lets the layout and live motion be seen before the pilot has data.
import type { Data } from "./ui";

export function sampleData(): Data {
  const t = (d: string, ticker: string, side: string, price: number, pnl: number | null, score: number, reason: string, status = "open") =>
    ({ trade_date: d, ticker, side, price, pnl, score, grade: "A", reason, status, trade_id: `${ticker}-${side}` });
  return {
    latest: { session_date: "2026-12-18", portfolio_value: 104382.17, cash: 62629.3, day_pnl: 1214.4, total_pnl: 4382.17, completed_trades: 1, running_cost: 0.42 },
    history: [
      { session_date: "2026-12-16", portfolio_value: 101120 }, { session_date: "2026-12-17", portfolio_value: 102906 }, { session_date: "2026-12-18", portfolio_value: 104382.17 },
    ],
    family: [{ session_date: "2026-12-16", share_value: 7222.86 }, { session_date: "2026-12-17", share_value: 7350.43 }, { session_date: "2026-12-18", share_value: 7455.87 }],
    open: [
      { ticker: "ORBX", company: "Orbix Health", pct_of_portfolio: 8.1, day_held: 1, unrealised_pnl: 212.4 },
      { ticker: "HLIX", company: "Helix Labs", pct_of_portfolio: 8.0, day_held: 1, unrealised_pnl: 88.15 },
      { ticker: "VYRA", company: "Vyra Energy", pct_of_portfolio: 8.4, day_held: 2, unrealised_pnl: 341.75 },
      { ticker: "KLMN", company: "Kelman Systems", pct_of_portfolio: 7.9, day_held: 2, unrealised_pnl: -96.1 },
      { ticker: "TDLX", company: "Tidelux Retail", pct_of_portfolio: 7.6, day_held: 3, unrealised_pnl: 58.2 },
    ],
    breakdown: [
      { ticker: "ORBX", c1: 20, c2: 15, c3: 15, c4: 10, c5: 10, c6: 0, c7: 10, c8: 7, total: 87, grade: "A", source_name: "SEC EDGAR" },
      { ticker: "HLIX", c1: 10, c2: 15, c3: 15, c4: 10, c5: 10, c6: 10, c7: 0, c8: 6, total: 76, grade: "A", source_name: "PR Newswire" },
      { ticker: "VYRA", c1: 20, c2: 10, c3: 15, c4: 10, c5: 5, c6: 0, c7: 10, c8: 9, total: 79, grade: "A", source_name: "PR Newswire" },
      { ticker: "KLMN", c1: 20, c2: 15, c3: 10, c4: 10, c5: 5, c6: 0, c7: 10, c8: 7, total: 77, grade: "A", source_name: "Alpaca News (Benzinga)" },
      { ticker: "TDLX", c1: 20, c2: 10, c3: 10, c4: 10, c5: 5, c6: 10, c7: 5, c8: 6, total: 76, grade: "A", source_name: "SEC EDGAR" },
    ],
    trades: [
      t("2026-12-18", "ORBX", "buy", 41.2, null, 87, "FDA approval confirmed in 8-K; volume 3.1x average"),
      t("2026-12-18", "HLIX", "buy", 22.75, null, 76, "Phase 3 trial met primary endpoint; analyst upgrade"),
      t("2026-12-17", "VYRA", "buy", 18.65, null, 79, "Raised full-year guidance; EPS and revenue both beat"),
      t("2026-12-17", "KLMN", "buy", 63.1, null, 77, "$240M multi-year contract confirmed on company site"),
      t("2026-12-17", "PLXO", "sell", 33.05, -412.3, 78, "Stop-loss at -5%; CNBC trust lowered to 0.65", "closed"),
      t("2026-12-16", "TDLX", "buy", 27.9, null, 76, "Insider purchase (Form 4) after an earnings beat"),
    ],
    emails: [
      { id: "e1", kind: "report", recipients: "squad; bcc owner", subject: "Daily report", status: "sent", sent_at: "2026-12-18T13:30:00Z", body: "PLANNED BUYS\n- ORBX (Orbix Health): score 87, Grade A.\n- HLIX (Helix Labs): score 76, Grade A.\n\nSOLD SINCE THE LAST REPORT\n- Nothing sold." },
      { id: "e2", kind: "reply", recipients: "squad", subject: "Re: why did you buy VYRA?", status: "sent", sent_at: "2026-12-17T16:42:00Z", body: "We bought VYRA because it raised full-year guidance and both EPS and revenue beat. Score 79, Grade A." },
      { id: "e3", kind: "report", recipients: "squad; bcc owner", subject: "Daily report", status: "sent", sent_at: "2026-12-17T13:30:00Z", body: "PLANNED BUYS\n- VYRA (Vyra Energy): score 79, Grade A.\n- KLMN (Kelman Systems): score 77, Grade A.\n\nSOLD SINCE THE LAST REPORT\n- PLXO: sold at $33.05 on 2026-12-17, result -$412.30" },
    ],
    alerts: [],
    news: [
      { session_date: "2026-12-18", ticker: "ORBX", company: "Orbix Health", total: 87, grade: "A", decision: "bought", summary: "The FDA approved Orbix's lead drug, confirmed the same morning in an 8-K filing. Pre-market volume ran 3.1x its 20-day average and the price had not yet gapped.",
        links: [{ t: "SEC EDGAR · 8-K", u: "https://www.sec.gov/" }, { t: "PR Newswire · press release", u: "https://www.prnewswire.com/" }, { t: "Company investor page", u: "https://www.sec.gov/" }] },
      { session_date: "2026-12-18", ticker: "HLIX", company: "Helix Labs", total: 76, grade: "A", decision: "bought", summary: "Helix reported that its phase 3 trial met its primary endpoint, and one analyst upgraded the stock the same day. Bought at 8% of the portfolio.",
        links: [{ t: "PR Newswire · press release", u: "https://www.prnewswire.com/" }, { t: "Alpaca News · analyst upgrade", u: "https://alpaca.markets/" }] },
      { session_date: "2026-12-18", ticker: "NOK", company: "Nokia", total: 60, grade: "B", decision: "watch", summary: "Nokia and BT Group extended their partnership to 2034.", links: [] },
      { session_date: "2026-12-18", ticker: "CMCSA", company: "Comcast", total: 55, grade: "C", decision: "no_trade", summary: "JPMorgan upgraded Comcast to Overweight.", links: [] },
    ],
    sources: [
      ["SEC EDGAR", "Regulator filings", 0.7, 0, 0], ["Alpaca News (Benzinga)", "Trading platform", 0.7, 0, 0], ["PR Newswire", "Press releases", 0.7, 0, 0], ["Google News", "News aggregator", 0.7, 0, 0],
      ["CNBC", "News", 0.65, 0, 1], ["MarketWatch", "Journal and news", 0.7, 0, 0], ["Yahoo Finance", "Trading platform", 0.7, 0, 0], ["Federal Reserve", "Economic news", 0.7, 0, 0],
    ].map(([name, kind, trust, wins, losses], i) => ({ id: `s${i}`, name, kind, trust, wins, losses, active: true, feed_url: "https://example.invalid/" })),
    activeKey: "Key 2",
    asOf: "2026-12-18T21:30:00Z",
    run: { itemsRead: 142, extracted: 142, status: "done", startedAt: "2026-12-18T12:30:00Z", endedAt: "2026-12-18T12:41:00Z" },
  };
}

/** One simulated market tick for the sample preview: nudges prices so the numbers and charts visibly move. */
export function tick(d: Data): Data {
  const delta = Math.round((Math.random() - 0.45) * 26000) / 100; // about -$117 to +$143
  const value = Math.round((d.latest!.portfolio_value + delta) * 100) / 100;
  const open = d.open.map((o) => ({ ...o, unrealised_pnl: Math.round((o.unrealised_pnl + delta / d.open.length + (Math.random() - 0.5) * 20) * 100) / 100 }));
  const history = d.history.map((h, i) => (i === d.history.length - 1 ? { ...h, portfolio_value: value } : h));
  const family = d.family.map((f, i) => (i === d.family.length - 1 ? { ...f, share_value: Math.round((value / 14) * 100) / 100 } : f));
  return { ...d, latest: { ...d.latest, portfolio_value: value, day_pnl: Math.round((d.latest!.day_pnl + delta) * 100) / 100, total_pnl: Math.round((value - 100000) * 100) / 100, running_cost: Math.round((d.latest!.running_cost + 0.001) * 1000) / 1000 }, open, history, family, asOf: new Date().toISOString() };
}
