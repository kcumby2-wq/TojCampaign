-- 057: A guardian's consent link is kept as a hash, like every invite.
--
-- Whoever opens /consent.html?token=… can set a minor's consent, and the token
-- sat in onboarding_intakes as plain text. Now only its sha256 is kept. Links
-- already sent keep working: their hash is filled in here.
--
-- APPLY THIS BEFORE the app that reads consent_token_hash is live. The app
-- before it carries on as it was, since consent_token stays until 058.
-- Safe to run twice.

alter table public.onboarding_intakes add column if not exists consent_token_hash text;

do $$
begin
  if exists (
    select 1 from pg_attribute
    where attrelid = 'public.onboarding_intakes'::regclass and attname = 'consent_token' and not attisdropped
  ) then
    execute $q$
      update public.onboarding_intakes
         set consent_token_hash = encode(sha256(convert_to(consent_token, 'UTF8')), 'hex')
       where consent_token is not null and consent_token_hash is null and consent_status = 'pending'
    $q$;
  end if;
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.onboarding_intakes'::regclass and conname = 'onboarding_intakes_consent_token_hash_check'
  ) then
    alter table public.onboarding_intakes add constraint onboarding_intakes_consent_token_hash_check
      check (consent_token_hash is null or consent_token_hash ~ '^[0-9a-f]{64}$');
  end if;
end $$;

create unique index if not exists onboarding_intakes_consent_token_hash_idx
  on public.onboarding_intakes (consent_token_hash) where consent_token_hash is not null;
