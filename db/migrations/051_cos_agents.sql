-- 051: the Agents room (TOJ OS blueprint, step 2). One list of every agent
-- that works for Kyron, its schedule, what it may do alone, what it must ask
-- first, what it never does, and how its last run went.
-- (utils/cos-agents.js, routes/cos-agents.js, public/app/agents.js,
-- docs/cos-agents.md)
--
-- cos_agents   one row per agent.
--   kind 'scheduled'  a Claude scheduled task. The "Agents room sync" task
--                     writes these rows each night from the task list: name,
--                     schedule, on or paused, last run, next run, and one line
--                     each for its job and its rules, read from its
--                     instructions. A task that is gone keeps its row with
--                     state 'gone'. The sync writes no instructions, links,
--                     keys or names of people here.
--   kind 'console'    an agent console in the admin site, seeded below. The
--                     sync never touches these rows.
--
-- Fixed words only: no athlete, family or client names, no links to
-- private documents, no keys. Rows are never deleted. Service role only,
-- like 047. Safe to run twice.

create table if not exists public.cos_agents (
  id text primary key check (id ~ '^(trig_[A-Za-z0-9]{8,40}|console:[a-z0-9-]{2,40})$'),
  kind text not null check (kind in ('scheduled', 'console')),
  name text not null check (char_length(name) between 1 and 80),
  area text check (area is null or char_length(area) <= 40),
  schedule text check (schedule is null or char_length(schedule) <= 120),
  job text check (job is null or char_length(job) <= 300),
  alone text check (alone is null or char_length(alone) <= 300),
  asks text check (asks is null or char_length(asks) <= 300),
  never text check (never is null or char_length(never) <= 300),
  -- 'on' runs on its schedule, 'paused' is switched off, 'gone' was deleted.
  state text not null default 'on' check (state in ('on', 'paused', 'gone')),
  notifies boolean not null default false,
  last_run_at timestamptz,
  last_status text check (last_status is null or last_status in ('ok', 'failed', 'running')),
  next_run_at timestamptz,
  open_href text check (open_href is null or open_href ~ '^/[A-Za-z0-9/_#.-]*$'),
  synced_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists cos_agents_state_idx on public.cos_agents (state, kind);

alter table public.cos_agents enable row level security;
drop policy if exists cos_agents_service_all on public.cos_agents;
create policy cos_agents_service_all on public.cos_agents
  for all to service_role using (true) with check (true);

-- The admin site's agent consoles: on-demand agents Kyron runs himself.
insert into public.cos_agents (id, kind, name, area, schedule, job, alone, asks, never, state, open_href)
values
  ('console:toj-agents', 'console', 'TOJ Agents', 'TOJ Campaign', 'When you run it',
   'Picks a role and a client scope, and runs an agent over that client''s files',
   'Drafts, for you to read', 'Anything that leaves the team', 'Sends or publishes on its own', 'on', '/admin/agents.html'),
  ('console:hooks-agents', 'console', 'Hooks Agents', 'Sky''s the Limit', 'When you run it',
   'Six roles for Coached by Hooks: lead capture, recaps, renewals, accountability',
   'Drafts, for you to read', 'Anything that leaves the team', 'Sends or publishes on its own', 'on', '/admin/hooks-agents.html'),
  ('console:diagnostic-agents', 'console', 'Diagnostic Agents', 'TOJ Campaign', 'When you run it',
   'The AI-tools assessment: discovery, opportunity map, report, offer',
   'Drafts, for you to read', 'Anything that leaves the team', 'Sends or publishes on its own', 'on', '/admin/diagnostic-agents.html'),
  ('console:performance-agents', 'console', 'Performance Agents', 'TOJ Campaign', 'When you run it',
   'Session reports, coach one-pagers and progress tracking',
   'Drafts, for you to read', 'Anything that leaves the team', 'Sends or publishes on its own', 'on', '/admin/performance-agents.html'),
  ('console:studio-kits', 'console', 'Studio Kits', 'Subject Medias', 'When you run it',
   'Builds a production kit from a playbook, or refreshes one',
   'Drafts, for you to read', 'Anything that leaves the team', 'Sends or publishes on its own', 'on', '/admin/studio-agents.html')
on conflict (id) do nothing;
