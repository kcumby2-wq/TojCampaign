-- 058: Remove the plain-text consent tokens (see 057).
--
-- APPLY THIS AFTER the app that reads consent_token_hash is live: the app
-- before it still writes consent_token. A link that app made between 057 and
-- now gets its hash first. Only while consent is still pending: a used link
-- leaves its old plain text behind, and must not come back to life.
-- Safe to run twice.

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
    alter table public.onboarding_intakes drop column consent_token;
  end if;
end $$;
