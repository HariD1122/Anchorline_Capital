// Server-side environment access. Nothing here may be imported by client components.
export const PAPER_URL = "https://paper-api.alpaca.markets";

export const REQUIRED_ENV = [
  "ALPACA_API_KEY_ID",
  "ALPACA_API_SECRET_KEY",
  "ALPACA_BASE_URL",
  "ALPACA_DATA_URL",
  "GEMINI_API_KEY_1",
  "GEMINI_API_KEY_2",
  "GEMINI_API_KEY_3",
  "SUPABASE_URL",
  "SUPABASE_PUBLISHABLE_KEY",
  "SUPABASE_SECRET_KEY",
  "GMAIL_CLIENT_ID",
  "GMAIL_CLIENT_SECRET",
  "GMAIL_REFRESH_TOKEN",
  "GMAIL_SENDER",
  "REPORT_TO",
  "REPORT_BCC",
  "KARTHIK_ADDRESS",
  "SEC_USER_AGENT",
  "CRON_SECRET",
] as const;

/** Hard rule 1: paper only. The app refuses to start with any other trading URL. */
export function assertPaperOnly(url: string | undefined = process.env.ALPACA_BASE_URL): void {
  const clean = (url ?? "").trim().replace(/\/+$/, "").replace(/\/v2$/, "");
  if (clean !== PAPER_URL) {
    throw new Error(`Refusing to start: ALPACA_BASE_URL must be ${PAPER_URL} (paper trading only).`);
  }
}

export function missingEnv(): string[] {
  return REQUIRED_ENV.filter((k) => !process.env[k] || process.env[k]!.trim() === "");
}
