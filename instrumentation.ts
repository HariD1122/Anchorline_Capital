import { assertPaperOnly } from "@/lib/env";

// Runs once when the server starts. A non-paper trading URL stops the app.
export function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    try {
      assertPaperOnly();
    } catch (e) {
      console.error(e instanceof Error ? e.message : e);
      process.exit(1);
    }
  }
}
