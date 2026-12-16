# Anchorline Capital

Autonomous, news-driven **paper**-trading system for a family office (Alpaca paper account only). Every evening it reads the last 48 hours of market news, scores each company event 0–100 on 8 checks, emails the plan, buys Grade A stocks with limit orders, watches them, and sells by the 3rd trading day.

**Author:** Hari
**Pilot:** 16–30 Dec 2026, live since 16 Dec 6:00 pm IST.

- **Stack:** Next.js 16 on Vercel · Supabase (Postgres, pg_cron, Vault, Storage) · Gemini (labelling and writing only) · Gmail API · Alpaca paper trading and market data · SEC EDGAR.
- **Component map:** [docs/COMPONENT-MAP.md](docs/COMPONENT-MAP.md) covers architecture, timeline, pipeline, scoring, rules, emails, dashboard and database.
- **Test cases and bug log:** [docs/TEST-CASES.md](docs/TEST-CASES.md).

## Key parameters (`config/pilot.ts`)

| Area | Value |
|---|---|
| Starting cash | $100,000; 14 families share it equally |
| Position size / cap | 8% per buy / 10% hard cap |
| Cash floor | 20% |
| New buys per day | at most 3, highest score first; never a ticker already held |
| Limit price | at most +0.5% above last; unfilled buys cancelled at 9:15 pm IST |
| Stop-loss / daily loss limit | −5% per position / −3% portfolio (stops new buys) |
| Holding period | sold on the 3rd trading day |
| Grades | **A ≥ 70** (owner decision 16 Dec 2026) and checks 1 and 2 above 0 · B 60–69 · C < 60 |
| Liquidity (check 7) | 20-day average dollar volume ≥ $20M (full-market SIP) and price move ≤ 8% |
| News | 48 h window, up to 150 items a day, 10 per Gemini call, max 4 per ticker |
| Source trust | 0.1–1.0, ±0.05 per closed trade |
| Gemini | `gemini-3.5-flash` (fallback `gemini-3.5-flash-lite`) on keys 2 and 3 |

### Scoring weights

Specific verified event 20 · Fresh news 15 · Size of surprise 15 · Positive fundamental tone 10 · Unusual volume 10 · Expert confirmation 10 · Tradeable not hype 10 · Source trust 10. If the proof sentence is not found word for word in the article, the score is 0. Negative news scores 0. If check 1 or check 2 scores 0, the total is 0.

### Daily schedule (IST, derived from the Alpaca calendar)

| Time | Job |
|---|---|
| 6:00 pm | news pipeline (retries every 10 min) |
| 7:00 pm | report email |
| 8:15 pm | orders |
| every 15 min | monitor |
| 9:15 pm | unfilled buys cancelled |
| 1:30 am | exits (11:00 pm on an early close) |
| 3:00 am | close-out |
| 5th of each month, 4:00 am | monthly PDF |

## Repository layout

| Path | Contents |
|---|---|
| `app/` | dashboard (4 tabs) and API routes (`/api/jobs/[job]`, `/api/data`, `/api/sources`, `/api/key`, `/api/export/[who]`, `/api/health`) |
| `lib/jobs/` | pipeline, report, trading (orders, monitor, exits, close-out), inbox, monthly |
| `lib/` | scoring, rules, sourcing, evidence checks (`confirm.ts`), grounding guard, broker, mail, Gemini, time and calendar |
| `config/pilot.ts` | every tunable default |
| `supabase/migrations/` | schema, security rules, views, scheduler (0001–0007) |
| `tests/` | unit and scenario tests (`npm test`) |
| `scripts/` | health check, secret scan, scheduler setup, end-to-end checks |

## Commands

```
npm test            # 86 tests
npm run typecheck
npm run build
npm run health      # checks every integration
npm run secret-scan # checks the repo for leaked values
```

## Security

All keys live in environment variables (Vercel and a git-ignored `.env.local`; the names are listed in `lib/env.ts`). None are stored in this repo. The broker refuses any non-paper Alpaca URL. Instructions received by email are acknowledged but never executed.
