# Pilot authentication and authorization review (2026-12-27)

**Not approved for deployment.** This branch is based on the isolated sync stability branch, not the public demo or main branch. No database, user account, policy, or deployed environment was changed.

## Client safeguards

- The ordinary build requires Supabase Auth email/password login plus online token verification using getUser, an email-confirmed non-anonymous user, trusted app_metadata (therapist ID, role, active status), and a matching active profiles row. Browser flags and user_metadata are not proof of identity. Synthetic login is restricted to a dedicated unconfigured test build or unit tests.
- Clinical routes/hooks are not mounted before verified identity. A first successful scoped cloud reconciliation is required before clinical views are shown. Previously verified offline sessions may continue until session expiry; fresh starts require online verification. Locks on logout, account changes, and failed revalidation.
- Role-based route guard, client-side patient and intake scope checks, and read-only user management until trusted provisioning exists. No automatic local fallback for profile authentication; legacy cached password fields are removed without deleting clinical data.
- Existing account provisioning has not been migrated: a trusted operator must associate an Auth user with exactly one active therapist profile and assign app_metadata. Existing username/password accounts cannot be assumed to work. Do not enable the branch before this is tested with synthetic accounts.

## Blocking backend verification

The connected medicalcare-pilot project reported INACTIVE. Read-only schema and policy inspection did not return data. An empty security-advisor response is not proof of RLS. Client-side guards alone cannot prevent direct API access. Do not reactivate the project, migrate accounts, or apply SQL without the owner's permission.

Before rollout, inspect the actual schema and grants on a separate synthetic staging project:
- Inventory all exposed tables, views, RPCs, storage buckets, grants and policies, including profiles, patients, intakes, appointments, treatment records, backups, and video references. Inspect existing policies and privileged functions before modifying them.
- Require authenticated auth.uid() linked to the trusted active membership/profile and server-maintained role. Never trust user_metadata, a client-supplied therapist ID or a browser-stored role.
- Enable RLS on every exposed clinical table. Deny anon access. For SELECT/DELETE use authorized owner/shared assignment (and explicitly approved admin access); for INSERT/UPDATE enforce the same ownership/assignment via WITH CHECK as well as USING where applicable. Prevent owner reassignment and role escalation by regular users. Ensure no permissive legacy policy overrides the intended restriction.
- Restrict profiles to the requesting member or authorized administrator, and restrict columns/grants to necessary fields. Remove obsolete password-column access and public/anon/authenticated execution of legacy credential-verification RPC after migration. Audit SECURITY DEFINER functions and views. Trusted provisioning must be server-side with audit logging; never expose service-role credentials to the browser.
- Rotate/revoke any credentials previously committed or stored in legacy records. The current audit note was redacted; old commits and other branches may still contain sensitive material. Review history separately with approval.
- Verify direct REST/RPC/storage access with anonymous, therapist A, therapist B, explicitly shared assignment, inactive and admin synthetic accounts. Attempt guessed IDs, role changes, reassignment, unauthorized reads/writes/deletes, expired/revoked sessions, and sign-out/reload across tabs. Verify legitimate own-record workflows too.
- Verify session revocation and account deactivation at the API, rate limiting, invitation-only account provisioning, reset flows and MFA before patient-data use.
- Audit independent Medplum/MaddVideo authorization, AI endpoints, and browser/PWA clinical caches separately. A UI lock is not encrypted local storage or automatic authorization of those systems. Test account changes and offline outbox isolation, and never discard unsynced data just to lock the UI.

## Test evidence

Unit tests exercise verified identity, rejects forged roles and mismatched/expired sessions, and existing synthetic persistence behavior. Browser smoke tests separate production-denial scenarios from synthetic clinical workflows. These do not establish live backend isolation. Re-run all tests and the direct API authorization matrix before approval.
