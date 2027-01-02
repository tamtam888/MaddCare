-- REVIEW ONLY. Load after the three existing synthetic account/RLS proposals.
begin;
do $$
begin
  if current_setting('medicalcare.review_synthetic', true) is distinct from '1' then
    raise exception 'MedicalCare: synthetic review environment required';
  end if;
end $$;

-- For the private server transport only. Resolve a linked Auth UID under the
-- same profile lock/transaction as the subsequent operation. The target
-- profile must agree with the explicit expected role; a caller cannot submit
-- an arbitrary auth UID or use this function from a browser.
create function medicalcare_private.resolve_account_admin_target(p_id text,p_expected_role text)
returns uuid language plpgsql security definer set search_path=''
as $$
declare a record; v_target uuid;
begin
  if p_id is null or p_id !~ '^[0-9]{9}$' or p_expected_role is null
     or p_expected_role not in ('therapist','admin','system_admin') then
    raise exception 'Invalid directory target' using errcode='22023';
  end if;
  lock table public.profiles in share row exclusive mode;
  select * into a from medicalcare_private.actor();
  if auth.uid() is null or a.actor_role is null or a.actor_role not in ('admin','system_admin')
     or (a.actor_role='system_admin' and p_expected_role<>'therapist') then
    raise exception 'Verified administrator required' using errcode='42501';
  end if;
  select p.auth_user_id into v_target from public.profiles p where p.national_id=p_id and p.role=p_expected_role;
  if not found or v_target is null or auth.uid()=v_target then
    raise exception 'Directory target not eligible' using errcode='42501';
  end if;
  -- Include inactive linked profiles for idempotent retries of deactivation
  -- or staged role changes; the mutation itself revalidates eligibility.
  return v_target;
end $$;
revoke all on function medicalcare_private.resolve_account_admin_target(text,text) from public,anon,authenticated;
grant execute on function medicalcare_private.resolve_account_admin_target(text,text) to medicalcare_account_operator;
commit;
