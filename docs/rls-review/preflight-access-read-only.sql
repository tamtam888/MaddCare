-- Read-only catalog inventory. No patient fields, identities, passwords,
-- function bodies or configuration secrets are retrieved. This is a
-- necessary baseline check, not proof of live gateway or row isolation.
with target_tables as (
  select c.oid,c.relname,c.relrowsecurity
  from pg_catalog.pg_class c join pg_catalog.pg_namespace n on n.oid=c.relnamespace
  where n.nspname='public' and c.relname in ('profiles','mc_patients','mc_intakes')
    and c.relkind in ('r','p')
), table_checks as (
  select t.relname as table_name,t.relrowsecurity as rls_enabled,
    (has_table_privilege('anon',t.oid,'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
      or has_any_column_privilege('anon',t.oid,'SELECT,INSERT,UPDATE,REFERENCES')) as anon_grant,
    (select count(*)::int from pg_catalog.pg_policies p where p.schemaname='public' and p.tablename=t.relname
      and ('public'::name=any(p.roles) or 'anon'::name=any(p.roles))) as anon_or_public_policies
  from target_tables t
), credential_checks as (
  select coalesce(bool_or(has_column_privilege('anon',t.oid,a.attnum,'SELECT')),false) as anon_password_read,
    coalesce(bool_or(has_column_privilege('authenticated',t.oid,a.attnum,'SELECT')),false) as authenticated_password_read
  from target_tables t join pg_catalog.pg_attribute a on a.attrelid=t.oid
  where t.relname='profiles' and a.attname='password' and not a.attisdropped
), rpc_checks as (
  select count(*)::int as legacy_rpc_count,
    coalesce(bool_or(has_function_privilege('anon',p.oid,'EXECUTE') or
      has_function_privilege('authenticated',p.oid,'EXECUTE')),false) as legacy_rpc_browser_execute
  from pg_catalog.pg_proc p join pg_catalog.pg_namespace n on n.oid=p.pronamespace
  where n.nspname='public' and p.proname='verify_therapist_login'
)
select
  (select count(*)::int from target_tables) as target_table_count,
  (select coalesce(jsonb_agg(to_jsonb(t) order by t.table_name),'[]'::jsonb) from table_checks t) as table_checks,
  (select anon_password_read from credential_checks) as anon_password_read,
  (select authenticated_password_read from credential_checks) as authenticated_password_read,
  (select legacy_rpc_count from rpc_checks) as legacy_rpc_count,
  (select legacy_rpc_browser_execute from rpc_checks) as legacy_rpc_browser_execute,
  exists(select 1 from target_tables t join pg_catalog.pg_attribute a on a.attrelid=t.oid
    where t.relname='profiles' and a.attname='auth_user_id' and not a.attisdropped) as auth_link_column,
  exists(select 1 from pg_catalog.pg_namespace n where n.nspname='medicalcare_private') as private_schema,
  (select count(*)::int from auth.users) as auth_accounts,
  (select count(*)::int from auth.sessions) as auth_sessions;
