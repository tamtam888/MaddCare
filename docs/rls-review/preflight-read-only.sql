-- Read-only aggregate readiness check. No personal identifiers, passwords,
-- patient JSON, account email, or record contents are returned.
select
  (select count(*) from auth.users) as auth_accounts,
  (select count(*) from auth.users where email_confirmed_at is not null and is_anonymous is false and deleted_at is null) as confirmed_accounts,
  (select count(*) from public.profiles) as profile_count,
  (select count(*) from public.profiles where active is true) as active_profile_count,
  (select count(*) from public.mc_patients) as patient_count,
  (select count(*) from public.mc_intakes) as intake_count,
  (select count(*) from public.mc_patients p where p.therapist_id is null) as missing_owner,
  (select count(*) from public.mc_patients p where p.therapist_id is not null and not exists (
    select 1 from public.profiles t where t.national_id=p.therapist_id)) as unknown_owner,
  (select count(*) from public.mc_patients p where coalesce(cardinality(p.allowed_therapists),0)>0 and not exists (
    select 1 from public.profiles t where t.national_id=p.therapist_id and t.role in ('therapist','admin'))) as unassigned_with_share,
  (select count(*) from public.mc_patients p where jsonb_typeof(p.data) is distinct from 'object'
    or p.data->>'idNumber' is distinct from p.id_number
    or p.data->>'therapistId' is distinct from p.therapist_id
    or coalesce(p.data->'allowedTherapists','[]'::jsonb) is distinct from to_jsonb(coalesce(p.allowed_therapists,'{}'::text[]))) as patient_json_mismatches,
  (select count(*) from public.mc_intakes i where not exists (select 1 from public.mc_patients p where p.id_number=i.patient_id)) as intake_missing_patient,
  (select count(*) from public.mc_intakes i where not exists (select 1 from public.profiles t where t.national_id=i.therapist_id)) as intake_missing_profile;
