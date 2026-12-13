-- 053: Campaign workspaces become rooms both sides work in (phase 1 of the
-- campaign workspace platform; routes/workspaces.js, docs/workspaces.md).
--
-- 052 gave each campaign a workspace Kyron shares items into. This adds what
-- both sides do there:
--
--   workspace_tasks      the plan board: every task with its side (the
--                        partner's or TOJ's), who, a due date and done or not.
--                        Approving a kit adds its checklist and calendar.
--   workspace_requests   requests from the partner to Kyron. They show on his
--                        Action Queue page; they are not Action Queue items
--                        (those numbers come from the Claude page) and no
--                        agent answers them.
--   workspace_updates    one history per room: notes, comments on a task or a
--                        request, and what happened (a task done, a kit
--                        approved, the agents switched on or off).
--   workspaces.agents_*  an on/off switch for the agents in each room, with
--                        the reason. Off until Kyron turns it on, so no agent
--                        runs on a partner's information before he says so
--                        (Pylon's contract needs its written OK for AI first).
--
-- Nothing is deleted: tasks are dropped, requests closed. No row holds a
-- minor's name or anyone's contact details; the server removes emails and
-- phone numbers from every text before it is saved. Service role only.
-- Safe to run twice.

alter table public.workspaces add column if not exists agents_on boolean not null default false;
alter table public.workspaces add column if not exists agents_note text;
alter table public.workspaces add column if not exists agents_changed_by text;
alter table public.workspaces add column if not exists agents_changed_at timestamptz;
alter table public.workspaces drop constraint if exists workspaces_agents_note_chk;
alter table public.workspaces add constraint workspaces_agents_note_chk check (agents_note is null or char_length(agents_note) <= 300);

create table if not exists public.workspace_tasks (
  id uuid primary key default gen_random_uuid(),
  workspace text not null references public.workspaces (slug) on update cascade,
  title text not null check (char_length(title) between 1 and 160),
  detail text check (detail is null or char_length(detail) <= 600),
  -- Whose side does it: the partner's people, or Kyron and his team.
  side text not null default 'partner' check (side in ('partner', 'toj')),
  -- Who on that side, as a role or a first name ("Coach", "Crew lead").
  owner_name text check (owner_name is null or char_length(owner_name) <= 80),
  due date,
  status text not null default 'open' check (status in ('open', 'done', 'dropped')),
  -- manual: someone added it. kit: from an approved kit (kit_id, kit_ref).
  source text not null default 'manual' check (source in ('manual', 'kit')),
  kit_id uuid references public.workspace_kits (id),
  kit_ref text check (kit_ref is null or char_length(kit_ref) <= 40),
  note text check (note is null or char_length(note) <= 300),
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  done_by text,
  done_at timestamptz,
  check ((source = 'kit') = (kit_id is not null and kit_ref is not null))
);
create index if not exists workspace_tasks_ws_idx on public.workspace_tasks (workspace, status, due);
-- One task per line of a kit, however often the kit is approved.
create unique index if not exists workspace_tasks_kit_ref_uq on public.workspace_tasks (kit_id, kit_ref) where kit_id is not null;

create table if not exists public.workspace_requests (
  id uuid primary key default gen_random_uuid(),
  workspace text not null references public.workspaces (slug) on update cascade,
  title text not null check (char_length(title) between 1 and 160),
  detail text check (detail is null or char_length(detail) <= 1500),
  -- open: waiting on Kyron. answered: Kyron replied. closed: settled.
  status text not null default 'open' check (status in ('open', 'answered', 'closed')),
  raised_by text,
  raised_at timestamptz not null default now(),
  answered_by text,
  answered_at timestamptz,
  closed_by text,
  closed_at timestamptz,
  updated_at timestamptz not null default now()
);
create index if not exists workspace_requests_ws_idx on public.workspace_requests (workspace, raised_at desc);
create index if not exists workspace_requests_open_idx on public.workspace_requests (raised_at) where status = 'open';

create table if not exists public.workspace_updates (
  id uuid primary key default gen_random_uuid(),
  workspace text not null references public.workspaces (slug) on update cascade,
  -- note: posted to the room. comment: on a task or a request. event: what
  -- the app recorded (a task done, a request raised, a kit approved).
  kind text not null check (kind in ('note', 'comment', 'event')),
  task_id uuid references public.workspace_tasks (id),
  request_id uuid references public.workspace_requests (id),
  body text not null check (char_length(body) between 1 and 2000),
  author text,
  created_at timestamptz not null default now(),
  check (task_id is null or request_id is null),
  check (kind <> 'comment' or task_id is not null or request_id is not null)
);
create index if not exists workspace_updates_ws_idx on public.workspace_updates (workspace, created_at desc);
create index if not exists workspace_updates_task_idx on public.workspace_updates (task_id) where task_id is not null;
create index if not exists workspace_updates_request_idx on public.workspace_updates (request_id) where request_id is not null;

-- ── Service role only ────────────────────────────────────────────────────
do $$
declare t text;
begin
  foreach t in array array['workspace_tasks', 'workspace_requests', 'workspace_updates'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I', t || '_service_all', t);
    execute format('create policy %I on public.%I for all to service_role using (true) with check (true)', t || '_service_all', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
  end loop;
end $$;
