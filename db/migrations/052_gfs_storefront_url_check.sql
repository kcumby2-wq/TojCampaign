-- 052: the stop's "Packages storefront" link can be saved again.
--
-- 024 checked storefront_url with '^https://[^\s]{4,300}$'. Postgres caps a
-- regular expression's repeat count at 255, so the check itself errors
-- ("invalid repetition count(s)") on any non-empty value, and no stop could
-- save its storefront link (ASK-19). Same rule, written so Postgres accepts
-- it: https://, then 4 to 300 characters with no spaces.
--
-- Changes one check constraint, nothing else. No data changes: every row
-- that has a storefront_url today is null (none could be saved). Safe to
-- run twice.

alter table public.gfs_events drop constraint if exists gfs_events_storefront_url_check;
alter table public.gfs_events add constraint gfs_events_storefront_url_check
  check (storefront_url is null or (char_length(storefront_url) between 12 and 308 and storefront_url ~ '^https://[^\s]+$'));
