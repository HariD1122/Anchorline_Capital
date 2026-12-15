import { createClient } from "@supabase/supabase-js";
const noStore = (u: RequestInfo | URL, i?: RequestInit) => fetch(u, { ...i, cache: "no-store" });
/** Dashboard reads use the publishable key and the read-only views only. */
export const publicDb = () => createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_PUBLISHABLE_KEY!, { auth: { persistSession: false }, global: { fetch: noStore } });
/** Writes (sources, key choice) go through server routes with the secret key. */
export const serverDb = () => createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_SECRET_KEY!, { auth: { persistSession: false }, global: { fetch: noStore } });
export const NO_STORE = { "Cache-Control": "no-store, max-age=0" };
