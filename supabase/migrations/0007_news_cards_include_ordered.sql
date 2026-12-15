-- A trade's news card stays visible while its order is waiting to fill (decision 'ordered'),
-- not only before (planned) and after (bought).
create or replace view public.v_news_cards with (security_invoker = true) as
select s.session_date, s.ticker, s.company, s.total, s.grade, s.decision, s.summary,
       n.source_name, n.title as link_title, n.url as link_url
from public.signals s
left join public.news_items n on n.id = s.news_item_id
where s.session_date = (select max(session_date) from public.signals)
  and s.decision = any (array['planned', 'ordered', 'bought'])
order by s.total desc;
grant select on public.v_news_cards to anon, authenticated;
