-- 059: The Studio in a client room (routes/workspace-studio.js,
-- utils/workspace-studio.js, docs/workspaces.md). Four tabs where a client
-- and Kyron make video work together:
--
--   workspaces.studio_on       the switch. Off for every room until Kyron
--                              turns it on; until then only he sees the tabs.
--   workspace_reviews          Review: a finished video, its caption and where
--                              it stands. The client's yes comes first, then
--                              Kyron's; only then can it be marked posted. The
--                              file sits in a private bucket and is watched
--                              through links that run out.
--   workspace_shoots           Footage drop: a shoot the room sent (a Dropbox
--                              or Drive link, never the footage itself), its
--                              clip counts and its consent. No shoot is marked
--                              cutting or delivered before consent is checked.
--   workspace_board_items      Creative board: briefs, shots, references, ideas.
--   workspace_studio_notes     one history for the three: notes (on a video,
--                              with the second it's about), answers and events.
--   workspace_lessons          Learn: each person's own work on a lesson.
--
-- This is the client's room, not the film Studio (039): clearance cards,
-- speaker reviews and takedowns stay there. A video goes in a room only when
-- whoever adds it says everyone on screen has consent on file, and Kyron can
-- take one down at any time, which deletes the file and keeps the row.
--
-- No row holds an athlete's name or anyone's contact details; the server
-- removes emails and phone numbers from every text. Service role only.
-- Safe to run twice.

alter table public.workspaces add column if not exists studio_on boolean not null default false;

-- ── Review ───────────────────────────────────────────────────────────────
create table if not exists public.workspace_reviews (
  id uuid primary key default gen_random_uuid(),
  workspace text not null references public.workspaces (slug) on update cascade,
  title text not null check (char_length(title) between 1 and 120),
  caption text check (caption is null or char_length(caption) <= 600),
  -- The shoot or set it belongs to, in words ("Session 1").
  set_name text check (set_name is null or char_length(set_name) <= 80),
  -- Where the finished master is kept, in words (a Dropbox folder).
  saved_to text check (saved_to is null or char_length(saved_to) <= 200),
  version int not null default 1 check (version between 1 and 99),
  replaces uuid references public.workspace_reviews (id),
  object_key text unique check (object_key is null or char_length(object_key) <= 200),
  bytes bigint check (bytes is null or bytes > 0),
  -- Whoever added it said everyone on screen has consent on file.
  consent_ok boolean not null check (consent_ok),
  -- review: waiting on the room. approved: the room said yes, waiting on
  -- Kyron. cleared: Kyron said yes too. changes: a new version is owed.
  status text not null default 'review'
    check (status in ('review', 'approved', 'changes', 'no', 'cleared', 'posted', 'replaced', 'removed')),
  room_yes_by text,
  room_yes_at timestamptz,
  cleared_by text,
  cleared_at timestamptz,
  posted_at timestamptz,
  posted_url text check (posted_url is null or char_length(posted_url) <= 500),
  removed_at timestamptz,
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, workspace),
  -- Both yeses, in order, before anything goes out.
  constraint workspace_reviews_two_yeses check (status not in ('approved', 'cleared', 'posted') or room_yes_at is not null),
  constraint workspace_reviews_kyron_yes check (status not in ('cleared', 'posted') or cleared_at is not null),
  -- Taken down means the file is gone; anything else has its file.
  constraint workspace_reviews_file check ((status = 'removed') = (object_key is null))
);
create index if not exists workspace_reviews_ws_idx on public.workspace_reviews (workspace, created_at desc);
-- One newer version per video.
create unique index if not exists workspace_reviews_replaces_uq on public.workspace_reviews (replaces) where replaces is not null;

-- ── Footage drop ─────────────────────────────────────────────────────────
create table if not exists public.workspace_shoots (
  id uuid primary key default gen_random_uuid(),
  workspace text not null references public.workspaces (slug) on update cascade,
  name text not null check (char_length(name) between 1 and 120),
  shot_on date,
  source_url text not null check (source_url ~ '^https://' and char_length(source_url) <= 500),
  notes text check (notes is null or char_length(notes) <= 600),
  -- What the sender says about the people on camera.
  releases text not null check (releases in ('everyone', 'not_everyone', 'not_sure')),
  minors text not null check (minors in ('yes', 'no', 'not_sure')),
  -- What Kyron's team found.
  status text not null default 'sent' check (status in ('sent', 'received', 'labeled', 'cutting', 'delivered', 'dropped')),
  consent text not null default 'not_checked' check (consent in ('not_checked', 'some_held', 'cleared')),
  clips int check (clips is null or clips between 0 and 100000),
  labeled int check (labeled is null or labeled between 0 and 100000),
  held int check (held is null or held between 0 and 100000),
  save_to text check (save_to is null or char_length(save_to) <= 200),
  team_note text check (team_note is null or char_length(team_note) <= 600),
  sent_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, workspace),
  -- Consent comes before cutting.
  constraint workspace_shoots_consent_first check (status not in ('cutting', 'delivered') or consent <> 'not_checked'),
  constraint workspace_shoots_counts check (coalesce(labeled, 0) <= coalesce(clips, labeled, 0) and coalesce(held, 0) <= coalesce(clips, held, 0))
);
create index if not exists workspace_shoots_ws_idx on public.workspace_shoots (workspace, created_at desc);

-- ── Creative board ───────────────────────────────────────────────────────
create table if not exists public.workspace_board_items (
  id uuid primary key default gen_random_uuid(),
  workspace text not null references public.workspaces (slug) on update cascade,
  -- The shoot or idea it's for ("January retreat").
  board text not null check (char_length(board) between 1 and 80),
  kind text not null check (kind in ('brief', 'shot', 'reference', 'idea')),
  title text not null check (char_length(title) between 1 and 160),
  body text check (body is null or char_length(body) <= 1500),
  link_url text check (link_url is null or (link_url ~ '^https://' and char_length(link_url) <= 500)),
  status text not null default 'open' check (status in ('open', 'done', 'dropped')),
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, workspace)
);
create index if not exists workspace_board_items_ws_idx on public.workspace_board_items (workspace, board, created_at);

-- ── Notes, answers and events on the three ───────────────────────────────
-- Each row is about one thing, in the same room as that thing (the pairs of
-- keys below), so a note can't reach another room's video.
create table if not exists public.workspace_studio_notes (
  id uuid primary key default gen_random_uuid(),
  workspace text not null,
  review_id uuid,
  shoot_id uuid,
  board_id uuid,
  kind text not null check (kind in ('note', 'answer', 'event')),
  answer text check (answer is null or answer in ('approve', 'changes', 'no', 'clear')),
  body text check (body is null or char_length(body) between 1 and 2000),
  at_second int check (at_second is null or at_second between 0 and 36000),
  author text,
  created_at timestamptz not null default now(),
  constraint workspace_studio_notes_one_thing check (num_nonnulls(review_id, shoot_id, board_id) = 1),
  constraint workspace_studio_notes_video_only check (review_id is not null or (at_second is null and answer is null)),
  constraint workspace_studio_notes_answer check ((kind = 'answer') = (answer is not null)),
  constraint workspace_studio_notes_words check (body is not null or kind = 'answer'),
  constraint workspace_studio_notes_review_fk foreign key (review_id, workspace) references public.workspace_reviews (id, workspace) on update cascade,
  constraint workspace_studio_notes_shoot_fk foreign key (shoot_id, workspace) references public.workspace_shoots (id, workspace) on update cascade,
  constraint workspace_studio_notes_board_fk foreign key (board_id, workspace) references public.workspace_board_items (id, workspace) on update cascade
);
create index if not exists workspace_studio_notes_ws_idx on public.workspace_studio_notes (workspace, created_at);
create index if not exists workspace_studio_notes_review_idx on public.workspace_studio_notes (review_id, created_at) where review_id is not null;
create index if not exists workspace_studio_notes_shoot_idx on public.workspace_studio_notes (shoot_id, created_at) where shoot_id is not null;
create index if not exists workspace_studio_notes_board_idx on public.workspace_studio_notes (board_id, created_at) where board_id is not null;

-- ── Learn ────────────────────────────────────────────────────────────────
-- The lessons are in the code (utils/workspace-studio.js). This keeps each
-- person's own answer to "your turn".
create table if not exists public.workspace_lessons (
  workspace text not null references public.workspaces (slug) on update cascade,
  lesson text not null check (lesson ~ '^[a-z][a-z0-9-]{1,39}$'),
  email text not null check (email = lower(email) and char_length(email) between 3 and 200),
  body text not null check (char_length(body) between 1 and 2000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (workspace, lesson, email)
);

-- ── Service role only ────────────────────────────────────────────────────
do $$
declare t text;
begin
  foreach t in array array['workspace_reviews', 'workspace_shoots', 'workspace_board_items', 'workspace_studio_notes', 'workspace_lessons'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I', t || '_service_all', t);
    execute format('create policy %I on public.%I for all to service_role using (true) with check (true)', t || '_service_all', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
  end loop;
end $$;

-- ── The private bucket for review videos ─────────────────────────────────
do $$
begin
  if to_regclass('storage.buckets') is not null then
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values ('room-videos', 'room-videos', false, 209715200, array['video/mp4'])
    on conflict (id) do nothing;
  end if;
end $$;
