alter table public.trades add column if not exists learned boolean not null default false;
alter table public.trades add column if not exists planned_qty numeric(18,6);
alter table public.job_runs add column if not exists key text;
-- (an early draft added a unique "one done run per job per session" index; dropped because
-- the monitor and inbox jobs legitimately finish many times per session)
drop index if exists public.job_runs_job_session_done;
