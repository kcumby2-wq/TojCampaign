-- 052: Campaign workspaces in the TOJ admin (routes/workspaces.js,
-- docs/workspaces.md).
--
-- Each campaign Kyron runs or supports (a client's, a partner's, a team
-- lead's, TOJ's own) gets a workspace. The people on it sign in with their
-- own account and see only that workspace: the Action Queue items Kyron
-- shares with it, its intake, the campaign kit the kit agent builds from the
-- intake, its events or retreats, and what the agents did. Kyron (staff, on
-- ADMIN_EMAILS) sees every workspace.
--
--   workspaces           one row per campaign: name, kind, which data it shows
--   workspace_members    who is on it, and their role (lead, member, viewer)
--   workspace_invites    one-time links Kyron sends himself (hashed tokens)
--   cos_shares           which Action Queue items a workspace sees; nothing
--                        is shared until Kyron shares it
--   workspace_intakes    the intake answers, each save kept
--   workspace_kits       each kit the agent builds: a draft until Kyron approves
--   workspace_runs       each agent run, for the Agents tab and the daily limit
--
-- cos_queue.share_with is an agent's suggestion ("this item is Pylon's");
-- it shares nothing by itself.
--
-- No row holds a minor's name or anyone's contact details beyond the
-- member's own sign-in email. Service role only. Safe to run twice.

create table if not exists public.workspaces (
  slug text primary key check (slug ~ '^[a-z0-9][a-z0-9-]{1,39}$'),
  name text not null check (char_length(name) between 1 and 80),
  kind text not null default 'client' check (kind in ('client', 'partner', 'team', 'owner')),
  -- Which of the app's data this workspace shows (utils/workspaces.js FEEDS).
  feeds text[] not null default '{}' check (feeds <@ array['pylon_events', 'stl_retreats', 'sm_bookings']::text[]),
  status text not null default 'active' check (status in ('active', 'paused')),
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.workspace_members (
  id uuid primary key default gen_random_uuid(),
  workspace text not null references public.workspaces (slug) on update cascade,
  email text not null check (email = lower(email) and email ~ '^[^\s@]+@[^\s@]+\.[^\s@]+$'),
  name text check (name is null or char_length(name) <= 80),
  -- lead: answers, edits the intake, runs the agents, sees everything here.
  -- member: the same. viewer: reads only.
  role text not null default 'member' check (role in ('lead', 'member', 'viewer')),
  status text not null default 'active' check (status in ('active', 'removed')),
  invited_by text,
  joined_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace, email)
);
create index if not exists workspace_members_email_idx on public.workspace_members (email) where status = 'active';

create table if not exists public.workspace_invites (
  id uuid primary key default gen_random_uuid(),
  workspace text not null references public.workspaces (slug) on update cascade,
  email text not null check (email = lower(email) and email ~ '^[^\s@]+@[^\s@]+\.[^\s@]+$'),
  name text check (name is null or char_length(name) <= 80),
  role text not null default 'member' check (role in ('lead', 'member', 'viewer')),
  token_hash text not null unique check (char_length(token_hash) = 64),
  invited_by text,
  expires_at timestamptz not null,
  used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.cos_shares (
  ask text not null check (ask ~ '^ASK-[0-9]{1,5}$'),
  workspace text not null references public.workspaces (slug) on update cascade,
  shared_by text,
  shared_at timestamptz not null default now(),
  primary key (ask, workspace)
);
create index if not exists cos_shares_workspace_idx on public.cos_shares (workspace);

alter table public.cos_queue add column if not exists share_with text;
alter table public.cos_queue drop constraint if exists cos_queue_share_with_chk;
alter table public.cos_queue add constraint cos_queue_share_with_chk check (share_with is null or share_with ~ '^[a-z0-9][a-z0-9-]{1,39}$');

create table if not exists public.workspace_intakes (
  id uuid primary key default gen_random_uuid(),
  workspace text not null references public.workspaces (slug) on update cascade,
  answers jsonb not null default '{}' check (jsonb_typeof(answers) = 'object' and pg_column_size(answers) <= 40000),
  -- A draft is still being filled in; submitted is what the kit agent reads.
  status text not null default 'draft' check (status in ('draft', 'submitted')),
  saved_by text,
  saved_at timestamptz not null default now(),
  submitted_at timestamptz
);
create index if not exists workspace_intakes_ws_idx on public.workspace_intakes (workspace, saved_at desc);

create table if not exists public.workspace_kits (
  id uuid primary key default gen_random_uuid(),
  workspace text not null references public.workspaces (slug) on update cascade,
  version integer not null check (version >= 1),
  intake_id uuid references public.workspace_intakes (id),
  kit jsonb not null check (jsonb_typeof(kit) = 'object' and pg_column_size(kit) <= 200000),
  -- What the server's check found: banned words, promises, a minor named.
  issues jsonb not null default '[]' check (jsonb_typeof(issues) = 'array'),
  status text not null default 'draft' check (status in ('draft', 'approved', 'replaced')),
  model text,
  requested_by text,
  approved_by text,
  approved_at timestamptz,
  created_at timestamptz not null default now(),
  unique (workspace, version)
);

create table if not exists public.workspace_runs (
  id uuid primary key default gen_random_uuid(),
  workspace text not null references public.workspaces (slug) on update cascade,
  kind text not null check (kind in ('kit', 'section')),
  section text check (section is null or char_length(section) <= 40),
  status text not null default 'running' check (status in ('running', 'done', 'failed')),
  requested_by text,
  note text check (note is null or char_length(note) <= 300),
  kit_id uuid references public.workspace_kits (id),
  started_at timestamptz not null default now(),
  finished_at timestamptz
);
create index if not exists workspace_runs_ws_idx on public.workspace_runs (workspace, started_at desc);

-- ── Service role only ────────────────────────────────────────────────────
do $$
declare t text;
begin
  foreach t in array array['workspaces', 'workspace_members', 'workspace_invites', 'cos_shares', 'workspace_intakes', 'workspace_kits', 'workspace_runs'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('drop policy if exists %I on public.%I', t || '_service_all', t);
    execute format('create policy %I on public.%I for all to service_role using (true) with check (true)', t || '_service_all', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
  end loop;
end $$;

-- ── What a workspace shows from the app's own data: counts and plain facts ─
-- Each function returns only what a partner may see: no names, no contact
-- details, no money owed to anyone. A workspace reads only the ones on its
-- feeds list (utils/workspaces.js). Run by the server (service role) only.

-- Pylon stops Ground Floor Sports films: the last 30 days and the next 120,
-- with how many deliverables are in.
create or replace function public.workspace_feed_pylon() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'code', e.code, 'name', e.name, 'series', e.series, 'city', e.city, 'state', e.state,
      'starts_on', e.starts_on, 'ends_on', e.ends_on, 'status', e.status, 'crew_target', e.crew_target,
      'required', coalesce((select sum(d.required) from public.gfs_deliverables d where d.event_id = e.id), 0),
      'delivered', coalesce((select sum(d.delivered) from public.gfs_deliverables d where d.event_id = e.id), 0),
      'approved', coalesce((select sum(d.approved_count) from public.gfs_deliverables d where d.event_id = e.id), 0)
    ) order by e.starts_on)
    from public.gfs_events e
    where e.starts_on between current_date - 30 and current_date + 120
  ), '[]'::jsonb);
end $$;

-- Sky's the Limit retreats: dates and counts only. Athletes are minors: no
-- name, school or contact ever leaves this function.
create or replace function public.workspace_feed_stl() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  return jsonb_build_object(
    'retreats', coalesce((
      select jsonb_agg(jsonb_build_object(
        'name', c.name, 'city', c.city, 'state', c.state, 'date', c.camp_date, 'status', c.status, 'kind', c.kind, 'cap', c.athlete_cap,
        'registered', (select count(*) from stl.registrations r where r.camp_id = c.id and r.status is distinct from 'cancelled'),
        'paid', (select count(*) from stl.registrations r where r.camp_id = c.id and r.paid_at is not null),
        'checked_in', (select count(*) from stl.registrations r where r.camp_id = c.id and r.checked_in_at is not null)
      ) order by c.camp_date)
      from stl.camps c
      where c.camp_date is null or c.camp_date >= current_date - 30
    ), '[]'::jsonb),
    'posts_live', (select count(*) from stl.pipeline_posts p where p.published_at is not null and p.active),
    'athletes', (select count(*) from stl.athletes)
  );
end $$;

-- Subject Medias bookings: how many in each stage, and how many coming up.
create or replace function public.workspace_feed_bookings() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  return jsonb_build_object(
    'by_status', coalesce((select jsonb_object_agg(s, n) from (select status as s, count(*) as n from public.sm_bookings group by status) x), '{}'::jsonb),
    'next_60_days', (select count(*) from public.sm_bookings b where b.event_date between current_date and current_date + 60 and b.status is distinct from 'cancelled')
  );
end $$;

revoke all on function public.workspace_feed_pylon(), public.workspace_feed_stl(), public.workspace_feed_bookings() from public, anon, authenticated;
grant execute on function public.workspace_feed_pylon(), public.workspace_feed_stl(), public.workspace_feed_bookings() to service_role;
