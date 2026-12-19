-- 055: Rooms that reach people and show the campaign's own numbers
-- (routes/workspaces.js, utils/workspace-mail.js, docs/workspaces.md).
--
--   workspaces.emails_on        a room's email switch. Off until Kyron turns it
--                               on, like the agents switch. Nothing is emailed
--                               from a room that's off.
--   workspace_members.emails    each person's own choice: 'weekly' (the Monday
--                               note and "Kyron answered" notes) or 'off'.
--   workspace_members.last_digest_at   when the Monday note last went, so it
--                               goes once a week at most.
--   workspace_requests.answer_mailed_at  when the room heard Kyron answered,
--                               so a busy thread sends one note an hour at most.
--   workspace_signin_links      one-time sign-in links a room member asks for
--                               by email: the hash only, 15 minutes, used once.
--                               Never for Kyron or staff accounts.
--   workspace_numbers           the campaign's own numbers, typed in by the
--                               room (registrations, sales): every update is a
--                               row, so the history stays. No names, only
--                               numbers and a short label.
--
-- Emails carry counts and a link, never a task's or a request's words.
-- Service role only. Safe to run twice.

alter table public.workspaces add column if not exists emails_on boolean not null default false;

alter table public.workspace_members add column if not exists emails text not null default 'weekly';
alter table public.workspace_members drop constraint if exists workspace_members_emails_chk;
alter table public.workspace_members add constraint workspace_members_emails_chk check (emails in ('weekly', 'off'));
alter table public.workspace_members add column if not exists last_digest_at timestamptz;

alter table public.workspace_requests add column if not exists answer_mailed_at timestamptz;

create table if not exists public.workspace_signin_links (
  id uuid primary key default gen_random_uuid(),
  email text not null check (email = lower(email) and char_length(email) between 3 and 200),
  token_hash text not null unique check (char_length(token_hash) = 64),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz,
  check (expires_at > created_at and expires_at <= created_at + interval '1 hour')
);
create index if not exists workspace_signin_links_email_idx on public.workspace_signin_links (email, created_at desc);

create table if not exists public.workspace_numbers (
  id uuid primary key default gen_random_uuid(),
  workspace text not null references public.workspaces (slug) on update cascade,
  label text not null check (char_length(label) between 1 and 40),
  value numeric check (value is null or (value >= 0 and value < 1e12)),
  goal numeric check (goal is null or (goal > 0 and goal < 1e12)),
  retired boolean not null default false,
  entered_by text,
  created_at timestamptz not null default now(),
  check (retired or value is not null)
);
create index if not exists workspace_numbers_ws_idx on public.workspace_numbers (workspace, label, created_at desc);

-- ── Service role only ────────────────────────────────────────────────────
do $$
declare t text;
begin
  foreach t in array array['workspace_signin_links', 'workspace_numbers'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I', t || '_service_all', t);
    execute format('create policy %I on public.%I for all to service_role using (true) with check (true)', t || '_service_all', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
  end loop;
end $$;
