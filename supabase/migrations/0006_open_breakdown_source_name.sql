-- Dashboard score breakdown shows "Source trust (<source> <trust>)", so the view carries the source name.
create or replace view public.v_open_breakdown with (security_invoker = true) as
 select s.ticker, s.c1, s.c2, s.c3, s.c4, s.c5, s.c6, s.c7, s.c8, s.total, s.grade, s.source_name
   from signals s join trades t on t.signal_id = s.id
  where t.status = 'open';
grant select on public.v_open_breakdown to anon;
