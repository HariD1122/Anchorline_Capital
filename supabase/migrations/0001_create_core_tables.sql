create extension if not exists pgcrypto with schema extensions;

create table public.sources (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  kind text not null,
  feed_url text,
  active boolean not null default true,
  trust numeric(3,2) not null default 0.70 check (trust >= 0.10 and trust <= 1.00),
  wins int not null default 0,
  losses int not null default 0,
  created_at timestamptz not null default now()
);

create table public.news_items (
  id uuid primary key default gen_random_uuid(),
  run_date date not null,
  source_name text not null,
  url text not null,
  title text not null,
  published_at timestamptz not null,
  excerpt text,
  ticker text,
  extraction jsonb,
  created_at timestamptz not null default now(),
  unique (url)
);

create table public.signals (
  id uuid primary key default gen_random_uuid(),
  session_date date not null,
  ticker text not null,
  company text,
  event_type text,
  proof_sentence text,
  summary text,
  news_item_id uuid references public.news_items(id) on delete set null,
  c1 int, c2 int, c3 int, c4 int, c5 int, c6 int, c7 int, c8 int,
  total int not null default 0,
  grade text not null default 'C' check (grade in ('A','B','C')),
  decision text not null default 'pending',
  reason text,
  source_name text,
  created_at timestamptz not null default now(),
  unique (session_date, ticker)
);

create table public.trades (
  id uuid primary key default gen_random_uuid(),
  signal_id uuid references public.signals(id) on delete set null,
  ticker text not null,
  company text,
  buy_date date,
  buy_price numeric(14,4),
  quantity numeric(18,6),
  sell_date date,
  sell_price numeric(14,4),
  pnl numeric(14,2),
  score int,
  grade text,
  reason text not null,
  source_name text not null,
  status text not null default 'planned' check (status in ('planned','open','closed','cancelled')),
  last_price numeric(14,4),
  day_held int,
  month text not null,
  created_at timestamptz not null default now(),
  unique (signal_id)
);

create table public.orders (
  id uuid primary key default gen_random_uuid(),
  trade_id uuid references public.trades(id) on delete set null,
  alpaca_order_id text unique,
  client_order_id text not null unique,
  side text not null check (side in ('buy','sell')),
  limit_price numeric(14,4),
  quantity numeric(18,6),
  status text not null default 'new',
  filled_price numeric(14,4),
  filled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.portfolio_daily (
  session_date date primary key,
  portfolio_value numeric(16,2) not null,
  cash numeric(16,2) not null,
  day_pnl numeric(16,2) not null default 0,
  total_pnl numeric(16,2) not null default 0,
  completed_trades int not null default 0,
  running_cost numeric(10,4) not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.emails_sent (
  id uuid primary key default gen_random_uuid(),
  kind text not null,
  recipients text not null,
  subject text not null,
  body text not null,
  gmail_id text,
  status text not null default 'sent',
  sent_at timestamptz not null default now()
);

create table public.inbox_messages (
  id uuid primary key default gen_random_uuid(),
  gmail_id text not null unique,
  thread_id text,
  received_at timestamptz,
  classification text,
  reply_id text,
  handled_at timestamptz,
  created_at timestamptz not null default now()
);

create table public.llm_usage (
  id uuid primary key default gen_random_uuid(),
  at timestamptz not null default now(),
  key_label text not null,
  model text not null,
  purpose text not null,
  input_tokens int not null default 0,
  output_tokens int not null default 0,
  estimated_cost numeric(10,6) not null default 0
);

create table public.settings (
  key text primary key,
  value jsonb not null,
  updated_at timestamptz not null default now()
);

create table public.job_runs (
  id uuid primary key default gen_random_uuid(),
  job text not null,
  session_date date,
  started_at timestamptz not null default now(),
  ended_at timestamptz,
  status text not null default 'running' check (status in ('running','done','failed','skipped')),
  chunk_state jsonb,
  error text
);
-- lock: only one running copy of a job at a time
create unique index job_runs_one_running on public.job_runs (job) where status = 'running';

create table public.audit_log (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  job text,
  action text not null,
  detail jsonb
);

create table public.monthly_reports (
  month text primary key,
  storage_path text not null,
  created_at timestamptz not null default now()
);

create table public.alerts (
  id uuid primary key default gen_random_uuid(),
  kind text not null,
  message text not null,
  raised_at timestamptz not null default now(),
  cleared_at timestamptz
);

create index on public.signals (session_date);
create index on public.trades (month);
create index on public.trades (status);
create index on public.orders (created_at);
create index on public.audit_log (at);
create index on public.llm_usage (at);

insert into public.sources (name, kind) values
  ('SEC EDGAR','Regulator filings'),
  ('Alpaca News (Benzinga)','Trading platform'),
  ('PR Newswire','Press releases'),
  ('Business Wire','Press releases'),
  ('GlobeNewswire','Press releases'),
  ('CNBC','News'),
  ('MarketWatch','Journal and news'),
  ('Yahoo Finance','Trading platform'),
  ('Federal Reserve','Economic news');

insert into public.settings (key, value) values
  ('active_gemini_key', '"Key 1"');
