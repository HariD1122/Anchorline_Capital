# Anchorline Capital

Autonomous, news-driven paper-trading system (Alpaca paper account only). Next.js on Vercel, Supabase for data and scheduling, Gemini for text labelling, Gmail API for email.

- `config/pilot.ts` holds every tunable default.
- `supabase/migrations` holds the database schema, security rules and dashboard views.
- `npm run health` checks every integration; `npm run secret-scan` checks the repo for leaked values.

All keys live in environment variables (see `lib/env.ts` for the list). None are stored in this repo.
