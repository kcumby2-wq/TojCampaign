-- 061: The Slate in the Creative Studio (routes/studio-slate.js,
-- utils/studio-slate.js, docs/studio-slate.md). The day's social pieces for
-- every lane, on one page only Kyron opens:
--
--   slate_pieces     a finished piece (slides, a picture or a video), its
--                    caption, its checks and where it stands. Kyron's answer
--                    is yes, change it or no; nothing is scheduled or posted
--                    without his yes on that piece.
--   slate_settings   how many a day for each lane, and which account posts
--                    for which lane.
--   slate_clips      the footage index's consent marks. Only Kyron marks one.
--   slate_slips      a pass for the slate's agents: good for an hour, kept
--                    only as a hash. With one they can add pieces and read
--                    Kyron's answers. They can't answer for him, or mark
--                    consent.
--
-- No row holds an athlete's name; the server removes emails and phone numbers
-- from every text. Service role only. Safe to run twice.

create table if not exists public.slate_pieces (
  id text primary key check (id ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,59}$'),
  day date not null,
  n int check (n is null or n between 0 and 999),
  lane text not null check (lane in ('Sky''s the Limit', 'Pylon', 'Subject Medias', 'TOJ', 'Agency')),
  format text check (format is null or char_length(format) <= 40),
  aspect text check (aspect is null or aspect in ('4:5', '9:16', '16:9', '1:1')),
  title text not null check (char_length(title) between 1 and 160),
  hook text check (hook is null or char_length(hook) <= 200),
  thumb_text text check (thumb_text is null or char_length(thumb_text) <= 120),
  caption text check (caption is null or char_length(caption) <= 2200),
  hashtags text[] not null default '{}',
  platforms text[] not null default '{}',
  account text check (account is null or char_length(account) <= 80),
  -- What the agents' check found: pass, fix (say what), blocked (can't be made).
  check_state text not null default 'pass' check (check_state in ('pass', 'fix', 'blocked')),
  check_notes text check (check_notes is null or char_length(check_notes) <= 1000),
  consent text check (consent is null or char_length(consent) <= 40),
  block text check (block is null or char_length(block) <= 300),
  master text check (master is null or char_length(master) <= 300),
  -- The files, in order: [{ "k": "slate/<id>/01.jpg", "t": "image", "b": 81234 }]
  media jsonb not null default '[]' check (jsonb_typeof(media) = 'array' and jsonb_array_length(media) <= 20),
  status text not null default 'review'
    check (status in ('review', 'approved', 'changes', 'rejected', 'scheduled', 'pull_requested', 'pulled', 'failed', 'posted', 'blocked', 'superseded')),
  -- Kyron's words: what to change, or why. The agents learn from them.
  note text check (note is null or char_length(note) <= 1000),
  answered_by text,
  answered_at timestamptz,
  yes_at timestamptz,
  -- When the agents last read his answer.
  read_at timestamptz,
  publish_at timestamptz,
  accounts text[] not null default '{}',
  schedule_note text check (schedule_note is null or char_length(schedule_note) <= 300),
  posted_at timestamptz,
  posts jsonb not null default '[]' check (jsonb_typeof(posts) = 'array' and jsonb_array_length(posts) <= 20),
  replaces text references public.slate_pieces (id),
  made_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- Kyron's yes comes before anything goes out.
  constraint slate_pieces_kyron_yes check (status not in ('approved', 'scheduled', 'pull_requested', 'pulled', 'failed', 'posted') or yes_at is not null),
  constraint slate_pieces_answered check (status not in ('changes', 'rejected') or answered_at is not null)
);
create index if not exists slate_pieces_status_idx on public.slate_pieces (status, day desc);
create index if not exists slate_pieces_unread_idx on public.slate_pieces (answered_at) where answered_at is not null;

create table if not exists public.slate_settings (
  key text primary key check (key in ('quota', 'posting', 'accounts', 'sync')),
  value jsonb not null check (jsonb_typeof(value) = 'object' and char_length(value::text) <= 8000),
  set_by text,
  updated_at timestamptz not null default now()
);

create table if not exists public.slate_clips (
  id text primary key check (char_length(id) between 1 and 160),
  lane text check (lane is null or char_length(lane) <= 40),
  name text not null check (char_length(name) between 1 and 200),
  folder text check (folder is null or char_length(folder) <= 200),
  shot_on date,
  seconds numeric check (seconds is null or seconds >= 0),
  consent text not null default 'unknown' check (consent in ('cleared', 'no_athletes', 'not_cleared', 'unknown')),
  marked_by text,
  marked_at timestamptz,
  read_at timestamptz,
  updated_at timestamptz not null default now(),
  -- A mark says who made it.
  constraint slate_clips_marked check (consent = 'unknown' or marked_by is not null)
);
create index if not exists slate_clips_consent_idx on public.slate_clips (consent, folder);

create table if not exists public.slate_slips (
  token_hash text primary key check (token_hash ~ '^[0-9a-f]{64}$'),
  made_for text not null check (char_length(made_for) between 1 and 80),
  expires_at timestamptz not null default now() + interval '1 hour',
  created_at timestamptz not null default now(),
  -- Never good for more than two hours.
  constraint slate_slips_short check (expires_at <= created_at + interval '2 hours')
);

do $$
declare t text;
begin
  foreach t in array array['slate_pieces', 'slate_settings', 'slate_clips', 'slate_slips'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I', t || '_service_all', t);
    execute format('create policy %I on public.%I for all to service_role using (true) with check (true)', t || '_service_all', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
  end loop;
end $$;

-- ── The private bucket for the pieces' files ─────────────────────────────
do $$
begin
  if to_regclass('storage.buckets') is not null then
    insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
    values ('slate-media', 'slate-media', false, 52428800, array['image/jpeg', 'image/png', 'video/mp4'])
    on conflict (id) do nothing;
  end if;
end $$;
