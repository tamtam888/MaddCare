# Pilot therapist isolation - synthetic review candidate

**Do not deploy or run this on a live project.** This directory contains a proposed policy transaction, a disposable schema fixture, and repeatable database tests. It is deliberately outside `supabase/migrations` and guarded by an opt-in synthetic environment marker. No account provisioning, patient data, credentials, production policies, deployed app, or existing release branch was changed.

## Authorization contract (review before rollout)

| Scope | Unauthenticated | Active therapist | Explicitly shared therapist | Clinical administrator (`admin`) | Operational administrator (`system_admin`) |
|---|---|---|---|---|---|
| Profiles | Denied | Own permitted columns, read-only | Same | Directory read-only | Directory read-only |
| Patient read | Denied | Own | Shared only | All | Denied |
| Patient create | Denied | Own, empty share list | Own, empty share list | Own, empty share list | Denied |
| Patient clinical edit | Denied | Own | Shared | All | Denied |
| Change sharing | Denied | Denied | Denied | Explicit share/revoke | Denied via clinical table |
| Change patient ID/owner | Denied | Denied | Denied | Denied from browser | Denied |
| Patient delete | Denied | Own | Denied | All | Denied |
| Intake read | Denied | Own intake for accessible patient | Own intake for accessible patient | All | Denied |
| Intake create/edit | Denied | Own intake for accessible patient | Own intake for accessible patient | Own intake for accessible patient | Denied |
| Intake deletion | Denied | Denied | Denied | Denied from browser | Denied |

Owner-confirmed authorization model: the existing `admin` role designates a manager who is also a treating clinician and may see all clinical records and manage users/permissions. A non-clinical manager must not see clinical records; `system_admin` is the proposed server-side role for this distinction. Both administrator types are intended to manage users/permissions through a separate trusted audited administration workflow, not unrestricted browser writes to profiles or clinical tables. The pilot candidate now supports verified `system_admin` login into a directory-only UI; live account management remains read-only until a trusted backend workflow is reviewed and deployed. The private deactivation proposal and synthetic tests are documented in `account-deactivation-review.md`; invitation and role-change preparation are documented in `account-changes-review.md`; the guarded server transport is documented in `account-transport-review.md`; the controlled invitation dispatch is documented in `invitation-dispatch-review.md`; disabled-by-default acceptance and password setup are documented in `invitation-acceptance-review.md`. The server-only, non-activating invitation readiness gate is documented in `invitation-activation-review.md`. The separately disabled two-phase activation candidate is documented in `invitation-finalization-review.md`. The opt-in existing directory deactivation candidate is documented in `account-directory-actions-review.md`. The existing directory activation review and confirmation candidate is documented in `account-directory-activation-review.md`. The existing directory now also has a disabled-by-default role-change staging, review, target signout, approval and explicit completion recovery candidate; see account-changes-review.md. Do not provision this role in the active pilot yet. The existing explicit patient sharing mechanism remains intact for treating clinicians. The role is verified from the linked profile and trusted Auth claims, never a browser selection. A non-clinical administrator is denied clinical access even if a legacy owner or share accidentally references their ID.

The intake write policy is a candidate for a separately authenticated MaddVideo integration, not proof that the existing integration is ready. The existing MedicalCare integration reads intake only. Intake deletion is blocked pending review of the integration and retention workflow.

## Implementation notes

- Verified identity is anchored to `auth.uid()` and a unique, explicitly provisioned `profiles.auth_user_id` reference. Current active profile, role, trusted Auth app metadata, signed token claims, confirmed non-anonymous user, and matching live session must agree. Browser flags and user-editable metadata cannot provide membership.
- The actor lookup is a narrowly scoped `SECURITY DEFINER` in a non-exposed private schema with an empty search path and restricted execution, necessary to avoid recursive profiles RLS. Review schema exposure and function ownership in the real staging project.
- Remove previously inventoried legacy policies and revoke table/column privileges before granting minimum required privileges. An unexpected policy aborts the transaction rather than being silently retained or removed.
- Browser profile management is read-only; the old credential RPC cannot be called by client roles. Legacy password values are not read or modified by the candidate; rotate credentials and remove that column in a separately approved migration after account migration and recovery planning.
- Shared therapists may edit clinical content but cannot change authoritative ownership/sharing fields, nor the matching fields in the patient JSON. The database enforces old/new invariants so a stale browser cannot restore access. Patient/Intake rows are not rewritten. Existing legacy inconsistencies must be resolved through a trusted, audited workflow, not automatic assignment.
- Ownerless legacy records with no sharing remain available only to a verified clinical administrator for review. The candidate rejects existing ownerless records with a share, and prevents admin from creating such shares. Do not auto-assign or delete these records. Use `preflight-read-only.sql` to count issues without returning identifiers.
- This is not an atomic record-version protocol. Concurrent edits can still conflict. The candidate does not encrypt IndexedDB, secure Medplum/AI/video endpoints, or resolve clinical retention/orphaned intake handling. PostgreSQL patient IDs retain the existing global uniqueness constraint; a separate review is required if independent clinics must have duplicate patient identifiers.

## Repeat the isolated tests

From the repository root:

```sh
npm ci --prefix docs/rls-review --ignore-scripts
npm test --prefix docs/rls-review
```

The pinned PGlite engine is embedded PostgreSQL, not an external Supabase service. Tests create an ephemeral database, simulate Auth JWT context and the roles using synthetic fixtures, execute the real proposed SQL, and assert actual rows/errors. The test runner never accepts a database URL and makes no clinical API requests. It tests the guard, transaction rollback on unknown policy, anonymous access, own/shared/other patient operations, role and ACL tampering, password/RPC permissions, administrator share/revoke, Intake access, and inactive/unlinked/expired/revoked identities.

Local review: 268 synthetic PostgreSQL/account-operation test cases passed across the current suites; latest app tests 336/336, ESLint with zero warnings and Production Build passed. Local simulation does not validate the Supabase token gateway, real Auth provisioning, true session revocation timing, PostgREST schema cache, storage/RPC permissions or concurrency on deployed services.

## Release gate (requires owner approval; no live changes)

See [existing-pilot rollout checklist](pilot-rollout-checklist.md) for the backup, restore and verification sequence.

1. The owner has selected the existing synthetic pilot for validation, rather than another paid or duplicated project. A separate staging project is only necessary if the pilot later contains real clinical information or active users. Obtain and verify a private logical backup first and confirm a maintenance window. Never publish backups or credentials. Do not change the public demo.
2. Verify schema, role inheritance, default and column grants, privileged SQL functions, views, all exposed schemas, Storage policy scope, and existing integrations. Confirm the private schema is not exposed. Verify helper ownership and session behavior against the actual Supabase version.
3. Build a real migration using Supabase CLI after staging is available; do not remove the synthetic opt-in guard from this review file. Trusted account provisioning must explicitly map each approved Auth UUID to exactly one existing profile, set consistent server-managed app metadata and reset legacy credentials; never infer ownership from submitted data. Review records with missing or inconsistent ownership without exposing them to unauthorized users. Do not change all profiles or silently reassign any existing patient.
4. Test direct REST requests with separate real synthetic Auth sessions (anonymous, two independent therapists, shared, unlinked/inactive, revoked, verified clinical admin, non-clinical system admin). Verify legitimate flows and denial for all four operations, direct legacy RPC access, role/ownership changes, browser reload, offline outbox after access revocation, and absence of patient details in logs. Run database security advisors; test MaddVideo and Medplum separately. Do not use service-role tokens in browser tests.
5. Rehearse tightly controlled migration and recovery, measure API behavior, preserve existing patient ownership and backups, verify login and session expiry on mobile. Plan coordinated frontend/Auth/SQL rollout: applying these policies before trusted mappings and the secure app are ready blocks old logins and unauthenticated integrations. Do not automatically revert to unsafe public policies if provisioning fails; plan a fail-closed recovery and authorized access restoration.
6. Only after explicit owner approval, reviewed rollout window and verified backup/restore, apply a separately reviewed migration in production and validate with synthetic accounts. This review candidate is not approval to deploy.

Documentation reviewed: https://supabase.com/docs/guides/database/postgres/row-level-security and https://supabase.com/docs/guides/api/securing-your-api.

## Actual gateway test runner (not executed against the pilot yet)

`node docs/rls-review/verify-live-isolation.mjs` is a no-network dry run by default. After the backup, reviewed migration, and explicit synthetic-project approval, a trusted operator can run it with `--execute-synthetic`, a project URL matching `MEDICALCARE_TEST_APPROVED_REF`, `MEDICALCARE_TEST_BACKUP_VERIFIED` equal to that reference after verified backup/restore, and the publishable and service-role credentials injected securely as environment variables. Never provide credentials in chat, git or browser bundles. It creates four unique synthetic Auth accounts (two therapists, clinical admin, non-clinical admin), checks actual PostgREST isolation/sharing/Intake and deletes only the run-specific fixtures. The runner does not provision permanent accounts, remove existing personal details, or create a deployment. Credential/cleanup failures require review. The local PGlite results do not substitute for this real gateway run.

The read-only preflight catalog check (`preflight-access-read-only.sql`)
reports anonymous/public policies separately from RLS enablement, checks
effective table and column grants, legacy RPC execution, and the presence of
Auth linkage and accounts. It does not return credentials or patient data.
Its two isolated tests confirm that permissive legacy policies are detected
and that the candidate removes these grants without provisioning an Auth
account. Results are not a substitute for a verified backup or actual
PostgREST tests; do not apply review SQL directly to a hosted project.
