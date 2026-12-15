import { NextResponse } from "next/server";
import { z } from "zod";
import { NO_STORE, serverDb } from "@/lib/db";
import { PILOT } from "@/config/pilot";
export const dynamic = "force-dynamic";

const Url = z.string().trim().url().max(500).refine((u) => /^https?:\/\//i.test(u), "must be http(s)");
const Add = z.object({ name: z.string().trim().min(2).max(80), kind: z.string().trim().min(2).max(60), feed_url: Url.nullable().optional(), trust: z.number().min(PILOT.trustMin).max(PILOT.trustMax).optional() }).strict();
const Edit = z.object({ id: z.string().uuid(), name: z.string().trim().min(2).max(80).optional(), kind: z.string().trim().min(2).max(60).optional(), feed_url: Url.nullable().optional(), active: z.boolean().optional(), trust: z.number().min(PILOT.trustMin).max(PILOT.trustMax).optional() }).strict();
const Del = z.object({ id: z.string().uuid() }).strict();
const bad = (e: z.ZodError) => NextResponse.json({ error: e.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") }, { status: 400, headers: NO_STORE });

async function audit(action: string, detail: unknown) { await serverDb().from("audit_log").insert({ job: "dashboard", action, detail }); }

export async function POST(req: Request) {
  const p = Add.safeParse(await req.json().catch(() => null)); if (!p.success) return bad(p.error);
  const { error } = await serverDb().from("sources").insert({ trust: PILOT.trustStart, ...p.data, active: true });
  if (error) return NextResponse.json({ error: error.message }, { status: 400, headers: NO_STORE });
  await audit("source added", p.data); return NextResponse.json({ ok: true }, { headers: NO_STORE });
}
export async function PATCH(req: Request) {
  const p = Edit.safeParse(await req.json().catch(() => null)); if (!p.success) return bad(p.error);
  const { id, ...patch } = p.data; const { error } = await serverDb().from("sources").update(patch).eq("id", id);
  if (error) return NextResponse.json({ error: error.message }, { status: 400, headers: NO_STORE });
  await audit("source edited", p.data); return NextResponse.json({ ok: true }, { headers: NO_STORE });
}
export async function DELETE(req: Request) {
  const p = Del.safeParse(await req.json().catch(() => null)); if (!p.success) return bad(p.error);
  const { error } = await serverDb().from("sources").delete().eq("id", p.data.id);
  if (error) return NextResponse.json({ error: error.message }, { status: 400, headers: NO_STORE });
  await audit("source deleted", p.data); return NextResponse.json({ ok: true }, { headers: NO_STORE });
}
