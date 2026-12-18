-- 054: A look for each campaign room (routes/workspaces.js PATCH /:ws/theme,
-- docs/workspaces.md "The room's look").
--
-- theme holds what Kyron sets per room, all optional:
--   brand     'campaign' (the campaign's own name only, the default) or
--             'toj' ("TOJ x" the campaign). The server refuses 'toj' for a
--             room that shows Pylon stops: Pylon's people never see TOJ.
--   accent    a #rrggbb color for the room's buttons and highlights, light
--             enough to read dark text on.
--   headline  the big line on the room's home, up to 80 characters.
--   reel_url  an https link to the client's latest cut (adults only).
-- The server checks every value before saving; this only keeps it an object
-- and small. Safe to run twice.

alter table public.workspaces add column if not exists theme jsonb not null default '{}'::jsonb;
alter table public.workspaces drop constraint if exists workspaces_theme_chk;
alter table public.workspaces add constraint workspaces_theme_chk check (jsonb_typeof(theme) = 'object' and pg_column_size(theme) <= 2000);
