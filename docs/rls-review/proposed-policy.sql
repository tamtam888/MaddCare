-- REVIEW CANDIDATE ONLY. This is not a deployment migration.
-- Requires an explicitly marked synthetic test database. Do not enable this
-- on production: authenticated user/profile provisioning must be reviewed first.
begin;
do $$
begin
  if current_setting('medicalcare.review_synthetic', true) is distinct from '1' then
    raise exception 'MedicalCare: synthetic review environment required';
  end if;
end $$;

-- Do not publish a pre-existing share for an ownerless/unassigned patient.
-- No legacy record is deleted/rewritten: leave ownerless, unshared records
-- visible only to the verified admin pending an explicit ownership decision.
do $$
begin
  if exists (select 1 from public.mc_patients p
    where coalesce(cardinality(p.allowed_therapists),0)>0
      and (p.therapist_id is null or not exists (
        select 1 from public.profiles t where t.national_id=p.therapist_id and t.role in ('therapist','admin')
      ))) then
    raise exception 'MedicalCare: ownerless records with sharing require trusted review';
  end if;
end $$;

-- A trusted operator must explicitly link existing profiles to Auth users.
-- Never infer links from browser-submitted IDs, names or email addresses.
alter table public.profiles add column auth_user_id uuid unique references auth.users(id) on delete set null;
create schema medicalcare_private;
revoke all on schema medicalcare_private from public, anon, authenticated;
grant usage on schema medicalcare_private to authenticated;

-- This helper needs to read profiles without recursively invoking profiles RLS.
-- It returns only the requesting authenticated actor, never another profile.
-- Provisioned app_metadata AND database-linked membership must agree. Check
-- current Auth account and session status, not merely stale JWT role claims.
create function medicalcare_private.actor()
returns table(therapist_id text, actor_role text)
language sql stable security definer set search_path = ''
as $$
  select p.national_id, p.role
  from public.profiles as p
  join auth.users as u on u.id = p.auth_user_id
  join auth.sessions as s on s.user_id = u.id
  where u.id = (select auth.uid())
    and s.id::text = (select auth.jwt()->>'session_id')
    and (s.not_after is null or s.not_after > now())
    and u.is_anonymous is false and u.email_confirmed_at is not null
    and u.deleted_at is null and (u.banned_until is null or u.banned_until <= now())
    and p.active is true and p.national_id ~ '^[0-9]{9}$'
    and p.role in ('therapist', 'admin', 'system_admin')
    and u.raw_app_meta_data->>'medicalcare_therapist_id' = p.national_id
    and u.raw_app_meta_data->>'medicalcare_role' = p.role
    and u.raw_app_meta_data->'medicalcare_active' = 'true'::jsonb
    and (select auth.jwt()->'app_metadata'->>'medicalcare_therapist_id') = p.national_id
    and (select auth.jwt()->'app_metadata'->>'medicalcare_role') = p.role
    and (select auth.jwt()->'app_metadata'->'medicalcare_active') = 'true'::jsonb;
$$;
revoke all on function medicalcare_private.actor() from public, anon, authenticated;
grant execute on function medicalcare_private.actor() to authenticated;

-- Remove only the inventoried legacy policies. Abort if further policies exist;
-- permissive policies are OR-combined and must not silently survive.
drop policy if exists "anon insert profiles" on public.profiles;
drop policy if exists "anon read profiles" on public.profiles;
drop policy if exists "anon update profiles" on public.profiles;
drop policy if exists "Allow all for anon" on public.mc_patients;
drop policy if exists "anon_full_access" on public.mc_intakes;
do $$
begin
  if exists (select 1 from pg_policies where schemaname='public'
    and tablename in ('profiles','mc_patients','mc_intakes')) then
    raise exception 'MedicalCare: unexpected policies; review schema drift';
  end if;
end $$;

alter table public.profiles enable row level security;
alter table public.mc_patients enable row level security;
alter table public.mc_intakes enable row level security;

-- Revoke table privileges *and* any independently granted column privileges.
revoke all on table public.profiles, public.mc_patients, public.mc_intakes from public, anon, authenticated;
do $$
declare c record;
begin
  for c in select table_name, column_name from information_schema.columns
    where table_schema='public' and table_name in ('profiles','mc_patients','mc_intakes')
  loop
    execute format('revoke all (%I) on table public.%I from public, anon, authenticated', c.column_name, c.table_name);
  end loop;
end $$;
-- The legacy privileged RPC is not needed by the secure production branch.
revoke all on function public.verify_therapist_login(text,text) from public, anon, authenticated;

-- Keep the existing Intake timestamp trigger, but prevent resolution of
-- unqualified names through a caller-controlled search path. The existing
-- trigger function must be inspected again before any approved live rollout.
alter function public.set_mc_intakes_updated_at() set search_path = pg_catalog;
revoke all on function public.set_mc_intakes_updated_at() from public, anon, authenticated;

-- Profiles remain read-only from browsers, including authenticated admins.
-- Explicit columns match current client queries; password and auth link excluded.
grant select (national_id,full_name,username,role,active,gender,work_days,phone,email,address,created_at,trial_start_date,trial_end_date)
  on public.profiles to authenticated;
create policy mc_profile_read on public.profiles for select to authenticated using (
  national_id = (select therapist_id from medicalcare_private.actor())
  or (select actor_role from medicalcare_private.actor()) in ('admin', 'system_admin')
);

-- Existing owner/shared/clinical-admin patient access is retained.
-- System administrators have directory access but no clinical authority,
-- even when accidentally listed as an owner or in a legacy share. Only an owner or
-- admin can delete; shared therapists may edit clinical data but never grant access.
grant select, insert, update, delete on public.mc_patients to authenticated;
create policy mc_patient_read on public.mc_patients for select to authenticated using (
  (select actor_role from medicalcare_private.actor()) = 'admin'
  or therapist_id = (select therapist_id from medicalcare_private.actor() where actor_role in ('therapist','admin'))
  or (select therapist_id from medicalcare_private.actor() where actor_role in ('therapist','admin')) = any(allowed_therapists)
);
create policy mc_patient_insert on public.mc_patients for insert to authenticated with check (
  therapist_id = (select therapist_id from medicalcare_private.actor() where actor_role in ('therapist','admin'))
  and coalesce(cardinality(allowed_therapists),0) = 0
);
create policy mc_patient_update on public.mc_patients for update to authenticated using (
  (select actor_role from medicalcare_private.actor()) = 'admin'
  or therapist_id = (select therapist_id from medicalcare_private.actor() where actor_role in ('therapist','admin'))
  or (select therapist_id from medicalcare_private.actor() where actor_role in ('therapist','admin')) = any(allowed_therapists)
) with check (
  (select actor_role from medicalcare_private.actor()) = 'admin'
  or therapist_id = (select therapist_id from medicalcare_private.actor() where actor_role in ('therapist','admin'))
  or (select therapist_id from medicalcare_private.actor() where actor_role in ('therapist','admin')) = any(allowed_therapists)
);
create policy mc_patient_delete on public.mc_patients for delete to authenticated using (
  (select actor_role from medicalcare_private.actor()) = 'admin'
  or therapist_id = (select therapist_id from medicalcare_private.actor() where actor_role in ('therapist','admin'))
);

-- RLS WITH CHECK alone cannot compare OLD / NEW. Enforce immutable row ID
-- and owner, and preserve the existing admin-only sharing workflow. The JSON
-- mirror is validated so forged data cannot leak through the UI's local filters.
create function medicalcare_private.guard_patient_write() returns trigger
language plpgsql security invoker set search_path = '' as $$
declare actor record;
begin
  if current_user <> 'authenticated' then return new; end if;
  select * into actor from medicalcare_private.actor();
  if actor.therapist_id is null or actor.actor_role not in ('therapist','admin') then raise exception 'Patient write requires verified clinical membership' using errcode='42501'; end if;
  if tg_op = 'UPDATE' then
    if new.id_number is distinct from old.id_number or new.therapist_id is distinct from old.therapist_id then
      raise exception 'Patient identity and owner cannot be changed by a browser' using errcode='42501';
    end if;
    if coalesce(new.allowed_therapists,'{}'::text[]) is distinct from coalesce(old.allowed_therapists,'{}'::text[]) then
      if actor.actor_role <> 'admin' then
        raise exception 'Only a verified administrator can change patient sharing' using errcode='42501';
      end if;
      -- Administrators may inspect unassigned legacy records, but must not
      -- expose them through sharing before ownership is explicitly resolved.
      if coalesce(cardinality(new.allowed_therapists),0)>0 and (new.therapist_id is null or not exists (
        select 1 from public.profiles t where t.national_id=new.therapist_id and t.role in ('therapist','admin')
      )) then
        raise exception 'Resolve patient ownership before sharing' using errcode='42501';
      end if;
    end if;
  end if;
  if jsonb_typeof(new.data) is distinct from 'object'
    or new.data->>'idNumber' is distinct from new.id_number
    or new.data->>'therapistId' is distinct from new.therapist_id
    or coalesce(new.data->'allowedTherapists','[]'::jsonb) is distinct from to_jsonb(coalesce(new.allowed_therapists,'{}'::text[])) then
    raise exception 'Patient JSON must match authoritative ID, owner and sharing' using errcode='42501';
  end if;
  return new;
end $$;
revoke all on function medicalcare_private.guard_patient_write() from public, anon, authenticated;
create trigger mc_guard_patient_write before insert or update on public.mc_patients
for each row execute function medicalcare_private.guard_patient_write();

-- Intake views in MedicalCare are read-only. Retain the owner-scoped write
-- path for an authenticated MaddVideo integration candidate. Require a linked
-- patient which that therapist can actually access; admins can read all intake.
-- No intake deletion is exposed: legacy integrations must be separately reviewed.
grant select, insert, update on public.mc_intakes to authenticated;
create policy mc_intake_read on public.mc_intakes for select to authenticated using (
  (select actor_role from medicalcare_private.actor()) = 'admin'
  or (therapist_id = (select therapist_id from medicalcare_private.actor() where actor_role in ('therapist','admin'))
    and exists (select 1 from public.mc_patients p where p.id_number = mc_intakes.patient_id))
);
create policy mc_intake_insert on public.mc_intakes for insert to authenticated with check (
  therapist_id = (select therapist_id from medicalcare_private.actor() where actor_role in ('therapist','admin'))
  and exists (select 1 from public.mc_patients p where p.id_number = mc_intakes.patient_id)
);
create policy mc_intake_update on public.mc_intakes for update to authenticated using (
  therapist_id = (select therapist_id from medicalcare_private.actor() where actor_role in ('therapist','admin'))
  and exists (select 1 from public.mc_patients p where p.id_number = mc_intakes.patient_id)
) with check (
  therapist_id = (select therapist_id from medicalcare_private.actor() where actor_role in ('therapist','admin'))
  and exists (select 1 from public.mc_patients p where p.id_number = mc_intakes.patient_id)
);
create function medicalcare_private.guard_intake_write() returns trigger
language plpgsql security invoker set search_path = '' as $$
begin
  if current_user = 'authenticated' and
    (new.id is distinct from old.id or new.patient_id is distinct from old.patient_id or new.therapist_id is distinct from old.therapist_id) then
    raise exception 'Intake identity and assignment cannot be reassigned' using errcode='42501';
  end if;
  return new;
end $$;
revoke all on function medicalcare_private.guard_intake_write() from public, anon, authenticated;
create trigger mc_guard_intake_write before update on public.mc_intakes
for each row execute function medicalcare_private.guard_intake_write();

commit;
