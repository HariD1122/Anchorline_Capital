import { NextResponse } from "next/server";
import { z } from "zod";
import { NO_STORE, serverDb } from "@/lib/db";
export const dynamic = "force-dynamic";
const Body = z.object({ key: z.enum(["Key 1", "Key 2", "Key 3"]) }).strict();

// Manual choice of which Gemini key is tried first. Failover to the next key still happens automatically.
export async function POST(req: Request) {
  const p = Body.safeParse(await req.json().catch(() => null)); if (!p.success) return NextResponse.json({ error: "invalid key label" }, { status: 400, headers: NO_STORE });
  const db = serverDb();
  await db.from("settings").upsert({ key: "active_gemini_key", value: p.data.key, updated_at: new Date().toISOString() });
  await db.from("audit_log").insert({ job: "dashboard", action: "gemini key chosen manually", detail: { key: p.data.key } });
  return NextResponse.json({ ok: true }, { headers: NO_STORE });
}
