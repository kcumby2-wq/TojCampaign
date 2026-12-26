-- 062: The Studio picks the day's best pieces (utils/studio-pick.js,
-- docs/studio-picks.md), and an agent that failed once stops asking for Kyron.
--
--   slate_pieces.taste       the creative read: 0 to 100, how well the piece
--                            fits Kyron's taste. The agents write it; it only
--                            changes the order pieces come to him in. It never
--                            answers for him.
--   slate_pieces.taste_why   the read in one line, shown to him.
--   cos_agents.fails         failed runs in a row, counted here. One failure
--                            sorts itself out at the agent's next run; two in a
--                            row need a look.
--
-- Service role only, like 061 and 051. Safe to run twice.

alter table public.slate_pieces add column if not exists taste smallint;
alter table public.slate_pieces add column if not exists taste_why text;
alter table public.slate_pieces drop constraint if exists slate_pieces_taste_check;
alter table public.slate_pieces add constraint slate_pieces_taste_check check (taste is null or taste between 0 and 100);
alter table public.slate_pieces drop constraint if exists slate_pieces_taste_why_check;
alter table public.slate_pieces add constraint slate_pieces_taste_why_check check (taste_why is null or char_length(taste_why) <= 200);

alter table public.cos_agents add column if not exists fails int not null default 0;
alter table public.cos_agents drop constraint if exists cos_agents_fails_check;
alter table public.cos_agents add constraint cos_agents_fails_check check (fails >= 0);

-- The list is refreshed several times a day, so the same failed run is seen
-- more than once, sometimes with its time rounded. It counts once.
create or replace function public.cos_agents_count_fails() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.last_status = 'ok' then
    new.fails := 0;
  elsif new.last_status = 'failed' then
    if tg_op = 'INSERT' then
      new.fails := 1;
    elsif old.last_status is distinct from 'failed'
       or old.last_run_at is null or new.last_run_at is null
       or abs(extract(epoch from (new.last_run_at - old.last_run_at))) > 300 then
      new.fails := old.fails + 1;
    else
      new.fails := old.fails;
    end if;
  elsif tg_op = 'UPDATE' then
    new.fails := old.fails;
  end if;
  return new;
end $$;
revoke all on function public.cos_agents_count_fails() from public;

-- The runs already marked failed count as one.
update public.cos_agents set fails = 1 where last_status = 'failed' and fails = 0;

drop trigger if exists cos_agents_count_fails on public.cos_agents;
create trigger cos_agents_count_fails before insert or update of last_status, last_run_at on public.cos_agents
  for each row execute function public.cos_agents_count_fails();
