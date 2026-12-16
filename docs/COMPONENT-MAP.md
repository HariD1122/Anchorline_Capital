# Anchorline Capital: component map

How the parts of the system connect, what each one does, and where it lives in the code. Accurate as of 16 Dec 2026; every value quoted here comes from `config/pilot.ts`, `lib/scoring.ts`, `lib/rules.ts`, `lib/time.ts` or the live database.

## 1. System overview

```mermaid
flowchart LR
  subgraph Supabase["Supabase (database + scheduler)"]
    CRON["pg_cron: 10 jobs<br/>fire_job() via pg_net"]
    DB[("Postgres tables<br/>+ read-only views")]
    VAULT["Vault: app URL + cron secret"]
    STORE["Storage bucket<br/>monthly PDFs"]
  end

  subgraph Vercel["Vercel (Next.js 16)"]
    JOBS["/api/jobs/[job]<br/>secret-checked"]
    DISPATCH["lib/dispatch.ts<br/>isDue + lock"]
    PIPE["Pipeline<br/>lib/jobs/pipeline.ts"]
    REPORT["Report<br/>lib/jobs/report.ts"]
    TRADING["Orders / monitor / exits / close-out<br/>lib/jobs/trading.ts"]
    INBOX["Inbox replies<br/>lib/jobs/inbox.ts"]
    MONTHLY["Monthly PDF<br/>lib/jobs/monthly.ts"]
    UI["Dashboard<br/>app/dashboard.tsx"]
    API["/api/data · /api/sources · /api/key<br/>/api/export/[who] · /api/health"]
  end

  subgraph External["Outside services"]
    NEWS["8 news sources"]
    SEC["SEC EDGAR<br/>8-K + Form 4"]
    GEM["Gemini<br/>keys 2 and 3"]
    ALP["Alpaca PAPER<br/>orders + market data"]
    GMAIL["Gmail API"]
  end

  CRON --> VAULT --> JOBS --> DISPATCH
  DISPATCH --> PIPE & REPORT & TRADING & INBOX & MONTHLY
  PIPE --> NEWS & SEC & GEM & ALP
  REPORT --> GEM & GMAIL
  TRADING --> ALP
  INBOX --> GMAIL & GEM
  MONTHLY --> STORE
  PIPE & REPORT & TRADING & INBOX & MONTHLY --> DB
  UI --> API --> DB
  API --> ALP
```

## 2. Daily timeline (IST, normal December day)

All times are derived from the Alpaca market calendar in `lib/time.ts`, so they shift automatically with US daylight saving and early closes. pg_cron fires both UTC variants; `isDue` lets only the right one run.

```mermaid
flowchart LR
  A["6:00 pm<br/>Pipeline<br/>open − 120 min<br/>retries every 10 min"] --> B["7:00 pm<br/>Report email<br/>open − 60"]
  B --> C["8:15 pm<br/>Orders<br/>open + 15"]
  C --> D["8:15 pm → 2:15 am<br/>Monitor every 15 min"]
  D --> E["9:15 pm<br/>Unfilled buys cancelled<br/>open + 75"]
  E --> F["1:30 am<br/>Exits (day 3)<br/>close − 60<br/>11:00 pm on early close"]
  F --> G["3:00 am<br/>Close-out<br/>close + 30"]
```

| Job | pg_cron (UTC) | Real moment | Code |
|---|---|---|---|
| inbox | every 5 min | every run | `lib/jobs/inbox.ts` |
| pipeline | `*/10 11-13 * * 1-5` | open − 120 min, re-fired up to 55 min until complete | `lib/jobs/pipeline.ts` |
| report | `30 12,13 * * 1-5` | open − 60 min | `lib/jobs/report.ts` |
| orders | `45 13,14 * * 1-5` | open + 15 min | `runOrders` in `lib/jobs/trading.ts` |
| monitor | `*/15 13-21 * * 1-5` | open + 15 → close − 15; also cancels unfilled buys after open + 75 | `runMonitor`, `cancelUnfilled` |
| exits | `0 19,20` and `30 16,17 * * 1-5` | close − 60 (close − 30 on an early close) | `runExits` |
| closeout | `30 17,18,20,21 * * 1-5` | close + 30 | `runCloseOut` |
| monthly | 4th 22:30/23:30 and 5th 00:00–03:30 | 5th of the month, 4:00 am IST | `lib/jobs/monthly.ts` |

Each job runs under a database lock (`job_runs`), so a second copy never runs at the same time.

## 3. Pipeline: from news to a scored signal

```mermaid
flowchart TD
  S1["Fetch 48 h of news<br/>lib/sourcing.ts fetchAll"] --> S2["Dedup + rank + cap 150<br/>max 4 per ticker"]
  S2 --> S3["Gemini extraction, 10 per call<br/>lib/extract.ts"]
  S3 --> S4{"Proof sentence found<br/>word for word in the article?<br/>lib/grounding.ts"}
  S4 -- no --> X1["Score 0 (proof_failed)"]
  S4 -- yes --> S5{"Ticker check<br/>lib/confirm.ts checkTicker<br/>exists · tradable · US exchange · name matches"}
  S5 -- no --> X2["Dropped, logged"]
  S5 -- yes --> S6["Evidence<br/>SEC 8-K (48 h, event items)<br/>company press release<br/>analyst upgrade · Form 4 insider buy"]
  S6 --> S7["Market data (Alpaca)<br/>SIP: liquidity + gap<br/>IEX: unusual volume"]
  S7 --> S8["scoreSignal<br/>lib/scoring.ts"]
  S8 --> S9["Rule engine<br/>lib/rules.ts approveBuy"]
  S9 --> S10["signals table:<br/>planned / watch / rejected"]
```

### Sources and starting trust (live, set by the owner on the dashboard 15 Dec 2026)

| Source | Trust |
|---|---|
| SEC EDGAR | 0.80 |
| PR Newswire | 0.90 |
| Federal Reserve | 0.90 |
| CNBC | 0.80 |
| Alpaca News (Benzinga) | 0.75 |
| Yahoo Finance | 0.70 |
| MarketWatch | 0.65 |
| Google News | 0.60 |

Trust moves ±0.05 after each closed trade (win +, loss −), kept between 0.1 and 1.0, at close-out.

## 4. Scoring (lib/scoring.ts)

| # | Check | Max | Points |
|---|---|---|---|
| 1 | Specific, verified event | 20 | 20 confirmed by SEC 8-K or company release · 10 clear but unconfirmed · 0 none |
| 2 | Fresh news | 15 | 15 under 12 h · 10 under 24 h · 5 under 48 h · 0 older or a rehash |
| 3 | Size of the surprise | 15 | Earnings: 15 EPS and revenue beat · 8 one beat. Other: 15 large · 8 moderate · 0 small |
| 4 | Positive tone about fundamentals | 10 | 10 positive and about fundamentals · 5 positive only |
| 5 | Unusual volume | 10 | 10 at 2× the 20-day average or more · 5 at 1.5× (Alpaca IEX) |
| 6 | Expert confirmation | 10 | 10 analyst upgrade or open-market insider buy (Form 4) within 48 h |
| 7 | Tradeable, not hype | 10 | 10 when 20-day average dollar volume ≥ $20M (SIP) and the price has not moved more than 8% |
| 8 | Source trust | 10 | round(trust × 10) |

**Gates:** a proof sentence not found in the article, or negative news, scores 0. Check 1 or check 2 at 0 makes the total 0.

**Grades:** A ≥ **70** (owner decision 16 Dec 2026) and checks 1 and 2 above 0 · B 60–69 · C below 60. Only Grade A is bought; B is watched.

## 5. Trading rules (lib/rules.ts, lib/jobs/trading.ts)

```mermaid
flowchart TD
  P["Planned Grade A signal<br/>(listed in the evening email)"] --> R1["Open re-check<br/>re-measure checks 5 and 7"]
  R1 -- "no longer A" --> RJ["Rejected, logged"]
  R1 -- "still A" --> R2{"approveBuy"}
  R2 -- fails --> RJ
  R2 -- passes --> O["Limit buy, day order<br/>limit ≤ last + 0.5%"]
  O --> F["Fill → open trade (day 1)"]
  F --> M{"Monitor every 15 min"}
  M -- "−5% from entry" --> SL["Stop-loss sell"]
  M -- "over 10% of portfolio" --> TR["Trim to cap"]
  M -- "day 3" --> EX["Exit sell"]
```

| Rule | Value |
|---|---|
| Account | Alpaca **paper** only (`paper-api.alpaca.markets`); cash only, long only |
| Position size | 8% of portfolio per buy |
| Position cap | 10% (hard rule; trimmed if exceeded) |
| Cash floor | 20% of portfolio stays in cash |
| New buys per day | at most 3 (highest score first) |
| Never buy | a ticker already held |
| Limit price | at most 0.5% above the last price; day order |
| Unfilled buys | cancelled at 9:15 pm IST (open + 75 min) |
| Stop-loss | −5% from entry |
| Daily loss limit | −3% of portfolio stops new buys that day |
| Holding period | sold on the 3rd trading day (weekends and holidays skipped) |
| Open re-check | can only remove a planned buy, never add one, so every trade was in the evening email |
| Every order | carries a signal id (client order id), a reason and a source name |

## 6. Emails and inbox

| Email | When | To |
|---|---|---|
| Daily report | 7:00 pm IST on trading days | Karthik (squad address), BCC owner |
| Report content | planned buys with source links, sells, open positions, portfolio numbers, the full scoring table (company, event, 8 checks, total, grade) | text + HTML |
| Inbox replies | every 5 min | Questions answered from stored data only; instructions are acknowledged but **never executed**; unclear messages get a clarifying reply |

Every number in a Gemini-written email is checked against the stored facts (`verifyReport`); if a number cannot be traced to the data, the email is not sent and an alert is raised.

## 7. Dashboard (app/dashboard.tsx)

| Tab | Shows |
|---|---|
| Karthik | portfolio value, P&L, cash, running cost, open positions, email log, trade log, score breakdown, PDF export |
| Family | share value over time (portfolio ÷ 14 families) |
| Mr Anand | portfolio value over time, PDF export |
| News | today's scored news cards with source links, sources and trust (add / edit / delete) |

## 8. Database (supabase/migrations)

| Table | Holds |
|---|---|
| `news_items` | fetched stories and Gemini extraction |
| `signals` | per-company scores c1–c8, total, grade, decision |
| `trades`, `orders` | each buy/sell, linked to Alpaca order ids |
| `portfolio_daily` | daily snapshot (value, cash, P&L, running cost) |
| `sources` | sources, trust, wins, losses |
| `emails_sent`, `inbox_messages` | outgoing mail and inbox handling |
| `job_runs`, `audit_log`, `alerts` | locks, full audit trail, open alerts |
| `llm_usage`, `settings`, `monthly_reports` | Gemini cost, runtime settings, saved PDFs |

The dashboard reads only through `v_*` views with row-level security; writes go through server routes with the secret key.

| Migration | Adds |
|---|---|
| 0001 | core tables and the 8 sources |
| 0002 | row-level security, dashboard views, storage bucket |
| 0003 | `trades.learned` flag for trust updates |
| 0004 | pg_cron schedule, `fire_job`, vault config |
| 0005 | `scheduler_status()` health check |
| 0006 | source name on the open-position breakdown |
| 0007 | news cards include ordered signals |

## 9. Configuration and secrets

All tunable defaults live in `config/pilot.ts`. Keys live only in environment variables (Vercel and a git-ignored `.env.local`), never in this repo; `npm run secret-scan` and the GitHub secret-scan workflow check for leaks.

Environment variables: `ALPACA_API_KEY_ID`, `ALPACA_API_SECRET_KEY`, `ALPACA_BASE_URL`, `ALPACA_DATA_URL`, `CRON_SECRET`, `GEMINI_API_KEY_1..3`, `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, `GMAIL_REFRESH_TOKEN`, `GMAIL_SENDER`, `KARTHIK_ADDRESS`, `REPORT_TO`, `REPORT_BCC`, `SEC_USER_AGENT`, `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`.
