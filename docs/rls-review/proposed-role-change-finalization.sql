-- Synthetic review only; no Auth mutation, no live migration.
begin;
do $$
begin
  if current_setting('medicalcare.review_synthetic',true) is distinct from '1'
    then raise exception 'MedicalCare: synthetic review environment required'; end if;
end $$;

-- Persist the fact of a separately approved recovery without replacing the original claim.
alter table medicalcare_private.account_change_requests add column recovery_completed_at timestamptz;

-- A durable one-time claim for the provider's pending-role update.
-- Freeze the profile via stage_account_role_change first, in the same
-- transaction. Only the trusted adapter receives UID/email.
create function medicalcare_private.claim_role_change_preparation(p_request uuid,p_id text,p_expected text,p_next text)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare a record; r medicalcare_private.account_change_requests; e text;
begin
  lock table public.profiles in share row exclusive mode;
  select * into a from medicalcare_private.actor();
  select * into r from medicalcare_private.account_change_requests where request_id=p_request;
  if not found or auth.uid() is null or a.actor_role is distinct from 'admin'
    or r.actor_uid is distinct from auth.uid() or r.target_uid is null or r.target_uid=auth.uid()
    or r.action<>'role_change' or r.national_id is distinct from p_id
    or r.previous_role is distinct from p_expected or r.requested_role is distinct from p_next
    then raise exception 'Verified role change administrator required' using errcode='42501'; end if;
  if r.completed_at is not null then return jsonb_build_object('state','already_role_changed'); end if;
  if r.preparation_claimed_at is not null or r.state<>'role_staged'
    then return jsonb_build_object('state','reconciliation_required'); end if;
  select u.email into e from auth.users u join public.profiles p on p.auth_user_id=u.id
    where u.id=r.target_uid and p.national_id=r.national_id and p.role=r.previous_role and p.active is false
      and u.is_anonymous is false and u.email_confirmed_at is not null and u.deleted_at is null
      and (u.banned_until is null or u.banned_until<=pg_catalog.now())
      and u.raw_app_meta_data->>'medicalcare_therapist_id'=r.national_id
      and u.raw_app_meta_data->>'medicalcare_role'=r.previous_role
      and u.raw_app_meta_data->'medicalcare_active'='true'::jsonb
      and not exists(select 1 from auth.users x where x.id<>u.id and x.raw_app_meta_data->>'medicalcare_therapist_id'=r.national_id);
  if e is null or length(e) not between 1 and 254 then raise exception 'Role change requires reconciliation' using errcode='42501'; end if;
  update medicalcare_private.account_change_requests set preparation_claimed_at=pg_catalog.clock_timestamp(),changed_at=pg_catalog.clock_timestamp() where request_id=p_request;
  return jsonb_build_object('state','role_preparation_claimed','uid',r.target_uid,'email',e);
end $$;
revoke all on function medicalcare_private.claim_role_change_preparation(uuid,text,text,text) from public,anon,authenticated;
grant execute on function medicalcare_private.claim_role_change_preparation(uuid,text,text,text) to medicalcare_account_operator;

-- A single eligibility gate for both phases. Restrict to the same verified
-- clinical admin, exact request, directory ID and requested role.
create function medicalcare_private.role_activation_request(p_request uuid,p_id text,p_role text)
returns medicalcare_private.account_change_requests
language plpgsql security invoker set search_path=''
as $$
declare a record; r medicalcare_private.account_change_requests;
begin
  select * into a from medicalcare_private.actor();
  select * into r from medicalcare_private.account_change_requests where request_id=p_request;
  if not found or auth.uid() is null or a.actor_role is distinct from 'admin'
    or r.actor_uid is distinct from auth.uid() or r.target_uid is null or r.target_uid=auth.uid()
    or r.action<>'role_change' or r.national_id is distinct from p_id or r.requested_role is distinct from p_role
    or r.state not in ('role_prepared_inactive','role_activated')
    then raise exception 'Verified role change administrator required' using errcode='42501'; end if;
  return r;
end $$;
revoke all on function medicalcare_private.role_activation_request(uuid,text,text) from public,anon,authenticated,medicalcare_account_operator;

-- No ownership changes: a former clinical account's records stay intact.
-- A previously nonclinical identity with clinical references needs explicit
-- reconciliation rather than automatic inheritance of patient data.
create function medicalcare_private.role_activation_target(p_request uuid,p_active boolean,p_allow_staged boolean default false,p_require_no_sessions boolean default true)
returns text language sql stable security invoker set search_path=''
as $$
  select u.email from medicalcare_private.account_change_requests r
  join public.profiles p on p.auth_user_id=r.target_uid and p.national_id=r.national_id
  join auth.users u on u.id=r.target_uid
  where r.request_id=p_request and r.action='role_change' and (r.state='role_prepared_inactive' or (p_allow_staged and r.state='role_staged'))
    and r.completed_at is null and p.active is false
    and p.role=case when r.state='role_staged' then r.previous_role else r.requested_role end
    and u.is_anonymous is false and u.email_confirmed_at is not null and u.deleted_at is null
    and (u.banned_until is null or u.banned_until<=pg_catalog.now())
    and u.email is not null and length(u.email) between 1 and 254
    and u.raw_app_meta_data->>'medicalcare_therapist_id'=r.national_id
    and u.raw_app_meta_data->>'medicalcare_role'=r.requested_role
    and u.raw_app_meta_data->'medicalcare_active'=to_jsonb(p_active)
    and u.raw_app_meta_data->>'medicalcare_request_id'=r.request_id::text
    and (not p_require_no_sessions or not exists(select 1 from auth.sessions s where s.user_id=r.target_uid))
    and not exists(select 1 from auth.users x where x.id<>u.id and x.raw_app_meta_data->>'medicalcare_therapist_id'=r.national_id)
    and not (r.previous_role='system_admin' and r.requested_role in ('therapist','admin')
      and medicalcare_private.has_clinical_references(r.national_id));
$$;
revoke all on function medicalcare_private.role_activation_target(uuid,boolean,boolean,boolean) from public,anon,authenticated,medicalcare_account_operator;

-- Verify the pending target's own fresh password session before the isolated
-- client requests provider-wide signout. This neither changes Auth nor grants
-- access. An absent session count is still checked independently at activation.
create function medicalcare_private.authorize_role_change_signout()
returns text language plpgsql security definer set search_path=''
as $$
declare r medicalcare_private.account_change_requests; c jsonb; proof_at timestamptz;
begin
  lock table public.profiles in share row exclusive mode;
  c:=auth.jwt();
  select * into r from medicalcare_private.account_change_requests
    where target_uid=auth.uid() and request_id::text=c->'app_metadata'->>'medicalcare_request_id'
      and action='role_change' and state in ('role_staged','role_prepared_inactive')
      and completed_at is null and preparation_claimed_at is not null
      and ((activation_claimed_at is null and c->'app_metadata'->'medicalcare_active'='false'::jsonb)
        or (state='role_prepared_inactive' and activation_claimed_at is not null and c->'app_metadata'->'medicalcare_active'='true'::jsonb));
  if not found or auth.uid() is null
    or c->'app_metadata'->>'medicalcare_therapist_id' is distinct from r.national_id
    or c->'app_metadata'->>'medicalcare_role' is distinct from r.requested_role
    or jsonb_typeof(c->'password_verified_at') is distinct from 'number'
    or c->>'password_verified_at' !~ '^[0-9]{1,12}$'
    or medicalcare_private.role_activation_target(r.request_id,r.activation_claimed_at is not null,true,false) is null
    then raise exception 'Verified pending role change required' using errcode='42501'; end if;
  proof_at:=pg_catalog.to_timestamp((c->>'password_verified_at')::double precision);
  if proof_at<date_trunc('second',r.preparation_claimed_at)
    or proof_at>pg_catalog.now() or proof_at<pg_catalog.now()-interval '10 minutes'
    or not exists(select 1 from auth.sessions s where s.user_id=r.target_uid and s.id::text=c->>'session_id'
      and s.created_at>=r.preparation_claimed_at and (s.not_after is null or s.not_after>pg_catalog.now()))
    then raise exception 'Verified fresh session required' using errcode='42501'; end if;
  return 'role_signout_verified';
end $$;
revoke all on function medicalcare_private.authorize_role_change_signout() from public,anon,authenticated;
grant execute on function medicalcare_private.authorize_role_change_signout() to medicalcare_account_operator;

-- Read-only directory recovery: only the original eligible clinical admin
-- sees the pending request and roles, never the Auth identity or credentials.
-- A readiness observation is not permission to activate.
create function medicalcare_private.review_directory_role_change(p_id text,p_current text)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare a record; r medicalcare_private.account_change_requests; v_state text;
begin
  lock table public.profiles in share row exclusive mode;
  select * into a from medicalcare_private.actor();
  if auth.uid() is null or a.actor_role is distinct from 'admin' or a.therapist_id=p_id
    or p_id is null or p_id !~ '^[0-9]{9}$' or p_current is null or p_current not in ('therapist','admin','system_admin')
    then raise exception 'Verified role change administrator required' using errcode='42501'; end if;
  select * into r from medicalcare_private.account_change_requests where national_id=p_id and action='role_change'
    and actor_uid=auth.uid() and completed_at is null;
  if not found or not exists(select 1 from public.profiles p where p.national_id=p_id and p.auth_user_id=r.target_uid
    and p.active is false and p.role=p_current and p.role=case when r.state='role_staged' then r.previous_role else r.requested_role end)
    then return jsonb_build_object('state','not_eligible'); end if;
  if r.preparation_claimed_at is not null and r.activation_claimed_at is not null
    and medicalcare_private.role_activation_target(r.request_id,true,false,false) is not null
    then
      if exists(select 1 from auth.sessions s where s.user_id=r.target_uid)
        then v_state:='awaiting_recovery_signout';
      else v_state:='ready_for_recovery'; end if;
  elsif r.preparation_claimed_at is null or r.activation_claimed_at is not null
    or medicalcare_private.role_activation_target(r.request_id,false,true,false) is null
    then v_state:='reconciliation_required';
  elsif exists(select 1 from auth.sessions s where s.user_id=r.target_uid)
    then v_state:='awaiting_session_revocation';
  else v_state:='ready_for_review'; end if;
  return jsonb_build_object('state',v_state,'requestId',r.request_id,'previousRole',r.previous_role,'requestedRole',r.requested_role);
end $$;
revoke all on function medicalcare_private.review_directory_role_change(text,text) from public,anon,authenticated;
grant execute on function medicalcare_private.review_directory_role_change(text,text) to medicalcare_account_operator;

-- Commit a claim before asking the trusted provider to make metadata active.
-- No direct activation or provider mutation in SQL.
create function medicalcare_private.claim_role_change_activation(p_request uuid,p_id text,p_role text)
returns jsonb language plpgsql security definer set search_path=''
as $$
declare r medicalcare_private.account_change_requests; e text;
begin
  lock table public.profiles in share row exclusive mode;
  r:=medicalcare_private.role_activation_request(p_request,p_id,p_role);
  if r.completed_at is not null then return jsonb_build_object('state','already_role_changed'); end if;
  if r.activation_claimed_at is not null then return jsonb_build_object('state','reconciliation_required'); end if;
  e:=medicalcare_private.role_activation_target(p_request,false);
  if e is null then raise exception 'Role change not ready' using errcode='42501'; end if;
  update medicalcare_private.account_change_requests set activation_claimed_at=pg_catalog.clock_timestamp(),changed_at=pg_catalog.clock_timestamp() where request_id=p_request;
  return jsonb_build_object('state','role_activation_claimed','uid',r.target_uid,'email',e);
end $$;

create function medicalcare_private.complete_role_change_activation(p_request uuid,p_id text,p_role text,p_recovery boolean)
returns text language plpgsql security definer set search_path=''
as $$
declare r medicalcare_private.account_change_requests; cutoff timestamptz;
begin
  lock table public.profiles in share row exclusive mode;
  r:=medicalcare_private.role_activation_request(p_request,p_id,p_role);
  if p_recovery and r.completed_at is not null then return 'already_role_changed'; end if;
  if r.completed_at is not null or r.activation_claimed_at is null
    or (p_recovery and r.preparation_claimed_at is null)
    or (not p_recovery and r.activation_claimed_at<pg_catalog.now()-interval '10 minutes')
    then raise exception 'Role change requires reconciliation' using errcode='42501'; end if;
  perform 1 from auth.users where id in (r.target_uid,auth.uid()) order by id for share;
  lock table public.mc_patients,public.mc_intakes in share mode;
  r:=medicalcare_private.role_activation_request(p_request,p_id,p_role);
  if medicalcare_private.role_activation_target(p_request,true) is null
    then raise exception 'Role change requires reconciliation' using errcode='42501'; end if;
  cutoff:=pg_catalog.clock_timestamp();
  update medicalcare_private.account_change_requests set state='role_activated',completed_at=cutoff,changed_at=cutoff,
    recovery_completed_at=case when p_recovery then cutoff else recovery_completed_at end where request_id=p_request;
  update public.profiles set active=true where auth_user_id=r.target_uid and active is false;
  if not found then raise exception 'Role change requires reconciliation' using errcode='42501'; end if;
  return 'role_activated';
end $$;
-- Keep the existing normal completion gate and add a separate, explicitly
-- approved recovery that only completes an already-applied provider operation.
-- No new Auth write, no claim reset, no change to ownership or requested role.
revoke all on function medicalcare_private.complete_role_change_activation(uuid,text,text,boolean) from public,anon,authenticated,medicalcare_account_operator;
create function medicalcare_private.finish_role_change_activation(p_request uuid,p_id text,p_role text)
returns text language sql security definer set search_path=''
as $$ select medicalcare_private.complete_role_change_activation(p_request,p_id,p_role,false); $$;
create function medicalcare_private.recover_role_change_activation(p_request uuid,p_id text,p_role text)
returns text language sql security definer set search_path=''
as $$ select medicalcare_private.complete_role_change_activation(p_request,p_id,p_role,true); $$;
revoke all on function medicalcare_private.claim_role_change_activation(uuid,text,text),medicalcare_private.finish_role_change_activation(uuid,text,text),medicalcare_private.recover_role_change_activation(uuid,text,text) from public,anon,authenticated;
grant execute on function medicalcare_private.recover_role_change_activation(uuid,text,text) to medicalcare_account_operator;
grant execute on function medicalcare_private.claim_role_change_activation(uuid,text,text),medicalcare_private.finish_role_change_activation(uuid,text,text) to medicalcare_account_operator;
commit;
