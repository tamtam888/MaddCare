-- Synthetically reviewed readiness only. Never activates an account.
begin;
do $$
begin
  if current_setting('medicalcare.review_synthetic', true) is distinct from '1' then
    raise exception 'MedicalCare: synthetic review environment required';
  end if;
end $$;

create table medicalcare_private.invitation_password_proof (
  request_id uuid primary key references medicalcare_private.account_change_requests(request_id),
  target_uid uuid not null,
  session_id uuid not null,
  verified_at timestamptz not null,
  credential_fingerprint bytea not null
);
alter table medicalcare_private.invitation_password_proof enable row level security;
revoke all on medicalcare_private.invitation_password_proof from public,anon,authenticated,medicalcare_account_operator;

-- Shared live identity check, private only. No password hashes or clinical data
-- are retrieved. The operator supplies only claims verified at the Auth API.
create function medicalcare_private.invitation_review_target(p_request uuid,p_active boolean default false)
returns table(target_uid uuid, confirmed_at timestamptz)
language sql stable security invoker set search_path=''
as $$
  select u.id,u.email_confirmed_at
  from medicalcare_private.account_change_requests r
  join medicalcare_private.invitation_dispatch d on d.request_id=r.request_id
  join public.profiles p on p.auth_user_id=r.target_uid and p.national_id=r.national_id
  join auth.users u on u.id=r.target_uid
  where r.request_id=p_request and r.action='invite' and r.state='linked_inactive'
    and d.state='linked_inactive' and d.provider_uid=r.target_uid
    and p.active is false and p.role=r.requested_role
    and lower(p.email)=d.email and lower(u.email)=d.email
    and u.is_anonymous is false and u.deleted_at is null
    and (u.banned_until is null or u.banned_until<=pg_catalog.now())
    and u.raw_app_meta_data->>'medicalcare_therapist_id'=r.national_id
    and u.raw_app_meta_data->>'medicalcare_role'=r.requested_role
    and u.raw_app_meta_data->'medicalcare_active'=to_jsonb(p_active)
    and u.raw_app_meta_data->>'medicalcare_request_id'=r.request_id::text
    and not exists(select 1 from auth.users x where x.id<>u.id and x.raw_app_meta_data->>'medicalcare_therapist_id'=r.national_id)
    and not medicalcare_private.has_clinical_references(r.national_id);
$$;
revoke all on function medicalcare_private.invitation_review_target(uuid,boolean) from public,anon,authenticated,medicalcare_account_operator;

create function medicalcare_private.record_invitation_password_proof()
returns text language plpgsql security definer set search_path=''
as $$
declare r record; v record; s record; c jsonb; proof_at timestamptz; fingerprint bytea;
begin
  lock table public.profiles in share row exclusive mode;
  c:=auth.jwt();
  select * into r from medicalcare_private.account_change_requests
    where target_uid=auth.uid() and request_id::text=c->'app_metadata'->>'medicalcare_request_id';
  if not found or c->'app_metadata'->>'medicalcare_therapist_id' is distinct from r.national_id
    or c->'app_metadata'->>'medicalcare_role' is distinct from r.requested_role
    or c->'app_metadata'->'medicalcare_active' is distinct from 'false'::jsonb
    or jsonb_typeof(c->'password_verified_at') is distinct from 'number'
    or c->>'password_verified_at' !~ '^[0-9]{1,12}$'
    then raise exception 'Verified password login required' using errcode='42501'; end if;
  proof_at:=pg_catalog.to_timestamp((c->>'password_verified_at')::double precision);
  select * into v from medicalcare_private.invitation_review_target(r.request_id);
  if not found or v.confirmed_at is null or proof_at<date_trunc('second',v.confirmed_at)
    or proof_at>pg_catalog.now() or proof_at<pg_catalog.now()-interval '10 minutes'
    then raise exception 'Verified password login required' using errcode='42501'; end if;
  select id into s from auth.sessions where user_id=r.target_uid and id::text=c->>'session_id'
    and (not_after is null or not_after>pg_catalog.now());
  if not found then raise exception 'Verified session required' using errcode='42501'; end if;
  -- Compare only a private digest of the stored provider password hash.
  -- Neither the provider hash nor digest is ever returned or logged.
  select pg_catalog.sha256(pg_catalog.convert_to(u.encrypted_password,'UTF8')) into fingerprint
    from auth.users u where u.id=r.target_uid and nullif(u.encrypted_password,'') is not null;
  if fingerprint is null then raise exception 'Verified password required' using errcode='42501'; end if;
  insert into medicalcare_private.invitation_password_proof(request_id,target_uid,session_id,verified_at,credential_fingerprint)
    values(r.request_id,r.target_uid,s.id,proof_at,fingerprint)
    on conflict(request_id) do update set session_id=excluded.session_id,verified_at=excluded.verified_at,credential_fingerprint=excluded.credential_fingerprint
      where invitation_password_proof.target_uid=excluded.target_uid
        and invitation_password_proof.verified_at<excluded.verified_at;
  return 'password_proof_recorded';
end $$;

create function medicalcare_private.inspect_invitation_activation(p_request uuid,p_id text,p_role text)
returns text language plpgsql security definer set search_path=''
as $$
declare a record; r record; v record;
begin
  lock table public.profiles in share row exclusive mode;
  select * into a from medicalcare_private.actor();
  select * into r from medicalcare_private.account_change_requests where request_id=p_request;
  if not found or auth.uid() is null or r.actor_uid is distinct from auth.uid()
    or a.actor_role is null or a.actor_role not in ('admin','system_admin')
    or (a.actor_role='system_admin' and r.requested_role<>'therapist')
    or r.national_id is distinct from p_id or r.requested_role is distinct from p_role
    or r.target_uid=auth.uid()
    then raise exception 'Verified invitation administrator required' using errcode='42501'; end if;
  select * into v from medicalcare_private.invitation_review_target(p_request);
  if not found then raise exception 'Invitation requires reconciliation' using errcode='42501'; end if;
  if v.confirmed_at is null then return 'awaiting_confirmation'; end if;
  if not exists(select 1 from medicalcare_private.invitation_password_proof p
    where p.request_id=p_request and p.target_uid=v.target_uid
      and p.verified_at>=date_trunc('second',v.confirmed_at)
      and p.verified_at>pg_catalog.now()-interval '24 hours'
      and exists(select 1 from auth.users u where u.id=v.target_uid and nullif(u.encrypted_password,'') is not null
        and pg_catalog.sha256(pg_catalog.convert_to(u.encrypted_password,'UTF8'))=p.credential_fingerprint))
    then return 'awaiting_password_proof'; end if;
  if exists(select 1 from auth.sessions s where s.user_id=v.target_uid) then return 'awaiting_session_revocation'; end if;
  -- Observation ONLY, not a grant or an activation authorization. Revalidate
  -- atomically at future finalization including provider/integration checks.
  return 'ready_for_review';
end $$;
revoke all on function medicalcare_private.record_invitation_password_proof(),medicalcare_private.inspect_invitation_activation(uuid,text,text) from public,anon,authenticated;
grant execute on function medicalcare_private.record_invitation_password_proof(),medicalcare_private.inspect_invitation_activation(uuid,text,text) to medicalcare_account_operator;
commit;
