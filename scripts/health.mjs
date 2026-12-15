// npm run health: checks that every tool, token and API works together.
// Reads .env.local (or the real environment). Read-only except check 3 (a test row
// that is written and deleted) and check 9 (one email to REPORT_BCC, only with --full).
const E = process.env;
const full = process.argv.includes("--full");
const results = [];
const check = async (n, name, fn) => {
  try { const note = await fn(); results.push([n, name, true, note ?? ""]); }
  catch (e) { results.push([n, name, false, String(e.message ?? e).slice(0, 160)]); }
};
const j = async (url, opts) => {
  const r = await fetch(url, opts);
  const t = await r.text();
  if (!r.ok) throw new Error(`${r.status} ${t.slice(0, 120)}`);
  try { return JSON.parse(t); } catch { return t; }
};
const alpacaH = { "APCA-API-KEY-ID": E.ALPACA_API_KEY_ID, "APCA-API-SECRET-KEY": E.ALPACA_API_SECRET_KEY };
const sbSecret = { apikey: E.SUPABASE_SECRET_KEY, Authorization: `Bearer ${E.SUPABASE_SECRET_KEY}`, "Content-Type": "application/json" };
const sbPub = { apikey: E.SUPABASE_PUBLISHABLE_KEY, Authorization: `Bearer ${E.SUPABASE_PUBLISHABLE_KEY}`, "Content-Type": "application/json" };
const REQUIRED = ["ALPACA_API_KEY_ID","ALPACA_API_SECRET_KEY","ALPACA_BASE_URL","ALPACA_DATA_URL","GEMINI_API_KEY_1","GEMINI_API_KEY_2","GEMINI_API_KEY_3","SUPABASE_URL","SUPABASE_PUBLISHABLE_KEY","SUPABASE_SECRET_KEY","GMAIL_CLIENT_ID","GMAIL_CLIENT_SECRET","GMAIL_REFRESH_TOKEN","GMAIL_SENDER","REPORT_TO","REPORT_BCC","KARTHIK_ADDRESS","SEC_USER_AGENT","CRON_SECRET"];

await check(1, "Vercel deployment", async () => {
  const url = E.APP_URL || "https://anchorline-capital-psi.vercel.app";
  const r = await fetch(url); if (r.status !== 200) throw new Error(`HTTP ${r.status}`); return url;
});
await check(2, "Environment variables", async () => {
  const miss = REQUIRED.filter((k) => !E[k]?.trim()); if (miss.length) throw new Error("missing: " + miss.join(", "));
  if (E.ALPACA_BASE_URL.replace(/\/+$/, "").replace(/\/v2$/, "") !== "https://paper-api.alpaca.markets") throw new Error("ALPACA_BASE_URL is not the paper URL");
  return `${REQUIRED.length} present`;
});
await check(3, "Supabase server access", async () => {
  const base = `${E.SUPABASE_URL}/rest/v1/audit_log`;
  const r = await j(base, { method: "POST", headers: { ...sbSecret, Prefer: "return=representation" }, body: JSON.stringify({ job: "health", action: "health-check test row" }) });
  await j(`${base}?id=eq.${r[0].id}`, { method: "DELETE", headers: sbSecret }); return "row written and deleted";
});
await check(4, "Supabase public access", async () => {
  await j(`${E.SUPABASE_URL}/rest/v1/v_sources?select=name&limit=1`, { headers: sbPub });
  const w = await fetch(`${E.SUPABASE_URL}/rest/v1/sources`, { method: "POST", headers: sbPub, body: JSON.stringify({ name: "x", kind: "y" }) });
  if (w.ok) throw new Error("public key can WRITE"); return `view read ok, write refused (${w.status})`;
});
await check(5, "Alpaca trading API", async () => {
  const base = E.ALPACA_BASE_URL.replace(/\/+$/, "").replace(/\/v2$/, "");
  const a = await j(`${base}/v2/account`, { headers: alpacaH });
  const c = await j(`${base}/v2/clock`, { headers: alpacaH });
  const cal = await j(`${base}/v2/calendar?start=2026-12-01&end=2026-12-31`, { headers: alpacaH });
  return `status ${a.status}, cash ${a.cash}, clock ok, ${cal.length} Dec trading days`;
});
await check(6, "Alpaca market data", async () => {
  const b = await j(`${E.ALPACA_DATA_URL}/v2/stocks/AAPL/bars?timeframe=1Day&start=2026-12-01&limit=5&feed=iex`, { headers: alpacaH });
  const n = await j(`${E.ALPACA_DATA_URL}/v1beta1/news?symbols=AAPL&limit=3`, { headers: alpacaH });
  return `${b.bars?.length ?? 0} bars, ${n.news?.length ?? 0} news`;
});
await check(7, "Gemini keys", async () => {
  // Owner decision 15 Dec 2026: run on keys 2 and 3; key 1 was rejected as invalid.
  // Pass when at least 2 keys answer; key 1 is reported but does not fail the check.
  const model = E.GEMINI_MODEL || "gemini-3.5-flash"; const ok = []; const bad = [];
  for (const i of [1, 2, 3]) {
    try {
      const r = await j(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: "POST", headers: { "x-goog-api-key": E[`GEMINI_API_KEY_${i}`], "Content-Type": "application/json" },
        body: JSON.stringify({ contents: [{ parts: [{ text: 'Reply with JSON {"ok":true}' }] }], generationConfig: { temperature: 0, responseMimeType: "application/json" } }),
      });
      if (!r.candidates?.length) throw new Error("no candidates"); ok.push(i);
    } catch { bad.push(i); }
  }
  if (ok.length < 2) throw new Error(`only keys ${ok.join(",") || "none"} answered`);
  return `keys ${ok.join(",")} answered (${model})${bad.length ? `; key ${bad.join(",")} unavailable (expected: key 1)` : ""}`;
});
const gmailToken = async () => {
  const body = new URLSearchParams({ client_id: E.GMAIL_CLIENT_ID, client_secret: E.GMAIL_CLIENT_SECRET, refresh_token: E.GMAIL_REFRESH_TOKEN, grant_type: "refresh_token" });
  const r = await j("https://oauth2.googleapis.com/token", { method: "POST", body });
  return r.access_token;
};
await check(8, "Gmail token", async () => {
  const t = await gmailToken();
  const p = await j("https://gmail.googleapis.com/gmail/v1/users/me/profile", { headers: { Authorization: `Bearer ${t}` } });
  return `mailbox profile read (${p.messagesTotal} messages)`;
});
await check(9, "Gmail send", async () => {
  if (!full) return "skipped (run with --full)";
  const t = await gmailToken();
  const raw = Buffer.from(`From: ${E.GMAIL_SENDER}\r\nTo: ${E.REPORT_BCC}\r\nSubject: Anchorline health check\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nHealth check test email.`).toString("base64url");
  await j("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", { method: "POST", headers: { Authorization: `Bearer ${t}`, "Content-Type": "application/json" }, body: JSON.stringify({ raw }) });
  return "sent to REPORT_BCC";
});
await check(10, "SEC EDGAR", async () => {
  await j("https://data.sec.gov/submissions/CIK0000320193.json", { headers: { "User-Agent": E.SEC_USER_AGENT } }); return "200";
});
await check(11, "News sources", async () => {
  const s = await j(`${E.SUPABASE_URL}/rest/v1/sources?select=name,feed_url,active`, { headers: sbSecret });
  const down = []; let up = 0;
  for (const x of s.filter((x) => x.active)) {
    if (!x.feed_url) { down.push(`${x.name} (no feed set)`); continue; }
    try { const hdr = x.feed_url.includes("data.alpaca.markets") ? { "APCA-API-KEY-ID": E.ALPACA_API_KEY_ID, "APCA-API-SECRET-KEY": E.ALPACA_API_SECRET_KEY } : { "User-Agent": x.feed_url.includes("sec.gov") ? (E.SEC_USER_AGENT || "Anchorline") : "Mozilla/5.0 (compatible; AnchorlineBot/1.0)" }; const r = await fetch(x.feed_url, { headers: hdr }); r.ok ? up++ : down.push(`${x.name} (${r.status})`); } catch { down.push(`${x.name} (unreachable)`); }
  }
  return `${up} up; down: ${down.join("; ") || "none"}`;
});
await check(12, "Scheduler", async () => {
  const r = await j(`${E.SUPABASE_URL}/rest/v1/rpc/scheduler_status`, { method: "POST", headers: { ...sbSecret, "Content-Type": "application/json" }, body: "{}" });
  if (r.active_jobs < 7) throw new Error(`only ${r.active_jobs} cron jobs active`); if (!r.config_ok) throw new Error("scheduler URL/secret not stored");
  if (r.recent_failures > 0) throw new Error(`${r.recent_failures} cron failures in the last day`);
  return `${r.active_jobs} jobs active, config ok, last run ${r.last_run ?? "none yet"}`;
});

for (const [n, name, ok, note] of results) console.log(`${ok ? "PASS" : "FAIL"}  ${String(n).padStart(2)}  ${name.padEnd(24)} ${note}`);
const failed = results.filter((r) => !r[2]).length;
console.log(`\n${results.length - failed}/${results.length} checks passing`);
process.exit(failed ? 1 : 0);
