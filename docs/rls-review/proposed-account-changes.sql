-- REVIEW ONLY. Requires the synthetic RLS and account-deactivation proposals.
-- Auth invitations, metadata writes and session revocation must use a trusted
-- server-side Auth adapter. This candidate never sends mail or writes Auth.
begin;
do $$
begin
  if current_setting('medicalcare.review_synthetic', true) is distinct from '1' then
    raise exception 'MedicalCare: synthetic review environment required';
  end if;
end $$;

-- Durable reservation/transition state, not a second user directory.
-- A pending ID stays reserved until an explicit future activation/cancel flow.
create table medicalcare_private.account_change_requests (
  request_id uuid primary key,
  actor_uid uuid not null,
  action text not null check (action in ('invite','role_change')),
  national_id text not null check (national_id ~ '^[0-9]{9}$'),
  target_uid uuid,
  previous_role text check (previous_role in ('therapist','admin','system_admin')),
  requested_role text not null check (requested_role in ('therapist','admin','system_admin')),
  state text not null check (state in ('reserved','linked_inactive','role_staged','role_prepared_inactive','role_activated')),
  preparation_claimed_at timestamptz,
  activation_claimed_at timestamptz,
  completed_at timestamptz,
  created_at timestamptz not null default pg_catalog.now(),
  changed_at timestamptz not null default pg_catalog.now(),
  check ((action='invite' and previous_role is null and state in ('reserved','linked_inactive'))
      or (action='role_change' and previous_role is not null and target_uid is not null
          and previous_role<>requested_role and state in ('role_staged','role_prepared_inactive','role_activated'))),
  check (preparation_claimed_at is null or action='role_change'),
  check (activation_claimed_at is null or (action='role_change' and state in ('role_prepared_inactive','role_activated'))),
  check (completed_at is null or ((action='invite' and state='linked_inactive') or (action='role_change' and state='role_activated' and activation_claimed_at is not null))),
  check ((state='role_activated')=(action='role_change' and completed_at is not null)),
  check ((state='reserved')=(target_uid is null))
);
-- Only unresolved transitions reserve a directory identity. Historical
-- requests remain immutable audit references and cannot be replayed as new ones.
create unique index mc_pending_account_id on medicalcare_private.account_change_requests(national_id) where completed_at is null;
create unique index mc_pending_account_uid on medicalcare_private.account_change_requests(target_uid) where completed_at is null;
create index mc_role_activation_barrier on medicalcare_private.account_change_requests(target_uid,completed_at)
  where action='role_change' and completed_at is not null;
alter table medicalcare_private.account_change_requests enable row level security;
revoke all on medicalcare_private.account_change_requests from public, anon, authenticated, medicalcare_account_operator;

-- Used only inside privileged private functions; protects against accidentally
-- inheriting legacy records or shares through recycled/incorrect therapist IDs.
create function medicalcare_private.has_clinical_references(p_id text)
returns boolean language sql stable security invoker set search_path=''
as $$
  select exists(select 1 from public.mc_patients p where p.therapist_id=p_id or p_id=any(p.allowed_therapists))
      or exists(select 1 from public.mc_intakes i where i.therapist_id=p_id);
$$;
revoke all on function medicalcare_private.has_clinical_references(text) from public, anon, authenticated, medicalcare_account_operator;

create function medicalcare_private.reserve_account_invitation(p_request uuid,p_id text,p_role text)
returns text language plpgsql security definer set search_path=''
as $$
declare a record; r record; actor_uid uuid;
begin
  if p_request is null or p_id is null or p_id !~ '^[0-9]{9}$'
     or p_role is null or p_role not in ('therapist','admin','system_admin') then
    raise exception 'Invalid invitation request' using errcode='22023';
  end if;
  lock table public.profiles in share row exclusive mode;
  select * into a from medicalcare_private.actor(); actor_uid:=auth.uid();
  if actor_uid is null or a.actor_role is null or a.actor_role not in ('admin','system_admin')
     or (a.actor_role='system_admin' and p_role<>'therapist') then
    raise exception 'Verified administrator approval required' using errcode='42501';
  end if;
  select * into r from medicalcare_private.account_change_requests where request_id=p_request;
  if found then
    if r.actor_uid=actor_uid and r.action='invite' and r.national_id=p_id and r.requested_role=p_role then
      return r.state;
    end if;
    raise exception 'Account request identifier already used' using errcode='42501';
  end if;
  if exists(select 1 from public.profiles p where p.national_id=p_id)
     or exists(select 1 from auth.users u where u.raw_app_meta_data->>'medicalcare_therapist_id'=p_id)
     or medicalcare_private.has_clinical_references(p_id)
     or exists(select 1 from medicalcare_private.account_change_requests q where q.national_id=p_id) then
    raise exception 'Identity requires explicit reconciliation' using errcode='42501';
  end if;
  insert into medicalcare_private.account_change_requests(request_id,actor_uid,action,national_id,requested_role,state)
    values(p_request,actor_uid,'invite',p_id,p_role,'reserved');
  return 'reserved';
end $$;

-- Bind only an Auth user explicitly correlated by the trusted backend, whose
-- app_metadata (NOT user_metadata) identifies this request and is inactive.
-- The backend must use the UID returned by the provider; never match by email
-- or name. Email is copied only for displaying the newly linked directory row.
create function medicalcare_private.link_invited_account(p_request uuid,p_target uuid,p_display_name text)
returns text language plpgsql security definer set search_path=''
as $$
declare a record; r record; u record; actor_uid uuid;
begin
  if p_request is null or p_target is null or p_display_name is null
     or length(btrim(p_display_name)) not between 1 and 120 then
    raise exception 'Invalid invitation link' using errcode='22023';
  end if;
  lock table public.profiles in share row exclusive mode;
  select * into a from medicalcare_private.actor(); actor_uid:=auth.uid();
  select * into r from medicalcare_private.account_change_requests where request_id=p_request;
  if not found or actor_uid is null or r.actor_uid<>actor_uid or a.actor_role is null
     or a.actor_role not in ('admin','system_admin') or r.action<>'invite'
     or (a.actor_role='system_admin' and r.requested_role<>'therapist') or actor_uid=p_target then
    raise exception 'Verified invitation approval required' using errcode='42501';
  end if;
  if r.state='linked_inactive' and r.target_uid=p_target then return r.state; end if;
  if r.state<>'reserved' then raise exception 'Invitation state changed' using errcode='42501'; end if;
  select au.email into u from auth.users au where au.id=p_target and au.is_anonymous is false
    and au.deleted_at is null and (au.banned_until is null or au.banned_until<=pg_catalog.now())
    and au.raw_app_meta_data->>'medicalcare_therapist_id'=r.national_id
    and au.raw_app_meta_data->>'medicalcare_role'=r.requested_role
    and au.raw_app_meta_data->'medicalcare_active'='false'::jsonb
    and au.raw_app_meta_data->>'medicalcare_request_id'=p_request::text;
  if not found or u.email is null or length(btrim(u.email))=0 or length(u.email)>320
     or exists(select 1 from public.profiles p where p.national_id=r.national_id or p.auth_user_id=p_target
       or lower(p.username)=lower(u.email) or lower(p.email)=lower(u.email))
     or exists(select 1 from auth.users au where au.id<>p_target and au.raw_app_meta_data->>'medicalcare_therapist_id'=r.national_id)
     or medicalcare_private.has_clinical_references(r.national_id) then
    raise exception 'Invitation identity requires reconciliation' using errcode='42501';
  end if;
  -- No legacy password is written. Inactive even if email already confirmed.
  insert into public.profiles(national_id,auth_user_id,role,active,full_name,username,email)
    values(r.national_id,p_target,r.requested_role,false,btrim(p_display_name),u.email,u.email);
  update medicalcare_private.account_change_requests set target_uid=p_target,state='linked_inactive',changed_at=pg_catalog.now()
    where request_id=p_request;
  return 'linked_inactive';
end $$;

-- A role change starts by freezing access, never by granting the target role.
-- Conservative policy: only a verified clinical admin can stage role changes.
create function medicalcare_private.stage_account_role_change(p_request uuid,p_target uuid,p_expected text,p_next text)
returns text language plpgsql security definer set search_path=''
as $$
declare a record; r record; t record; actor_uid uuid;
begin
  if p_request is null or p_target is null or p_expected is null or p_next is null
     or p_expected not in ('therapist','admin','system_admin') or p_next not in ('therapist','admin','system_admin')
     or p_expected=p_next then raise exception 'Invalid role change' using errcode='22023'; end if;
  lock table public.profiles in share row exclusive mode;
  select * into a from medicalcare_private.actor(); actor_uid:=auth.uid();
  if actor_uid is null or a.actor_role is distinct from 'admin' or actor_uid=p_target then
    raise exception 'Separate verified clinical administrator required' using errcode='42501';
  end if;
  select * into r from medicalcare_private.account_change_requests where request_id=p_request;
  if found then
    if r.actor_uid=actor_uid and r.action='role_change' and r.target_uid=p_target
       and r.previous_role=p_expected and r.requested_role=p_next then return r.state; end if;
    raise exception 'Account request identifier already used' using errcode='42501';
  end if;
  select p.national_id,p.role,p.active into t from public.profiles p where p.auth_user_id=p_target;
  if not found or t.role is distinct from p_expected or t.active is distinct from true
     or exists(select 1 from medicalcare_private.account_change_requests q where q.completed_at is null and (q.national_id=t.national_id or q.target_uid=p_target))
     or (p_expected='system_admin' and p_next in ('therapist','admin') and medicalcare_private.has_clinical_references(t.national_id)) then
    raise exception 'Role change requires explicit reconciliation' using errcode='42501';
  end if;
  -- As actor is a distinct, currently eligible clinical administrator, this
  -- cannot freeze the last eligible clinical administrator.
  update public.profiles set active=false where auth_user_id=p_target;
  insert into medicalcare_private.account_change_requests(request_id,actor_uid,action,national_id,target_uid,previous_role,requested_role,state)
    values(p_request,actor_uid,'role_change',t.national_id,p_target,p_expected,p_next,'role_staged');
  return 'role_staged';
end $$;

-- Prepare the new role only after the trusted Auth adapter has set the new
-- correlated metadata to inactive and revoked old sessions. No activation.
create function medicalcare_private.prepare_account_role_change(p_request uuid)
returns text language plpgsql security definer set search_path=''
as $$
declare a record; r record; actor_uid uuid;
begin
  if p_request is null then raise exception 'Invalid role request' using errcode='22023'; end if;
  lock table public.profiles in share row exclusive mode;
  select * into a from medicalcare_private.actor(); actor_uid:=auth.uid();
  select * into r from medicalcare_private.account_change_requests where request_id=p_request;
  if not found or actor_uid is null or a.actor_role is distinct from 'admin'
     or r.actor_uid<>actor_uid or r.action<>'role_change' or r.target_uid=actor_uid then
    raise exception 'Verified role change approval required' using errcode='42501';
  end if;
  if r.state in ('role_prepared_inactive','role_activated') then return r.state; end if;
  if r.state<>'role_staged' or not exists(
      select 1 from public.profiles p join auth.users u on u.id=p.auth_user_id
      where p.national_id=r.national_id and p.auth_user_id=r.target_uid and p.role=r.previous_role and p.active is false
        and u.is_anonymous is false and u.email_confirmed_at is not null and u.deleted_at is null
        and (u.banned_until is null or u.banned_until<=pg_catalog.now())
        and u.raw_app_meta_data->>'medicalcare_therapist_id'=r.national_id
        and u.raw_app_meta_data->>'medicalcare_role'=r.requested_role
        and u.raw_app_meta_data->'medicalcare_active'='false'::jsonb
        and u.raw_app_meta_data->>'medicalcare_request_id'=p_request::text)
     or exists(select 1 from auth.sessions s where s.user_id=r.target_uid)
     or (r.previous_role='system_admin' and r.requested_role in ('therapist','admin') and medicalcare_private.has_clinical_references(r.national_id))
    then raise exception 'Auth transition not verified' using errcode='42501'; end if;
  update public.profiles set role=r.requested_role where auth_user_id=r.target_uid;
  update medicalcare_private.account_change_requests set state='role_prepared_inactive',changed_at=pg_catalog.now()
    where request_id=p_request;
  return 'role_prepared_inactive';
end $$;

revoke all on function medicalcare_private.reserve_account_invitation(uuid,text,text),
  medicalcare_private.link_invited_account(uuid,uuid,text),
  medicalcare_private.stage_account_role_change(uuid,uuid,text,text),
  medicalcare_private.prepare_account_role_change(uuid) from public, anon, authenticated;
grant execute on function medicalcare_private.reserve_account_invitation(uuid,text,text),
  medicalcare_private.link_invited_account(uuid,uuid,text),
  medicalcare_private.stage_account_role_change(uuid,uuid,text,text),
  medicalcare_private.prepare_account_role_change(uuid) to medicalcare_account_operator;
commit;
