# Account deactivation proof of concept (synthetic review only)

The prior RLS proposal checks the current active profile and current verified
Auth user/session rather than trusting stale JWT claims. This candidate uses
that existing check in a private, narrowly scoped PostgreSQL operation. It is
not a production migration, is not available as an API endpoint, and does not
change the current app or hosted database. Run npm test in docs/rls-review with
the existing pinned PGlite dependency.

## Operation and guardrails

- A future trusted backend must validate a real user access token, including
  project issuer, audience, expiry and session, and set transaction-local
  request claims from the verified token only. It must resolve the explicitly
  linked Auth UID and expected role, require recent authentication and a
  confirmed user action, and use the non-login account-operator capability
  through a narrowly scoped connection, not a general service-role browser
  client. This transport, credential handling, rate limit, CSRF protection
  and authorization integration are NOT implemented or tested here.
- Only that private operator can execute the function; ordinary authenticated
  sessions (including both admins) cannot invoke it or modify the audit table.
  The function rechecks the actor's active membership and current session.
- Conservative approval boundary: operational admins can deactivate ordinary
  therapists, not administrators. Clinical admins can deactivate other
  eligible accounts, not themselves. Confirm these rules with the owner
  before rollout; no role elevation, reactivation or account creation is
  implemented here. Protect the last eligible clinical administrator.
- Serialize profile changes with a table lock suitable for this small pilot;
  recheck actor and target after locking. Use an immutable target Auth UID,
  expected role, and request UUID. Repeated identical requests do not write
  twice; different actors/targets cannot reuse the same UUID.
- Update only the linked profile's active flag and write a minimal audit event
  in the same transaction. A failure to write audit rolls the update back.
  The private audit table contains internal Auth UUIDs, role, action and
  timestamp; no patient details, passwords, free-text reasons or tokens.
- Existing RLS immediately refuses subsequent clinical queries with stale
  access tokens after deactivation is committed. This does not terminate
  in-flight requests, destroy Auth sessions or remote/local copies of clinical
  data. Local UI locks on its existing revalidation schedule, and integrations
  and other origins must independently enforce revocation. Never advertise
  remote erasure or complete sign-out. Preserve all patient records and links.
- The future trusted workflow must separately revoke sessions or disable
  sign-in using supported Auth administration APIs, verify outcomes, and
  fail closed on partial failures. Do not reactivate while old sessions or
  outstanding integration/local cache access have not been reviewed.

## Tests and remaining work

38 PGlite synthetic assertions, including no direct browser/operator clinical
access, role spoofing, privileged-target restrictions, self-deactivation,
idempotency, denied operations without audit or data changes, stale JWT denial,
audit failure rollback, and retention of records, Auth accounts and sessions.
The one-remaining-admin scenario is verified; concurrent transactions across
real Postgres connections and a real Supabase API are not tested by PGlite.
Audit event access is intentionally unavailable to browsers, not a claim of
immutable storage against database owners.

Before production: verified backup/restore, owner approval of role matrix,
trusted backend and audit access/retention review, real Supabase and mobile
synthetic tests including concurrent operations, actual session revocation,
MaddVideo/Medplum and offline cached-data behavior, account creation and
role change workflow. No new hosted services or project are required for
this review.
