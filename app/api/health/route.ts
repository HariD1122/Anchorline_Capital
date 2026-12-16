import { NextResponse } from "next/server";
import { createHash, timingSafeEqual } from "node:crypto";
import { NO_STORE } from "@/lib/db";
import { PAPER_URL, REQUIRED_ENV } from "@/lib/env";

export const dynamic = "force-dynamic";

// Read-only health check of the live deployment, locked behind the scheduler secret.
// It never returns a secret: only an 8-character fingerprint of each setting, so the
// owner can confirm the live settings equal their own copy, plus each connection's result.

function authorised(req: Request): boolean {
  const want = process.env.CRON_SECRET ?? ""; const got = req.headers.get("x-cron-secret") ?? "";
  if (!want || want.length !== got.length) return false;
  return timingSafeEqual(Buffer.from(want), Buffer.from(got));
}
const fp = (v: string | undefined) => (v ? createHash("sha256").update(v).digest("hex").slice(0, 8) : null);
const mask = (s: string | undefined) => (s ? s.replace(/^(.).*?@/, "$1***@") : null);
const tail = (s: string | undefined) => (s ? `***${s.slice(-4)}` : null);
const timed = <T,>(p: Promise<T>) => Promise.race([p, new Promise<never>((_, r) => setTimeout(() => r(new Error("timeout")), 15000))]);
const safe = async <T,>(f: () => Promise<T>) => { try { return { ok: true, ...(await timed(f())) }; } catch (e) { return { ok: false, error: e instanceof Error ? e.message.slice(0, 120) : "failed" }; } };

export async function GET(req: Request) {
  if (!authorised(req)) return NextResponse.json({ error: "unauthorised" }, { status: 401 });
  const e = process.env;
  const fingerprints = Object.fromEntries(REQUIRED_ENV.map((k) => [k, fp(e[k])]));

  const [alpaca, gmail, gemini, supabase] = await Promise.all([
    safe(async () => {
      const r = await fetch(`${PAPER_URL}/v2/account`, { headers: { "APCA-API-KEY-ID": e.ALPACA_API_KEY_ID ?? "", "APCA-API-SECRET-KEY": e.ALPACA_API_SECRET_KEY ?? "" }, cache: "no-store" });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const a = await r.json() as { account_number: string; status: string; cash: string; equity: string };
      const o = await fetch(`${PAPER_URL}/v2/orders?status=all&limit=500`, { headers: { "APCA-API-KEY-ID": e.ALPACA_API_KEY_ID ?? "", "APCA-API-SECRET-KEY": e.ALPACA_API_SECRET_KEY ?? "" }, cache: "no-store" }).then((x) => x.json()) as unknown[];
      return { host: new URL(PAPER_URL).host, account: tail(a.account_number), status: a.status, cash: Number(a.cash), equity: Number(a.equity), ordersEver: Array.isArray(o) ? o.length : null };
    }),
    safe(async () => {
      const t = await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ client_id: e.GMAIL_CLIENT_ID ?? "", client_secret: e.GMAIL_CLIENT_SECRET ?? "", refresh_token: e.GMAIL_REFRESH_TOKEN ?? "", grant_type: "refresh_token" }) }).then((x) => x.json()) as { access_token?: string; scope?: string; error?: string };
      if (!t.access_token) throw new Error(t.error ?? "no access token");
      const p = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/profile", { headers: { authorization: `Bearer ${t.access_token}` } }).then((x) => x.json()) as { emailAddress?: string };
      return { mailbox: mask(p.emailAddress), canSend: /gmail\.send|mail\.google\.com/.test(t.scope ?? ""), canRead: /gmail\.modify|gmail\.readonly|mail\.google\.com/.test(t.scope ?? "") };
    }),
    safe(async () => {
      const out: Record<string, boolean> = {};
      for (const k of ["GEMINI_API_KEY_1", "GEMINI_API_KEY_2", "GEMINI_API_KEY_3"]) {
        const v = e[k]; if (!v) { out[k] = false; continue; }
        out[k] = (await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=1", { headers: { "x-goog-api-key": v } })).ok;
      }
      return { keysAnswering: out };
    }),
    safe(async () => {
      const r = await fetch(`${e.SUPABASE_URL}/rest/v1/sources?select=name`, { headers: { apikey: e.SUPABASE_SECRET_KEY ?? "", authorization: `Bearer ${e.SUPABASE_SECRET_KEY ?? ""}` } });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return { project: new URL(e.SUPABASE_URL ?? "http://x").host.split(".")[0], sources: (await r.json() as unknown[]).length };
    }),
  ]);
  return NextResponse.json({ asOf: new Date().toISOString(), fingerprints, alpaca, gmail, gemini, supabase }, { headers: NO_STORE });
}
