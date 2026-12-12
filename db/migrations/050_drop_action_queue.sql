-- 050: drop the four tables of 048_action_queue (first numbered 047).
--
-- They held the admin site's own Action Queue for a few hours on Dec 11,
-- 2026, before the admin page became a view of the TOJ app's copy
-- (047_cos_queue). In production they held only a setup notice and one brief
-- row. Kyron asked for them gone on Dec 11, 2026. Safe to run twice.

drop table if exists public.action_queue, public.action_log, public.action_briefs, public.action_settings;
drop function if exists public.action_queue_touch();
