// System test: real Gmail send + real Gemini wording, seeded in-memory data, recipient = REPORT_BCC only (never the squad address).
import { MemoryStore } from "../lib/store.ts";
import { GmailMail } from "../lib/mail.ts";
import { runReport } from "../lib/jobs/report.ts";
const to = process.env.REPORT_BCC!; if (!to) throw new Error("REPORT_BCC missing");
const store = new MemoryStore();
store.newsList.push({ id: "n1", run_date: "2026-12-17", source_name: "PR Newswire", url: "https://www.prnewswire.com/", title: "Sample", published_at: new Date().toISOString(), excerpt: null });
store.signalsList.push({ id: "s1", session_date: "2026-12-17", ticker: "RTX", company: "RTX Corp", news_item_id: "n1", c1: 10, c2: 20, c3: 10, c4: 10, c5: 10, c6: 7, c7: 10, c8: 0, total: 77, grade: "A", decision: "planned", reason: "NATO agency awarded a multi-year procurement contract worth about 2.4 billion euros", source_name: "PR Newswire" });
store.portfolioList.push({ session_date: "2026-12-16", portfolio_value: 100000, cash: 100000, day_pnl: 0, total_pnl: 0, completed_trades: 0, running_cost: 0.05 });
const cal = [{ date: "2026-12-17", open: "09:30", close: "16:00" }];
const r = await runReport({ store, mail: new GmailMail(), now: new Date("2026-12-17T13:30:00Z"), cal, env: { ...process.env, REPORT_TO: to, REPORT_BCC: "" } as never, checkLinks: false, gem: { minGapMs: 0 } });
console.log(JSON.stringify(r)); console.log(store.emails[0]?.body ?? "(no email)");
console.log("audit:", store.auditLog.map((a) => a.action).join(" | "));
