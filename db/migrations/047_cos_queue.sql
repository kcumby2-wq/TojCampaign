-- 047: Kyron's Action Queue in the TOJ app (routes/cos-queue.js,
-- public/app/queue.js, docs/cos-queue.md).
--
-- The Action Queue itself stays where the agents keep it (a Claude page,
-- https://claude.ai/artifact/MiSVBmxCy7U7CRPpk3a2Le). Two tables carry it
-- into the app:
--
--   cos_queue       a copy of each item. The Chief of Staff runs (night
--                   shift, morning brief, evening run) write it; the app
--                   only reads it.
--   cos_decisions   Kyron's taps in the app: yes, no, park, back, done or
--                   change. The app writes them; the next Chief of Staff run
--                   carries each one into the Action Queue and marks it taken.
--
-- A tap records a decision. Anything that sends, posts, spends, merges,
-- deploys, deletes or touches consent still needs Kyron's "yes ASK-n" in
-- chat (the Chief of Staff SOP's hard rule 7), as on the Claude page.
--
-- Items carry fixed words and counts only: no names, emails or phone numbers
-- of bookers, families, athletes or applicants (hard rule 8). Rows are never
-- deleted: a closed item keeps its row with its last status.
--
-- Service role only, like 031. Safe to run twice.

create table if not exists public.cos_queue (
  ask text primary key check (ask ~ '^ASK-[0-9]{1,5}$'),
  title text not null check (char_length(title) between 1 and 160),
  detail text check (detail is null or char_length(detail) <= 800),
  action text check (action is null or char_length(action) <= 800),
  area text not null default 'Company'
    check (area in ('TOJ Campaign', 'Subject Medias', 'Pylon / GFS', 'Digital Scouts', 'Creator Club', 'GoHighLevel', 'Company')),
  kind text check (kind is null or char_length(kind) <= 40),
  -- SOP v1.2's sorting: fire, decision (only Kyron can decide), batch (the
  -- Friday batch), keys (only Kyron can do it), fyi.
  sort text not null default 'decision' check (sort in ('fire', 'decision', 'batch', 'keys', 'fyi')),
  -- Order within its sort, 1 first (the night shift's ranking).
  rank smallint check (rank is null or rank between 1 and 999),
  status text not null default 'waiting' check (status in ('waiting', 'approved', 'declined', 'done', 'held', 'failed')),
  mode text check (mode is null or mode in ('ask', 'always')),
  -- True when the action falls under the hard rules (send, money, merge,
  -- delete, consent, secrets, settings): a tap is not enough.
  chat_yes boolean not null default false,
  undoable boolean,
  money text check (money is null or char_length(money) <= 40),
  minor boolean not null default false,
  due date,
  source_url text check (source_url is null or (char_length(source_url) <= 500 and source_url ~ '^https://[^/@[:space:]]+(/[^[:space:]]*)?$')),
  note text check (note is null or char_length(note) <= 800),
  -- Until when a held item is parked.
  held_until date,
  item_created_at timestamptz,
  synced_at timestamptz not null default now(),
  synced_by text check (synced_by is null or synced_by in ('night', 'morning', 'evening', 'friday', 'chat')),
  -- An agent's own message to Kyron already named this item (the night
  -- shift's overnight alert, the fire check, a brief): the app doesn't
  -- notify about it again.
  alerted_at timestamptz,
  -- The app's notification about a fire went (utils/cos-queue-worker.js).
  notified_at timestamptz
);

create index if not exists cos_queue_open_idx on public.cos_queue (sort, rank) where status in ('waiting', 'approved', 'held');
create index if not exists cos_queue_synced_idx on public.cos_queue (synced_at desc);

create table if not exists public.cos_decisions (
  id uuid primary key default gen_random_uuid(),
  ask text not null check (ask ~ '^ASK-[0-9]{1,5}$'),
  decision text not null check (decision in ('yes', 'no', 'park', 'back', 'done', 'change')),
  -- Kyron's words: what to change (required for change), or why.
  note text check (note is null or char_length(note) <= 600),
  -- park: until when (at most 90 days out, checked in the API).
  until date,
  decided_by text not null check (char_length(decided_by) between 3 and 254),
  decided_at timestamptz not null default now(),
  -- Taken back by Kyron before an agent carried it over.
  withdrawn_at timestamptz,
  -- Carried into the Action Queue by a Chief of Staff run, and what happened.
  taken_at timestamptz,
  taken_by text check (taken_by is null or taken_by in ('night', 'morning', 'evening', 'friday', 'chat')),
  taken_result text check (taken_result is null or char_length(taken_result) <= 400),
  constraint cos_decisions_change_note_chk check (decision <> 'change' or (note is not null and char_length(btrim(note)) > 0)),
  constraint cos_decisions_park_until_chk check (decision = 'park' or until is null),
  constraint cos_decisions_taken_or_withdrawn_chk check (taken_at is null or withdrawn_at is null)
);

-- One open tap per item: a new tap replaces the one not yet taken.
create unique index if not exists cos_decisions_one_open_idx on public.cos_decisions (ask) where taken_at is null and withdrawn_at is null;
create index if not exists cos_decisions_open_idx on public.cos_decisions (decided_at) where taken_at is null and withdrawn_at is null;

alter table public.cos_queue enable row level security;
alter table public.cos_decisions enable row level security;
drop policy if exists cos_queue_service_all on public.cos_queue;
create policy cos_queue_service_all on public.cos_queue
  for all to service_role using (true) with check (true);
drop policy if exists cos_decisions_service_all on public.cos_decisions;
create policy cos_decisions_service_all on public.cos_decisions
  for all to service_role using (true) with check (true);
