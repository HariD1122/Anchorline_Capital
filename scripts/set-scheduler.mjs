// Stores the app URL and CRON_SECRET in Supabase Vault (read from .env.local; values are never printed).
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
const env = Object.fromEntries(readFileSync(".env.local", "utf8").split(/\r?\n/).filter((l) => l.includes("=") && !l.startsWith("#")).map((l) => { const i = l.indexOf("="); return [l.slice(0, i).trim(), l.slice(i + 1).trim().replace(/^"|"$/g, "")]; }));
const url = process.argv[2];
const db = createClient(env.SUPABASE_URL ?? env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SECRET_KEY ?? env.SUPABASE_SERVICE_ROLE_KEY);
const { error } = await db.rpc("set_scheduler_config", { p_url: url, p_secret: env.CRON_SECRET });
console.log(error ? "FAILED: " + error.message : "scheduler config stored for " + url);
