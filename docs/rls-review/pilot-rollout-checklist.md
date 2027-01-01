# Existing synthetic pilot - backup and authorization rollout checklist

Scope: the existing **medicalcare-pilot** Supabase project, project reference
`izuowmxsmpaxodookqib`, and the existing RLS review branch. No new hosted
project, paid plan, main branch, portfolio demo or deployment is required for
preparation. No live database changes have been approved here.

## 1. Preflight (read-only)

Inventory on 2026-12-27: 11 patient rows, 11 profiles, 2 intake rows,
0 Auth users, 0 Storage buckets and 0 Storage objects. Seven patient rows
have no valid owner (six null, one unmatched). No patient JSON identity
mismatches or orphaned intake links were reported. Recheck immediately before
the backup; these are counts, not a backup or evidence of current security.
Use `preflight-read-only.sql` for aggregate checks and
`preflight-access-read-only.sql` to distinguish RLS enablement from actual
browser grants, legacy policies, password-column access, RPC execution and
Auth mapping. Check all exposed schemas,
grants, policies, RPCs, storage, extensions, settings and integrations.

## 2. Private backup and verified restore - blocking gate

- The Free plan does not provide the scheduled daily backups available on paid
  plans. Use the official Supabase CLI logical backup process, without buying
  a plan. A trusted operator must have database connection credentials; the
  connected read-only SQL inspection and aggregate counts do not substitute
  for a complete export. Do not reset passwords or create new credentials
  merely to work around unavailable access.
- On the owner's trusted computer, confirm the exact project reference via
  Dashboard > Connect. Follow the official guide for the installed CLI version
  and use its direct connection or session pooler (not transaction pooler).
  Export roles, schema, and data as separate files in an encrypted private
  directory outside the repository. See the current official
  [CLI backup guide](https://supabase.com/docs/guides/platform/migrating-within-supabase/backup-restore).
  The three export modes are role-only, schema-only (default), and data-only
  with copy format. Check `supabase db dump --help` before running. Never
  paste any connection string, password, service key, or dump into chat,
  commit them, or put them in CI. Use a trusted operator's secure credential
  input and avoid leaving secrets in command history/process logs.
- Arrange a maintenance window with the owner; pause writes from MedicalCare
  and every integration during the backup so separate exports, recorded
  counts and the later restore refer to the same state. Do not take the pilot
  offline without approval.
- Record backup date, project ref, encrypted file location, file checksums,
  CLI/Postgres versions, aggregate counts and separate settings inventory
  (Auth, Storage policies/objects, custom triggers/functions, extensions,
  Realtime and integration configuration). The database dump does not include
  Storage file contents, all managed-schema customizations, Edge Functions
  or service settings. Check for changes since the read-only inventory.
- Restore only into an isolated, fresh local Supabase environment, configured
  for the compatible PostgreSQL version and existing extensions. Do not
  restore over the active pilot, the user's existing local stack, or a
  hosted project. Follow the official
  [restore guide](https://supabase.com/docs/guides/self-hosting/restore-from-platform).
  Verify row counts, ownership consistency, representative synthetic data,
  functions, policies, grants and application-required settings. Record
  restore errors and checksum verification; leave the live project unchanged.
- Back up and validate independent MaddVideo/Medplum data separately if their
  integrations are affected. No current Storage objects in this project does
  not establish that videos or audio elsewhere are backed up.
- The automated `test-backup-recovery.mjs` rehearses in-memory PostgreSQL
  archive and restore with synthetic records before and after the candidate
  RLS change. It checks exact fixture data, ownership, Auth rows, catalog
  evidence, actual reads and writes by each role, and independence from the
  source. Restoring a legacy archive also restores its unsafe access, so
  never expose that archive through a live gateway. This test is not a
  Supabase CLI export, encrypted backup, or proof of hosted recovery.
- Stop if a complete backup/restore cannot be verified. Do not apply the
  candidate SQL directly to the existing pilot.

## 3. Coordinated Auth and RLS change (requires explicit owner approval)

- Owner-confirmed roles: therapist = assigned or explicitly shared patients;
  clinical administrator = existing `admin` with full clinical visibility;
  non-clinical administrator = proposed `system_admin` with directory access
  only, never clinical access. The candidate app now supports verified non-clinical
  administrator login in a restricted directory-only UI. Account/role
  administration remains read-only until the trusted backend workflow is
  implemented and approved (see `account-deactivation-review.md` and
  `account-changes-review.md`, `account-transport-review.md`, and
  `invitation-dispatch-review.md`).
- Confirm legitimate admin access and identify the approved existing profile
  to link. Do not infer ownership from an email address or a name. Never
  migrate legacy passwords; use a trusted Auth invitation/reset workflow.
- Rehearse the reviewed migration locally; the guarded review SQL itself is
  not a deployment migration. Resolve orphaned ownership with the clinical
  administrator without deleting or automatically assigning records.
- Once backup and recovery have been independently verified and owner has
  explicitly approved the deployment/maintenance window, coordinate the Auth
  mapping, RLS migration and compatible frontend release. Otherwise new RLS
  will lock out the legacy login and integrations. Preserve a fail-closed
  recovery procedure; never fall back to public access policies.

## 4. Actual gateway test (not executed yet)

After migration in the approved synthetic pilot, the trusted operator may
run `verify-live-isolation.mjs` with `--execute-synthetic` and the documented
environment variables. The additional `MEDICALCARE_TEST_BACKUP_VERIFIED`
must equal the approved project reference after the operator has verified a
recoverable backup. This environmental marker is not itself proof of a backup.
Without execution flag the runner is a no-network dry run.

The runner provisions four temporary synthetic Auth accounts (two therapists,
clinical admin, non-clinical admin), creates unique synthetic records, tests
independent ownership, explicit sharing and revocation, profile and Intake
authorization, and cleans up only the fixtures it created. It does not change
permanent accounts or run in automated CI against Supabase. Real gateway tests
remain blocked until the prerequisite steps are approved and completed.

Separately rehearse the target role-change signout with multiple synthetic
password sessions on different devices, a concurrent fresh login, a revoked
refresh token, stale access JWTs, and an unrelated user. Confirm that the
profile remains inactive until the independent administrator approval, that
only post-activation sessions can access the new role, and that the other
account stays signed in. Test failure/reconciliation and HE/EN mobile flow.
No actual provider signout was executed in automated isolated tests.
Test separately the confirmed-but-interrupted provider activation recovery,
including stale claims, concurrent login, failed provider write, and an
unrelated administrator. Require an explicit original clinical-admin approval;
verify that no repeat provider mutation occurs, and hold unresolved or
inconsistent requests for operator reconciliation.

## 5. Release evidence

Record the commit, successful synthetic PostgreSQL and UI test runs, verified
backup/restore, real API test report, mobile HE/EN workflow results, MaddVideo
and Medplum verification, and owner approval. Do not store clinical content,
personal data, secrets, or raw backup files in GitHub.

## Future-object default privileges (synthetic review only)
Read-only catalog inspection on 2027-01-01 found legacy broad public default grants for postgres and supabase_admin. The separate `proposed-default-acl-review.sql` is guarded to a named, disposable synthetic creator only; it is not a migration and cannot be run for the real roles as written. `test-default-acl.mjs` reproduces those broad schema defaults, verifies removal on new tables/views/sequences/functions, explicit minimum grants with RLS, global future-function EXECUTE behavior and guard failures, and proves existing objects and other creators are unaffected. Existing relations still require the reviewed authorization rollout. Before any approved change, inventory actual creator roles, inherited/global grants, Data API exposure and supported managed-role settings; review all affected schemas for any creator-specific global function revocation, confirm service/integration access, then rehearse a separately reviewed migration. Do not blindly modify supabase_admin or apply the synthetic file. Reference: https://supabase.com/docs/guides/api/securing-your-api. No live change authorized.
