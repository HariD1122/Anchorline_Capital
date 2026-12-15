-- Scheduler: pg_cron fires every candidate UTC time (both winter and summer variants); the app's isDue() gate decides.
-- The shared secret and app URL live in Supabase Vault (set with scripts/set-scheduler.mjs), never in this file.
create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron;
create extension if not exists supabase_vault with schema vault;
create or replace function public.set_scheduler_config(p_url text, p_secret text) returns void
language plpgsql security definer set search_path = public, vault as $$
begin
  delete from vault.secrets where name in ('scheduler_url','scheduler_secret');
  perform vault.create_secret(p_url, 'scheduler_url');
  perform vault.create_secret(p_secret, 'scheduler_secret');
end $$;
revoke all on function public.set_scheduler_config(text, text) from public, anon, authenticated;
grant execute on function public.set_scheduler_config(text, text) to service_role;
create or replace function public.fire_job(p_job text) returns bigint
language plpgsql security definer set search_path = public, vault, extensions as $$
declare u text; s text; rid bigint;
begin
  select decrypted_secret into u from vault.decrypted_secrets where name = 'scheduler_url';
  select decrypted_secret into s from vault.decrypted_secrets where name = 'scheduler_secret';
  if u is null or s is null then raise exception 'scheduler config missing'; end if;
  select net.http_post(url := u || '/api/jobs/' || p_job, headers := jsonb_build_object('x-cron-secret', s, 'content-type', 'application/json'), body := '{}'::jsonb, timeout_milliseconds := 30000) into rid;
  return rid;
end $$;
revoke all on function public.fire_job(text) from public, anon, authenticated;
select cron.schedule('anchorline_inbox',    '*/5 * * * *',      $$select public.fire_job('inbox')$$);
select cron.schedule('anchorline_pipeline', '30 11,12 * * 1-5', $$select public.fire_job('pipeline')$$);
select cron.schedule('anchorline_report',   '30 12,13 * * 1-5', $$select public.fire_job('report')$$);
select cron.schedule('anchorline_orders',   '45 13,14 * * 1-5', $$select public.fire_job('orders')$$);
select cron.schedule('anchorline_monitor',  '*/15 13-21 * * 1-5', $$select public.fire_job('monitor')$$);
select cron.schedule('anchorline_exits',    '0 19,20 * * 1-5',  $$select public.fire_job('exits')$$);
select cron.schedule('anchorline_exits_early', '30 16,17 * * 1-5', $$select public.fire_job('exits')$$);
select cron.schedule('anchorline_closeout', '30 17,18,20,21 * * 1-5', $$select public.fire_job('closeout')$$);
-- Later changes: pipeline is re-fired every 10 minutes through its window so a long run resumes; monthly job added.
select cron.unschedule('anchorline_pipeline');
select cron.schedule('anchorline_pipeline', '*/10 11-13 * * 1-5', $$select public.fire_job('pipeline')$$);
select cron.schedule('anchorline_monthly', '30 22,23 4 * *', $$select public.fire_job('monthly')$$);
select cron.schedule('anchorline_monthly_b', '0,30 0-3 5 * *', $$select public.fire_job('monthly')$$);
