# Invitation finalization (synthetic candidate)

This extends the existing invitation readiness checks, not a second
directory or a new application version. No HTTP route is mounted. The
server requires explicit enableActivation and enableActivationReview, and
the configured same-project Auth Admin adapter. All SQL is guarded by the
synthetic opt-in and lives outside migrations. Do not run it on the live DB.

## Two-phase approval

1. The original authorized administrator submits the exact request ID,
   directory ID and expected role; server verifies current Auth identity,
   recent authentication and origin. Private SQL rechecks role, linked
   inactive target and existing readiness. An activation claim is committed
   before any provider mutation. The private claim stores actor, target,
   proof timestamp, and subsequently activation time; not a directory.
2. The trusted provider adapter fetches the UID returned by the SQL claim,
   verifies confirmed email and exact inactive metadata, then updates only
   medicalcare_active to true in Auth using the official server-side SDK.
   Profile.active remains false. No user/role/ownership or password change
   is made. No UID or provider contact data is returned to the browser.
3. Private SQL rechecks current administrator, claim, provider identity,
   proof freshness and same provider-password fingerprint, absence of
   target sessions, and absence of new clinical references. It changes the
   target profile.active and activation timestamp atomically. The existing
   actor() predicate is preserved, with an extra session-creation barrier
   only for newly provisioned invitation targets. Earlier sessions cannot
   become authorized even if they obtain active claims. A session with
   exactly the cutoff timestamp or a missing creation timestamp also fails
   closed; a genuinely newer login is required. Existing accounts
   without activation records retain their previous rules.
4. A lost claim acknowledgement prevents any provider mutation. A lost
   provider acknowledgement, changed password, new session, revoked actor
   or failed finalization leaves the target profile inactive unless the
   final DB COMMIT actually succeeded. A lost final COMMIT is ambiguous;
   reconcile the durable state, never claim success or retry provider writes
   blindly. A finished claim is reported as historically already_activated,
   not proof the account is still active. No automatic compensation.

The private proof stores a digest of the existing managed Auth password
hash only to detect changes, never a raw hash or password. It does not
verify the plaintext password. Test Auth AMR and password change/session
invalidation semantics on the actual version before rollout. Internal Auth
columns encrypted_password and sessions.created_at and DB privileges must
be verified. Treat the private fingerprint as sensitive; no browser/API
grant or log. The local fixture uses synthetic placeholder strings only.

## Remaining gates

The SQL locks profiles and short-lived Auth user/clinical-table locks
during the final transaction to guard the synthetic concurrency boundary.
Actual lock ordering, latency, gateway behavior, concurrent Auth mutation
and cross-service security must be rehearsed on an approved dummy-data
environment. The provider API and DB are not one atomic transaction;
an authorized operator reconciliation workflow is necessary. The session
cutoff is a DB clock observation, not proof of exact provider token issuance.
Verify actual session creation times and revocation. The password-proof UI and
HTTP boundary are now implemented as an opt-in isolated candidate: see below.
Live endpoint mounting, provider configuration, operator reconciliation,
integration ownership and cancellation are not completed here. The role-change
preparation/finalization candidate now preserves historical requests and
allows later role changes for activated invitees. See account-changes-review.md
for the isolated directory role-change UI and remaining verified session-revocation gates. No live grants,
account, deployment or configuration changed.

Reference: https://supabase.com/docs/reference/javascript/auth-admin-updateuserbyid
and https://supabase.com/docs/guides/auth/sessions.

The existing isolated invitation suite covers explicit opt-in, current
administrator/target, wrong role/identity, proof and password changes,
sessions, direct browser denial, successful activation and cross-patient
RLS, stale session rejection, duplicate prevention, lost provider and
claim responses, and revocation/new session/password changes during the
provider step. The suite also activates both administrator roles to verify
the clinical versus directory-only boundary, and checks that replay cannot
reactivate a deactivated account. Mocked provider responses and PGlite do not establish
deployment readiness. CI revealed that a wall-clock-created synthetic
session could have exactly the activation timestamp on a fast runner. The
fixture now derives earlier, equal and later session times deterministically
from the recorded cutoff and tests the missing timestamp too. The strict
SQL comparison remains unchanged. Verify actual provider clock precision
and logout/re-login behavior during staging.

## Fresh password proof (isolated candidate)

The existing invite acceptance screen links to its password verification
mode at /auth/verify-invite-password after saving a password. The normal
login also offers the link only when both VITE_PILOT_INVITE_ACCEPT_ENABLED
and VITE_PILOT_INVITE_PROOF_ENABLED are explicitly true and synthetic login
is disabled. No clinical route or normal Auth session is mounted in this
mode. The user supplies email and password to the separate nonpersistent
Supabase Auth client. The dedicated same-origin POST
/api/pilot/accounts/invitation-password-proof accepts only an empty JSON
object and the new access token; the server authenticates the JWT via
the fixed provider and records the existing private SQL proof. Independent
HTTP enablePasswordProof and enableActivationReview opt-ins are required.
The password, request ID, role and target ID are not sent to this endpoint.
After confirmed proof, the UI rechecks the same inactive identity and
requests global sign-out for that account only, as disclosed before submit.
The UI never asserts that all provider sessions were removed or that the
account is active. Failures stop without retrying or granting access.
The administrator's existing readiness check and activation transaction
still require absence of sessions and a valid proof. Mock provider/HTTP
tests and disposable PGlite cover rejection, success and isolation.
Actual provider sign-out semantics and the approved dedicated server
pool, API mounting, rate limits and real Auth tests remain release gates.
