// Builds the production runtime (server only): Supabase store, Alpaca paper broker, Gmail, market data.
import { AlpacaBroker } from "./broker.ts";
import { EdgarChecks } from "./confirm.ts";
import type { Runtime } from "./dispatch.ts";
import { AlpacaMarketData } from "./jobs/pipeline.ts";
import { GmailMail } from "./mail.ts";
import { supabaseMonthlyIO } from "./monthly-io.ts";
import { SupabaseStore } from "./supabase-store.ts";

export async function buildRuntime(now = new Date()): Promise<Runtime> {
  const broker = new AlpacaBroker(); // refuses any non-paper URL
  const day = 86400e3; const iso = (d: Date) => d.toISOString().slice(0, 10);
  // Calendar from before the oldest possible open position to well after the pilot, so day counts and exits are exact.
  const cal = await broker.getCalendar(iso(new Date(now.getTime() - 20 * day)), iso(new Date(now.getTime() + 60 * day)));
  return { store: new SupabaseStore(), broker, mail: new GmailMail(), market: new AlpacaMarketData(), edgar: new EdgarChecks(), cal, monthlyIO: supabaseMonthlyIO() };
}
