-- REVIEW ONLY. Requires all preceding synthetic account/RLS proposals.
begin;
do $$
begin
  if current_setting('medicalcare.review_synthetic', true) is distinct from '1' then
    raise exception 'MedicalCare: synthetic review environment required';
  end if;
end $$;

-- Durable single-dispatch guard for the non-transactional Auth invitation.
-- Contains contact details; private, no browser/operator direct access.
create table medicalcare_private.invitation_dispatch (
  request_id uuid primary key references medicalcare_private.account_change_requests(request_id),
  email text not null unique,
  display_name text not null,
  provider_uid uuid unique,
  state text not null check (state in ('claimed','provider_recorded','linked_inactive')),
  started_at timestamptz not null default pg_catalog.clock_timestamp(),
  check ((state='claimed')=(provider_uid is null))
);
alter table medicalcare_private.invitation_dispatch enable row level security;
revoke all on medicalcare_private.invitation_dispatch from public,anon,authenticated,medicalcare_account_operator;

create function medicalcare_private.claim_invitation_dispatch(p_request uuid,p_email text,p_name text)
returns text language plpgsql security definer set search_path=''
as $$
declare a record; r record; d record; v_email text; v_name text;
begin
  v_email:=lower(btrim(p_email)); v_name:=btrim(p_name);
  if p_request is null or v_email is null or length(v_email)>254 or v_email !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$'
     or v_name is null or length(v_name) not between 1 and 120 then
    raise exception 'Invalid invitation contact' using errcode='22023';
  end if;
  lock table public.profiles in share row exclusive mode;
  select * into a from medicalcare_private.actor();
  select * into r from medicalcare_private.account_change_requests where request_id=p_request;
  if not found or auth.uid() is null or r.actor_uid<>auth.uid() or a.actor_role is null
    or a.actor_role not in ('admin','system_admin') or r.action<>'invite'
    or (a.actor_role='system_admin' and r.requested_role<>'therapist') then
    raise exception 'Verified invitation approval required' using errcode='42501';
  end if;
  select * into d from medicalcare_private.invitation_dispatch where request_id=p_request;
  if found then
    if d.email<>v_email or d.display_name<>v_name then raise exception 'Invitation request changed' using errcode='42501'; end if;
    if d.state='linked_inactive' and r.state='linked_inactive' then return 'linked_inactive'; end if;
    -- Never resend an invitation when delivery or a subsequent step is uncertain.
    return 'reconciliation_required';
  end if;
  if r.state<>'reserved' or exists(select 1 from auth.users u where lower(u.email)=v_email)
    or exists(select 1 from public.profiles p where lower(p.email)=v_email or lower(p.username)=v_email)
    or exists(select 1 from medicalcare_private.invitation_dispatch i where i.email=v_email)
    or medicalcare_private.has_clinical_references(r.national_id) then
    raise exception 'Invitation target requires reconciliation' using errcode='42501';
  end if;
  insert into medicalcare_private.invitation_dispatch(request_id,email,display_name,state)
    values(p_request,v_email,v_name,'claimed');
  return 'dispatch_claimed';
end $$;

-- The target UID comes only from the trusted provider response, never a
-- browser input or a lookup by email. Verify new unconfirmed invitation
-- evidence and reject previously existing identities. Real provider precision
-- and externally concurrent signups require verification before live rollout.
create function medicalcare_private.record_invitation_provider(p_request uuid,p_target uuid)
returns text language plpgsql security definer set search_path=''
as $$
declare a record; r record; d record;
begin
  lock table public.profiles in share row exclusive mode;
  select * into a from medicalcare_private.actor();
  select * into r from medicalcare_private.account_change_requests where request_id=p_request;
  select * into d from medicalcare_private.invitation_dispatch where request_id=p_request;
  if not found or r.actor_uid is distinct from auth.uid() or a.actor_role is null
    or a.actor_role not in ('admin','system_admin') or r.action<>'invite'
    or (a.actor_role='system_admin' and r.requested_role<>'therapist')
    or r.state<>'reserved' or d.state<>'claimed' or p_target is null or p_target=auth.uid()
    or not exists(select 1 from auth.users u where u.id=p_target and lower(u.email)=d.email
      and u.is_anonymous is false and u.deleted_at is null and u.email_confirmed_at is null
      and (u.banned_until is null or u.banned_until<=pg_catalog.now())
      and u.created_at>=d.started_at and u.invited_at>=d.started_at
      and not (coalesce(u.raw_app_meta_data,'{}'::jsonb) ?| array['medicalcare_therapist_id','medicalcare_role','medicalcare_active','medicalcare_request_id']))
    or exists(select 1 from public.profiles p where p.auth_user_id=p_target)
    then raise exception 'Provider identity not verified' using errcode='42501'; end if;
  update medicalcare_private.invitation_dispatch set provider_uid=p_target,state='provider_recorded' where request_id=p_request;
  return 'provider_recorded';
end $$;

create function medicalcare_private.finish_invitation_dispatch(p_request uuid)
returns text language plpgsql security definer set search_path=''
as $$
declare a record; r record; d record; v_state text;
begin
  lock table public.profiles in share row exclusive mode;
  select * into a from medicalcare_private.actor();
  select * into r from medicalcare_private.account_change_requests where request_id=p_request;
  select * into d from medicalcare_private.invitation_dispatch where request_id=p_request;
  if not found or r.actor_uid is distinct from auth.uid() or a.actor_role is null
    or a.actor_role not in ('admin','system_admin') or r.action<>'invite'
    or (a.actor_role='system_admin' and r.requested_role<>'therapist')
    or d.state<>'provider_recorded' or r.state<>'reserved'
    or not exists(select 1 from auth.users u where u.id=d.provider_uid and lower(u.email)=d.email)
    then raise exception 'Provider invitation not verified' using errcode='42501'; end if;
  v_state:=medicalcare_private.link_invited_account(p_request,d.provider_uid,d.display_name);
  if v_state<>'linked_inactive' then raise exception 'Invalid link state' using errcode='42501'; end if;
  update medicalcare_private.invitation_dispatch set state='linked_inactive' where request_id=p_request;
  return 'linked_inactive';
end $$;

revoke all on function medicalcare_private.claim_invitation_dispatch(uuid,text,text),
 medicalcare_private.record_invitation_provider(uuid,uuid),
 medicalcare_private.finish_invitation_dispatch(uuid) from public,anon,authenticated;
grant execute on function medicalcare_private.claim_invitation_dispatch(uuid,text,text),
 medicalcare_private.record_invitation_provider(uuid,uuid),
 medicalcare_private.finish_invitation_dispatch(uuid) to medicalcare_account_operator;
-- The server must use the guarded finish function; the earlier direct link
-- operation is no longer granted to the operator in this extended proposal.
revoke execute on function medicalcare_private.link_invited_account(uuid,uuid,text) from medicalcare_account_operator;
commit;
