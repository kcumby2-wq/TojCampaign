-- 060: A video's timeline in a client room's Review tab
-- (routes/workspace-studio.js, utils/workspace-studio.js, docs/workspaces.md).
--
--   workspace_reviews.timeline   what the timeline under a video draws: its
--                                length, its sound (a wave, the loudness, the
--                                loudest peak), and, when the cutter gives
--                                them, its clips, its generated light and the
--                                lines said on camera. The server checks and
--                                caps every part. No athlete's name goes in it.
--
-- Adds one empty column. Nothing else changes, and the app reads a room the
-- same way before and after. Safe to run twice.

alter table public.workspace_reviews add column if not exists timeline jsonb;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'workspace_reviews_timeline_shape') then
    alter table public.workspace_reviews add constraint workspace_reviews_timeline_shape
      check (timeline is null or (jsonb_typeof(timeline) = 'object' and char_length(timeline::text) <= 60000));
  end if;
end $$;
