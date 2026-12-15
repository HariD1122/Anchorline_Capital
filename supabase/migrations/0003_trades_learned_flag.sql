alter table public.trades add column if not exists learned boolean not null default false;
alter table public.trades add column if not exists planned_qty numeric(18,6);
alter table public.job_runs add column if not exists key text;
create unique index if not exists job_runs_job_session_done on public.job_runs (job, session_date) where status = 'done';
