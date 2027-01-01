-- Synthetic review only. Not a live migration. Never replace the guard in place.
-- This exercises default-deny for ONE fixture creator, without touching the
-- existing patient tables, clinical roles, managed roles or service grants.
begin;
do $$
begin
  if current_setting('medicalcare.review_synthetic', true) is distinct from '1'
     or current_user <> 'mc_default_acl_fixture_creator' then
    raise exception 'MedicalCare: synthetic default ACL fixture required';
  end if;
  -- A schema grant cannot cancel an inherited/global default. Refuse to
  -- assume table/sequence defaults are safe when these global grants exist.
  if exists (
    select 1 from pg_catalog.pg_default_acl d
    cross join lateral pg_catalog.aclexplode(d.defaclacl) a
    where d.defaclrole = current_user::regrole
      and d.defaclnamespace = 0 and d.defaclobjtype in ('r','S')
      and (a.grantee = 0 or a.grantee in ('anon'::regrole,'authenticated'::regrole))
  ) then
    raise exception 'MedicalCare: global relation default grants require review';
  end if;
end $$;

-- Per-schema future objects only; leave explicitly granted existing objects
-- untouched. Their permissions are addressed by proposed-policy.sql.
alter default privileges in schema public revoke all privileges on tables from public, anon, authenticated;
alter default privileges in schema public revoke all privileges on sequences from public, anon, authenticated;
alter default privileges in schema public revoke all privileges on functions from public, anon, authenticated;
-- PostgreSQL grants PUBLIC EXECUTE globally by default. A schema-only
-- revoke cannot remove that built-in default; revoke for this creator only.
-- This global effect must be specifically reviewed for any real creator.
alter default privileges revoke execute on functions from public, anon, authenticated;
commit;
