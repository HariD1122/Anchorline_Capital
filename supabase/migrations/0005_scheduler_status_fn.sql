-- Applied to the live database on 15 Dec 2026 (version 20261215122629). Read-only scheduler check used by `npm run health`.
create or replace function public.scheduler_status() returns jsonb
language sql security definer set search_path = public, cron, net as $$
  select jsonb_build_object(
    'active_jobs', (select count(*) from cron.job where jobname like 'anchorline\_%' and active),
    'config_ok', (select count(*) = 2 from vault.decrypted_secrets where name in ('scheduler_url','scheduler_secret')),
    'last_run', (select max(start_time) from cron.job_run_details d join cron.job j using (jobid) where j.jobname like 'anchorline\_%'),
    'recent_failures', (select count(*) from cron.job_run_details d join cron.job j using (jobid) where j.jobname like 'anchorline\_%' and d.status = 'failed' and d.start_time > now() - interval '1 day'));
$$;
revoke all on function public.scheduler_status() from public, anon, authenticated;
grant execute on function public.scheduler_status() to service_role;
