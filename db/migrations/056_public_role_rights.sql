-- 056: This app's tables answer to the server only.
--
-- Supabase gives anon and authenticated (the roles behind the public key, and
-- behind any sign-in on this project, another app's included) every right on
-- each new table. Row-level security has been the only thing in the way, so one
-- loose policy would have opened a table. The app reads and writes with the
-- service role alone, so the public roles need nothing here. Tables since 030
-- mostly do this in their own migration; this covers the ones that didn't.
--
-- waitlist_anon_insert was such a policy: anyone holding the public key could
-- write rows straight into waitlist, past the form's checks and its limit.
--
-- Not touched: bd_* (the Breakdown app signs people in and reads them as
-- authenticated; its rights belong to its own repository), and the default
-- rights for new tables (four apps share this database). So a new table here
-- must do this itself: tests/public-role-rights.test.js checks.
--
-- If clients ever sign in through Supabase, their own-row policies on clients,
-- deliverables and foundation_scores are still there; grant select then.
--
-- Safe to run twice, and on a database missing some of these.

do $$
declare
  t text;
  r text;
  s text;
begin
  foreach t in array array[
    'agent_runs', 'app_config', 'chat_messages', 'chat_people', 'chat_reads', 'chat_room_members', 'chat_rooms',
    'client_documents', 'client_embeddings', 'clients', 'cos_agents', 'cos_decisions', 'cos_queue',
    'creator_crew', 'creator_events', 'creator_orders', 'creator_webhook_events', 'creators',
    'deliverables', 'eval_runs', 'foundation_scores',
    'gfs_asset_athletes', 'gfs_assets', 'gfs_clips', 'gfs_creators', 'gfs_crew', 'gfs_deliverables',
    'gfs_events', 'gfs_qr_hits', 'gfs_roster', 'gfs_takedowns', 'gfs_uploads',
    'onboarding_intakes', 'os_builds', 'pilots', 'push_subscriptions', 'studio_kits',
    'team_activity', 'team_invites', 'team_members', 'users', 'waitlist'
  ] loop
    continue when to_regclass('public.' || t) is null;
    foreach r in array array['anon', 'authenticated'] loop
      if exists (select 1 from pg_roles where rolname = r) then
        execute format('revoke all on public.%I from %I', t, r);
      end if;
    end loop;
  end loop;

  foreach s in array array['chat_messages_id_seq', 'cos_queue_events_id_seq', 'gfs_takedowns_number_seq', 'team_activity_id_seq'] loop
    continue when to_regclass('public.' || s) is null;
    foreach r in array array['anon', 'authenticated'] loop
      if exists (select 1 from pg_roles where rolname = r) then
        execute format('revoke all on sequence public.%I from %I', s, r);
      end if;
    end loop;
  end loop;

  if to_regclass('public.waitlist') is not null then
    drop policy if exists waitlist_anon_insert on public.waitlist;
  end if;
end $$;
