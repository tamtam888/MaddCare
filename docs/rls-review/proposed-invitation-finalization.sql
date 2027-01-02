-- Synthetic candidate only. No live migration or direct Auth writes.
begin;
do $$
begin
  if current_setting('medicalcare.review_synthetic', true) is distinct from '1' then
    raise exception 'MedicalCare: synthetic review environment required';
  end if;
end $$;

create table medicalcare_private.invitation_activation (
  request_id uuid primary key references medicalcare_private.account_change_requests(request_id),
  actor_uid uuid not null,
  target_uid uuid not null unique,
  proof_at timestamptz not null,
  claimed_at timestamptz not null default pg_catalog.clock_timestamp(),
  activated_at timestamptz
);
alter table medicalcare_private.invitation_activation enable row level security;
revoke all on medicalcare_private.invitation_activation from public,anon,authenticated,medicalcare_account_operator;

-- Keep the existing actor conditions verbatim, plus a session creation
-- barrier for newly activated invitations. Existing accounts are unchanged.
create or replace function medicalcare_private.actor()
returns table(therapist_id text, actor_role text)
language sql stable security definer set search_path=''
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
    and (select auth.jwt()->'app_metadata'->'medicalcare_active') = 'true'::jsonb
    and not exists(select 1 from medicalcare_private.invitation_activation x
      where x.target_uid=u.id and (x.activated_at is null or s.created_at is null or s.created_at<=x.activated_at))
    and not exists(select 1 from medicalcare_private.account_change_requests x
      where x.action='role_change' and x.target_uid=u.id and x.completed_at is not null
        and (s.created_at is null or s.created_at<=x.completed_at));
$$;

-- Shared administrator/request checks for both phases. Not an operator API.
create function medicalcare_private.activation_request(p_request uuid,p_id text,p_role text)
returns medicalcare_private.account_change_requests
language plpgsql security invoker set search_path=''
as $$
declare a record; r medicalcare_private.account_change_requests;
begin
  select * into a from medicalcare_private.actor();
  select * into r from medicalcare_private.account_change_requests where request_id=p_request;
  if not found or auth.uid() is null or r.actor_uid is distinct from auth.uid()
    or a.actor_role is null or a.actor_role not in ('admin','system_admin')
    or (a.actor_role='system_admin' and r.requested_role<>'therapist')
    or r.national_id is distinct from p_id or r.requested_role is distinct from p_role
    or r.target_uid is null or r.target_uid=auth.uid() or r.action<>'invite' or r.state<>'linked_inactive'
    then raise exception 'Verified invitation administrator required' using errcode='42501'; end if;
  return r;
end $$;
revoke all on function medicalcare_private.activation_request(uuid,text,text) from public,anon,authenticated,medicalcare_account_operator;

create function medicalcare_private.claim_invitation_activation(p_request uuid,p_id text,p_role text)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare r medicalcare_private.account_change_requests; x record; d record; p record;
begin
  lock table public.profiles in share row exclusive mode;
  r:=medicalcare_private.activation_request(p_request,p_id,p_role);
  select * into x from medicalcare_private.invitation_activation where request_id=p_request;
  if found then
    if x.activated_at is not null then return jsonb_build_object('state','already_activated'); end if;
    return jsonb_build_object('state','reconciliation_required');
  end if;
  if medicalcare_private.inspect_invitation_activation(p_request,p_id,p_role)<>'ready_for_review'
    then raise exception 'Invitation not ready' using errcode='42501'; end if;
  select * into p from medicalcare_private.invitation_password_proof where request_id=p_request;
  select * into d from medicalcare_private.invitation_dispatch where request_id=p_request;
  insert into medicalcare_private.invitation_activation(request_id,actor_uid,target_uid,proof_at)
    values(p_request,auth.uid(),r.target_uid,p.verified_at);
  -- UID/email are returned only to the private trusted server adapter.
  return jsonb_build_object('state','activation_claimed','uid',r.target_uid,'email',d.email);
end $$;

create function medicalcare_private.finish_invitation_activation(p_request uuid,p_id text,p_role text)
returns text language plpgsql security definer set search_path=''
as $$
declare r medicalcare_private.account_change_requests; x record; v record; cutoff timestamptz;
begin
  lock table public.profiles in share row exclusive mode;
  r:=medicalcare_private.activation_request(p_request,p_id,p_role);
  select * into x from medicalcare_private.invitation_activation where request_id=p_request;
  if not found or x.actor_uid is distinct from auth.uid() or x.target_uid is distinct from r.target_uid
    or x.activated_at is not null or x.claimed_at<pg_catalog.now()-interval '10 minutes'
    then raise exception 'Activation requires reconciliation' using errcode='42501'; end if;
  -- Synthetic locking strategy must be rehearsed against real provider and
  -- concurrently active clinical writes before this can become a migration.
  perform 1 from auth.users where id in (r.target_uid,auth.uid()) order by id for share;
  lock table public.mc_patients,public.mc_intakes in share mode;
  r:=medicalcare_private.activation_request(p_request,p_id,p_role);
  select * into v from medicalcare_private.invitation_review_target(p_request,true);
  if not found or v.confirmed_at is null
    or not exists(select 1 from medicalcare_private.invitation_password_proof p
      where p.request_id=p_request and p.target_uid=r.target_uid and p.verified_at=x.proof_at
        and p.verified_at>=date_trunc('second',v.confirmed_at)
        and p.verified_at>pg_catalog.now()-interval '24 hours'
        and exists(select 1 from auth.users u where u.id=r.target_uid and nullif(u.encrypted_password,'') is not null
          and pg_catalog.sha256(pg_catalog.convert_to(u.encrypted_password,'UTF8'))=p.credential_fingerprint))
    or exists(select 1 from auth.sessions s where s.user_id=r.target_uid)
    then raise exception 'Activation requires reconciliation' using errcode='42501'; end if;
  cutoff:=pg_catalog.clock_timestamp();
  update medicalcare_private.invitation_activation set activated_at=cutoff where request_id=p_request;
  update medicalcare_private.account_change_requests set completed_at=cutoff,changed_at=cutoff where request_id=p_request;
  update public.profiles set active=true where auth_user_id=r.target_uid and active is false;
  if not found then raise exception 'Activation requires reconciliation' using errcode='42501'; end if;
  return 'activated';
end $$;
revoke all on function medicalcare_private.claim_invitation_activation(uuid,text,text),medicalcare_private.finish_invitation_activation(uuid,text,text) from public,anon,authenticated;
grant execute on function medicalcare_private.claim_invitation_activation(uuid,text,text),medicalcare_private.finish_invitation_activation(uuid,text,text) to medicalcare_account_operator;
-- Recover the pending request from the existing directory after reload.
-- Never returns email, Auth UID, proof details or another admin's request.
create function medicalcare_private.review_directory_invitation(p_id text,p_role text)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare a record; r medicalcare_private.account_change_requests; x record; v_state text;
begin
  lock table public.profiles in share row exclusive mode;
  select * into a from medicalcare_private.actor();
  if auth.uid() is null or a.actor_role is null or a.actor_role not in ('admin','system_admin')
    or p_id is null or p_id !~ '^[0-9]{9}$' or p_role is null or p_role not in ('therapist','admin','system_admin')
    or (a.actor_role='system_admin' and p_role<>'therapist') or a.therapist_id=p_id
    then raise exception 'Verified invitation administrator required' using errcode='42501'; end if;
  select * into r from medicalcare_private.account_change_requests where national_id=p_id and action='invite'
    and requested_role=p_role and actor_uid=auth.uid() and state='linked_inactive';
  if not found or not exists(select 1 from public.profiles p where p.auth_user_id=r.target_uid
    and p.national_id=p_id and p.role=p_role and p.active is false) then
    return jsonb_build_object('state','not_eligible');
  end if;
  r:=medicalcare_private.activation_request(r.request_id,p_id,p_role);
  select * into x from medicalcare_private.invitation_activation where request_id=r.request_id;
  if found then
    if x.activated_at is not null then return jsonb_build_object('state','not_eligible'); end if;
    return jsonb_build_object('state','reconciliation_required','requestId',r.request_id);
  end if;
  v_state:=medicalcare_private.inspect_invitation_activation(r.request_id,p_id,p_role);
  return jsonb_build_object('state',v_state,'requestId',r.request_id);
end $$;
revoke all on function medicalcare_private.review_directory_invitation(text,text) from public,anon,authenticated;
grant execute on function medicalcare_private.review_directory_invitation(text,text) to medicalcare_account_operator;
commit;
