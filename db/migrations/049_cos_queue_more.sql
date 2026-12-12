-- 049: Kyron's Action Queue in the TOJ app, second round (047_cos_queue;
-- routes/cos-queue.js, docs/cos-queue.md).
--
-- On each item (cos_queue), written by the Chief of Staff runs with the copy:
--   pick, pick_answer   Claude's recommendation for a decision, in one line,
--                       and the answer it amounts to (yes, no or change), so
--                       "Go with this" is one tap.
--   owner, eta          for an approved item: who does the next step and by
--                       when, so nothing Kyron said yes to sits unowned.
--   status_at           when the item reached its status (the Action Queue's
--                       decidedAt), kept by the database when a run leaves it
--                       out, so the app can flag an item approved 9 days ago.
--
-- cos_runs            each Chief of Staff run reports itself at its end: what
--                     it carried over and copied, and whether anything failed.
--                     The server adds a row for a run that didn't report
--                     (missed) and tells Kyron once (utils/cos-queue-worker.js).
-- cos_queue_events    each item's history, kept by a trigger: added, and each
--                     change of status, sort, due date, owner, date or pick,
--                     with the run that made it.
--
-- Also: the run between the brief and the evening run that only carries
-- answers ('answers'), and Sky's the Limit as an area of its own.
--
-- Fixed words and counts only, as in 047. Service role only. Safe to run twice.

-- ── On each item ─────────────────────────────────────────────────────────
alter table public.cos_queue add column if not exists pick text;
alter table public.cos_queue add column if not exists pick_answer text;
alter table public.cos_queue add column if not exists owner text;
alter table public.cos_queue add column if not exists eta date;
alter table public.cos_queue add column if not exists status_at timestamptz;

alter table public.cos_queue drop constraint if exists cos_queue_pick_chk;
alter table public.cos_queue add constraint cos_queue_pick_chk check (
  (pick is null or char_length(pick) between 1 and 300)
  and (pick_answer is null or pick_answer in ('yes', 'no', 'change'))
  and (pick_answer is null or pick is not null)
);
alter table public.cos_queue drop constraint if exists cos_queue_owner_chk;
alter table public.cos_queue add constraint cos_queue_owner_chk check (owner is null or char_length(owner) between 1 and 60);

alter table public.cos_queue drop constraint if exists cos_queue_area_check;
alter table public.cos_queue add constraint cos_queue_area_check check (area in (
  'TOJ Campaign', 'Subject Medias', 'Pylon / GFS', 'Digital Scouts', 'Creator Club', 'GoHighLevel', 'Sky''s the Limit', 'Company'));

alter table public.cos_queue drop constraint if exists cos_queue_synced_by_check;
alter table public.cos_queue add constraint cos_queue_synced_by_check check (
  synced_by is null or synced_by in ('night', 'morning', 'answers', 'evening', 'friday', 'chat'));
alter table public.cos_decisions drop constraint if exists cos_decisions_taken_by_check;
alter table public.cos_decisions add constraint cos_decisions_taken_by_check check (
  taken_by is null or taken_by in ('night', 'morning', 'answers', 'evening', 'friday', 'chat'));

-- status_at: a run may give it (the Action Queue's decidedAt); otherwise the
-- database sets it when the status changes and keeps it when it doesn't. A
-- new row keeps what it was given: blank means "since it was added" (the app
-- reads item_created_at then). Not filled on insert, because the agents'
-- upsert would carry that fill into its update as excluded.status_at.
create or replace function public.cos_queue_status_at() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.status is distinct from old.status then
    new.status_at := coalesce(nullif(new.status_at, old.status_at), now());
  else
    new.status_at := coalesce(new.status_at, old.status_at);
  end if;
  return new;
end $$;
drop trigger if exists cos_queue_status_at on public.cos_queue;
create trigger cos_queue_status_at before update on public.cos_queue
  for each row execute function public.cos_queue_status_at();

update public.cos_queue set status_at = coalesce(item_created_at, synced_at) where status_at is null;

-- ── Each run's report ────────────────────────────────────────────────────
create table if not exists public.cos_runs (
  id uuid primary key default gen_random_uuid(),
  run text not null check (run in ('night', 'morning', 'answers', 'evening', 'friday', 'chat')),
  started_at timestamptz not null,
  finished_at timestamptz not null default now(),
  -- False when any step failed twice or was skipped for an error.
  ok boolean not null default true,
  carried smallint not null default 0 check (carried between 0 and 999),
  copied smallint not null default 0 check (copied between 0 and 9999),
  skipped smallint not null default 0 check (skipped between 0 and 999),
  -- What went wrong, in fixed words and counts: "2 items skipped: ASK-31, ASK-40".
  note text check (note is null or char_length(note) <= 300),
  -- Added by the server: this run was due and didn't report.
  missed boolean not null default false,
  -- The app told Kyron about this failed or missed run.
  alerted_at timestamptz,
  constraint cos_runs_times_chk check (finished_at >= started_at - interval '1 minute')
);
-- A missed run is noted once.
create unique index if not exists cos_runs_missed_once_idx on public.cos_runs (run, started_at) where missed;
create index if not exists cos_runs_recent_idx on public.cos_runs (started_at desc);

-- ── Each item's history ──────────────────────────────────────────────────
create table if not exists public.cos_queue_events (
  id bigint generated always as identity primary key,
  ask text not null check (ask ~ '^ASK-[0-9]{1,5}$'),
  at timestamptz not null default now(),
  by_run text,
  what text not null check (what in ('added', 'status', 'sort', 'due', 'owner', 'eta', 'pick')),
  from_value text check (from_value is null or char_length(from_value) <= 300),
  to_value text check (to_value is null or char_length(to_value) <= 300)
);
create index if not exists cos_queue_events_ask_idx on public.cos_queue_events (ask, at);

create or replace function public.cos_queue_log() returns trigger
language plpgsql set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    insert into public.cos_queue_events (ask, at, by_run, what, to_value)
      values (new.ask, coalesce(new.item_created_at, now()), new.synced_by, 'added', new.status);
    return null;
  end if;
  if new.status is distinct from old.status then
    insert into public.cos_queue_events (ask, by_run, what, from_value, to_value) values (new.ask, new.synced_by, 'status', old.status, new.status);
  end if;
  if new.sort is distinct from old.sort then
    insert into public.cos_queue_events (ask, by_run, what, from_value, to_value) values (new.ask, new.synced_by, 'sort', old.sort, new.sort);
  end if;
  if new.due is distinct from old.due then
    insert into public.cos_queue_events (ask, by_run, what, from_value, to_value) values (new.ask, new.synced_by, 'due', old.due::text, new.due::text);
  end if;
  if new.owner is distinct from old.owner then
    insert into public.cos_queue_events (ask, by_run, what, from_value, to_value) values (new.ask, new.synced_by, 'owner', old.owner, new.owner);
  end if;
  if new.eta is distinct from old.eta then
    insert into public.cos_queue_events (ask, by_run, what, from_value, to_value) values (new.ask, new.synced_by, 'eta', old.eta::text, new.eta::text);
  end if;
  if new.pick is distinct from old.pick then
    insert into public.cos_queue_events (ask, by_run, what, from_value, to_value) values (new.ask, new.synced_by, 'pick', old.pick, new.pick);
  end if;
  return null;
end $$;
drop trigger if exists cos_queue_log on public.cos_queue;
create trigger cos_queue_log after insert or update on public.cos_queue
  for each row execute function public.cos_queue_log();

-- The items already in the copy start their history when they were added
-- (which run added them isn't known, so by_run stays blank).
insert into public.cos_queue_events (ask, at, by_run, what, to_value)
select q.ask, coalesce(q.item_created_at, q.synced_at), null, 'added', q.status
from public.cos_queue q
where not exists (select 1 from public.cos_queue_events e where e.ask = q.ask and e.what = 'added');

-- ── Service role only, like 047 ──────────────────────────────────────────
alter table public.cos_runs enable row level security;
alter table public.cos_queue_events enable row level security;
drop policy if exists cos_runs_service_all on public.cos_runs;
create policy cos_runs_service_all on public.cos_runs
  for all to service_role using (true) with check (true);
drop policy if exists cos_queue_events_service_all on public.cos_queue_events;
create policy cos_queue_events_service_all on public.cos_queue_events
  for all to service_role using (true) with check (true);
revoke all on public.cos_runs, public.cos_queue_events from anon, authenticated;
revoke all on function public.cos_queue_log(), public.cos_queue_status_at() from public, anon, authenticated;
