-- REVIEW ONLY. Run after proposed-policy.sql in a disposable synthetic DB.
-- No production migration, no public RPC, no automatic account provisioning.
begin;
do $$
begin
  if current_setting('medicalcare.review_synthetic', true) is distinct from '1' then
    raise exception 'MedicalCare: synthetic review environment required';
  end if;
end $$;

-- A dedicated execution capability, never a browser role. The future trusted
-- backend must verify the caller's access token before setting request claims.
create role medicalcare_account_operator nologin noinherit;
grant usage on schema medicalcare_private to medicalcare_account_operator;

create table medicalcare_private.account_admin_events (
  request_id uuid primary key,
  actor_uid uuid not null,
  target_uid uuid not null,
  target_role text not null check (target_role in ('therapist','admin','system_admin')),
  action text not null check (action = 'deactivate'),
  occurred_at timestamptz not null default pg_catalog.now()
);
alter table medicalcare_private.account_admin_events enable row level security;
revoke all on medicalcare_private.account_admin_events from public, anon, authenticated, medicalcare_account_operator;

-- Privileged function is isolated in a non-exposed schema. No execute grant to
-- browser roles. Fixed search_path, typed parameters, no dynamic SQL.
-- The SQL gate checks the caller's current session and membership via actor(),
-- which also validates the Auth row and claims against the current profile.
-- Deactivation + audit are one transaction. Never delete an account or record.
create function medicalcare_private.deactivate_account(
  p_request_id uuid, p_target_uid uuid, p_expected_role text
) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  v_actor record;
  v_target record;
  v_prior record;
  v_actor_uid uuid;
begin
  if p_request_id is null or p_target_uid is null or p_expected_role is null
     or p_expected_role not in ('therapist','admin','system_admin') then
    raise exception 'Invalid account operation' using errcode='22023';
  end if;

  -- Serialize profile changes in this small pilot, including concurrent
  -- deactivations and role changes. Re-check the caller AFTER acquiring lock.
  lock table public.profiles in share row exclusive mode;
  select * into v_actor from medicalcare_private.actor();
  v_actor_uid := auth.uid();
  if v_actor_uid is null or v_actor.actor_role is null
     or v_actor.actor_role not in ('admin','system_admin') then
    raise exception 'Verified administrator required' using errcode='42501';
  end if;
  if v_actor_uid = p_target_uid then
    raise exception 'Self-deactivation is not permitted' using errcode='42501';
  end if;

  select * into v_prior from medicalcare_private.account_admin_events
    where request_id = p_request_id;
  if found then
    if v_prior.actor_uid = v_actor_uid and v_prior.target_uid = p_target_uid
      and v_prior.target_role = p_expected_role and v_prior.action = 'deactivate'
      and (v_actor.actor_role = 'admin' or v_prior.target_role = 'therapist') then
      return 'already_applied';
    end if;
    raise exception 'Account operation identifier already used' using errcode='42501';
  end if;

  -- Match an explicitly linked immutable Auth UID. No name, email or browser
  -- role is used to decide which profile to deactivate.
  select p.role, p.active into v_target from public.profiles p
    where p.auth_user_id = p_target_uid;
  if not found or v_target.role is distinct from p_expected_role or v_target.active is distinct from true then
    raise exception 'Account changed or is not eligible' using errcode='42501';
  end if;

  -- Conservative boundary pending explicit owner approval: the operational
  -- administrator can deactivate therapists, but cannot disable other admins.
  if v_actor.actor_role = 'system_admin' and v_target.role <> 'therapist' then
    raise exception 'Clinical administrator approval required' using errcode='42501';
  end if;
  if v_target.role = 'admin' and not exists (
    select 1 from public.profiles p join auth.users u on u.id=p.auth_user_id
    where p.auth_user_id <> p_target_uid and p.role='admin' and p.active is true
      and p.national_id ~ '^[0-9]{9}$'
      and u.is_anonymous is false and u.email_confirmed_at is not null
      and u.deleted_at is null and (u.banned_until is null or u.banned_until <= pg_catalog.now())
      and u.raw_app_meta_data->>'medicalcare_therapist_id'=p.national_id
      and u.raw_app_meta_data->>'medicalcare_role'='admin'
      and u.raw_app_meta_data->'medicalcare_active'='true'::jsonb
  ) then
    raise exception 'A clinical administrator must remain' using errcode='42501';
  end if;

  update public.profiles set active=false where auth_user_id=p_target_uid;
  insert into medicalcare_private.account_admin_events(request_id,actor_uid,target_uid,target_role,action)
    values(p_request_id,v_actor_uid,p_target_uid,v_target.role,'deactivate');
  return 'deactivated';
end;
$$;
revoke all on function medicalcare_private.deactivate_account(uuid,uuid,text) from public, anon, authenticated;
grant execute on function medicalcare_private.deactivate_account(uuid,uuid,text) to medicalcare_account_operator;
commit;
