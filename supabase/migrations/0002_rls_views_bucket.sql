-- 1. RLS on every table
alter table public.sources enable row level security;
alter table public.news_items enable row level security;
alter table public.signals enable row level security;
alter table public.trades enable row level security;
alter table public.orders enable row level security;
alter table public.portfolio_daily enable row level security;
alter table public.emails_sent enable row level security;
alter table public.inbox_messages enable row level security;
alter table public.llm_usage enable row level security;
alter table public.settings enable row level security;
alter table public.job_runs enable row level security;
alter table public.audit_log enable row level security;
alter table public.monthly_reports enable row level security;
alter table public.alerts enable row level security;

-- 2. Browser roles get nothing by default, now or on future tables
revoke all on all tables in schema public from anon, authenticated;
revoke all on all sequences in schema public from anon, authenticated;
alter default privileges in schema public revoke all on tables from anon, authenticated;
alter default privileges in schema public revoke all on sequences from anon, authenticated;

-- 3. Column-level SELECT only on what the dashboard views need
grant select (session_date, portfolio_value, cash, day_pnl, total_pnl, completed_trades, running_cost) on public.portfolio_daily to anon;
grant select (id, ticker, company, buy_date, buy_price, quantity, sell_date, sell_price, pnl, score, grade, reason, source_name, status, last_price, day_held, month, signal_id) on public.trades to anon;
grant select (id, session_date, ticker, c1, c2, c3, c4, c5, c6, c7, c8, total, grade, decision, summary, source_name, event_type, news_item_id, company) on public.signals to anon;
grant select (id, source_name, url, title) on public.news_items to anon;
grant select (id, name, kind, feed_url, active, trust, wins, losses) on public.sources to anon;
grant select (id, kind, recipients, subject, body, status, sent_at) on public.emails_sent to anon;
grant select (id, kind, message, raised_at, cleared_at) on public.alerts to anon;
grant select (key, value) on public.settings to anon;

-- 4. Read-only policies for anon (no insert/update/delete policy exists, and no grant)
create policy anon_read on public.portfolio_daily for select to anon using (true);
create policy anon_read on public.trades for select to anon using (true);
create policy anon_read on public.signals for select to anon using (true);
create policy anon_read on public.news_items for select to anon using (true);
create policy anon_read on public.sources for select to anon using (true);
create policy anon_read on public.emails_sent for select to anon using (true);
create policy anon_read on public.alerts for select to anon using (true);
create policy anon_read_active_key on public.settings for select to anon using (key = 'active_gemini_key');

-- 5. Dashboard views (security_invoker so RLS above applies)
create view public.v_portfolio_history with (security_invoker = true) as
  select session_date, portfolio_value, cash, day_pnl, total_pnl, completed_trades, running_cost
  from public.portfolio_daily order by session_date;

create view public.v_portfolio_latest with (security_invoker = true) as
  select session_date, portfolio_value, cash, day_pnl, total_pnl, completed_trades, running_cost
  from public.portfolio_daily order by session_date desc limit 1;

create view public.v_family_share with (security_invoker = true) as
  select session_date, round(portfolio_value / 14, 2) as share_value
  from public.portfolio_daily order by session_date;

create view public.v_open_positions with (security_invoker = true) as
  select t.ticker, t.company, t.day_held,
         round(t.quantity * t.last_price, 2) as market_value,
         round(100 * t.quantity * t.last_price /
           nullif((select portfolio_value from public.portfolio_daily order by session_date desc limit 1), 0), 2) as pct_of_portfolio,
         round((t.last_price - t.buy_price) * t.quantity, 2) as unrealised_pnl
  from public.trades t where t.status = 'open' order by t.buy_date, t.ticker;

create view public.v_trade_log with (security_invoker = true) as
  select buy_date as trade_date, ticker, 'buy'::text as side, buy_price as price,
         null::numeric as pnl, score, grade, reason, status, id as trade_id
  from public.trades where buy_date is not null and status in ('open','closed')
  union all
  select sell_date, ticker, 'sell', sell_price, pnl, score, grade, reason, status, id
  from public.trades where sell_date is not null and status = 'closed'
  order by trade_date desc, ticker;

create view public.v_open_breakdown with (security_invoker = true) as
  select s.ticker, s.c1, s.c2, s.c3, s.c4, s.c5, s.c6, s.c7, s.c8, s.total, s.grade
  from public.signals s join public.trades t on t.signal_id = s.id
  where t.status = 'open';

create view public.v_sources with (security_invoker = true) as
  select id, name, kind, feed_url, active, trust, wins, losses from public.sources order by name;

create view public.v_email_log with (security_invoker = true) as
  select id, kind, recipients, subject, body, status, sent_at from public.emails_sent order by sent_at desc;

create view public.v_active_alerts with (security_invoker = true) as
  select id, kind, message, raised_at from public.alerts where cleared_at is null order by raised_at desc;

create view public.v_news_cards with (security_invoker = true) as
  select s.session_date, s.ticker, s.company, s.total, s.grade, s.decision, s.summary,
         n.source_name, n.title as link_title, n.url as link_url
  from public.signals s left join public.news_items n on n.id = s.news_item_id
  where s.session_date = (select max(session_date) from public.signals)
    and s.decision in ('planned','bought')
  order by s.total desc;

create view public.v_active_key with (security_invoker = true) as
  select value #>> '{}' as key_label from public.settings where key = 'active_gemini_key';

grant select on public.v_portfolio_history, public.v_portfolio_latest, public.v_family_share,
  public.v_open_positions, public.v_trade_log, public.v_open_breakdown, public.v_sources,
  public.v_email_log, public.v_active_alerts, public.v_news_cards, public.v_active_key to anon;

-- 6. Private storage bucket for monthly PDFs
insert into storage.buckets (id, name, public) values ('monthly-reports', 'monthly-reports', false)
on conflict (id) do nothing;
