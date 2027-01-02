# Account invitation and role-change lifecycle (synthetic pilot only)

Extends the existing private account-operator capability, RLS actor check and
profile lock. No new hosted project, dependency, public API or clinical UI.
No real Auth invitations are sent; no credentials, live data or Auth tables
are modified. The SQL is a review candidate, not a deployment migration.

## Invitation lifecycle

1. Reserve a new therapist identity and requested role using the caller's
   verified active membership. Operational administrators may reserve ordinary
   therapist invitations; clinical administrators may reserve all three roles.
2. An existing profile (even unlinked), existing Auth metadata, previously
   assigned/shared patient or Intake reference, or another reservation blocks
   new-account preparation. Existing profiles require a separate explicit
   linking/reconciliation process, not new duplicate accounts. Cross-service
   MaddVideo/Medplum and other identifier references must also be inventoried
   before real rollout.
3. Future trusted server validates the caller, email, recent authentication,
   operation scope and owner-approved redirect. Use the supported Supabase
   Auth invitation API and the UID returned by the provider; update
   app_metadata with the correlated request ID, approved role, therapist ID
   and active=false. Never trust editable user_metadata, email/name matching
   or a browser-supplied Auth UID. Official Auth reference:
   https://supabase.com/docs/guides/auth/users
4. Link only the correlated, disabled Auth identity under the same still
   authorized administrator. In a single transaction create an inactive
   profile with no legacy password and update the request state. The Auth
   account email is copied into the new display/profile directory fields,
   never used to infer ownership or auto-link existing accounts.
5. Invitation acceptance/password setup and final activation now have isolated
   review implementations (see invitation-finalization-review.md). Cancellation
   and actual provider/session verification remain release gates. An inactive profile
   cannot access the clinical data or directory, even if email is confirmed.
   An ambiguous provider response is held for reconciliation, not retried
   automatically or activated.

## Role changes

- Only a clinical administrator can stage a role change for another account
  under the conservative policy pending owner approval. The actor must be
  a different, currently eligible clinical administrator (last-admin/self
  lockout protection). Do not allow operational admins to grant clinical
  privilege or elevate their own role.
- Confirm the linked target and expected existing role. Freeze the profile
  first, preserving all clinical data and ownership; record the transition
  atomically. Refuse a transition from system_admin to clinical if its ID
  already has clinical references, pending ownership review.
- The future trusted Auth adapter must revoke current sessions and change
  Auth app_metadata to the correlated requested role and active=false.
  Only after verifying those changes and absence of Auth sessions does the
  SQL prepare the new role on the still-inactive profile. The final activation
  procedure must separately recheck Auth, current approvals, all integrations
  and authorization, and provide fresh session handling.
- Both flows are idempotent for exact retries and reject conflicting IDs.
  Failures keep the account inactive or roll back the transaction. A private
  request table stores the current transition state, actor/target identifiers
  and timestamps, with no credentials or patient content. This is not a full
  append-only audit trail; future transition auditing and retention/access
  decisions remain required. Unresolved requests stay locked; completed
  requests retain history without blocking a subsequent role change.
  Replays of a completed request do not grant access again.

## Verification and constraints

46 new PGlite assertions cover direct browser denial, role spoofing boundaries,
legacy ID/reference and email collisions, duplicate requests, incorrect Auth
correlation, linked inactive profiles, old JWT denial, session revocation
prerequisite, last eligible administrator and transactional rollback. Run
npm test in docs/rls-review for this suite plus previous RLS and deactivation
assertions. Mock Auth rows represent provider responses, NOT an actual invite
or session revocation. Real concurrency, session refresh races and live
Supabase API tests remain unverified. Nothing is wired to an active route.

Required before release: trusted backend mounting with validated claims,
actual Auth session revocation and cancellation/reconciliation,
explicit linking of
existing pilot users, checked backup and restore, owner approval, and real
synthetic login/permission tests on mobile and desktop. No browser
service-role keys or direct client profile mutations.

## Role-change finalization candidate

The full suite loads proposed-role-change-finalization.sql last, after
proposed-invitation-finalization.sql. The same account_change_requests table
stores pending preparation and activation claims, completion timestamps and
historical transitions. Partial unique indexes apply only to unresolved
requests. Invitation completion releases the identity for future role changes
without erasing the invitation record. The existing actor gate checks both
invitation and role-change cutoffs. No role change transfers, shares, deletes
or recreates patient or Intake data.

The server has separate enableRolePreparation, enableRoleReview and enableRoleActivation
opt-ins and the existing HTTP adapter has an independent enableRoleChanges
opt-in for /api/pilot/accounts/role-change, /api/pilot/accounts/role-change-review and /api/pilot/accounts/role-change-activate.
Only exact directory ID, current/requested role and request ID are accepted;
no browser Auth UID, password, or email. Server verifies the caller, SQL
records a claim before the provider call, and the provider verifies the
correlated UID/email and role. Uncertain replies never trigger blind retries.
The new SQL and transport tests cover clinical and operational boundaries,
stale role/session, denied replay, historical invite and repeat transitions,
and losses/races. Actual provider session-revocation verification, durable
operator reconciliation, dedicated server pool and route mounting remain
unimplemented. All provider behavior is simulated; no live access is granted.

## Existing directory review and approval

The existing directory offers a staged role-change modal only to a verified
clinical administrator for another active user. The browser flags
VITE_PILOT_ROLE_CHANGES_ENABLED and VITE_PILOT_ROLE_ACTIVATION_ENABLED are
independent, disabled by default, and require the existing account-admin flag.
The read-only review endpoint verifies the original administrator, expected
current directory role and inactive profile, request claims and correlated
provider metadata. It exposes only a bounded status and request reference,
plus the previous and requested roles. A pending Auth session blocks approval;
ready status is not authorization and finalization rechecks every predicate.
The existing inactive-account button falls back to invitation review when no
eligible role change exists. A successful operation requires a verified
directory reread. Uncertain results stop further actions and expose a reference
for reconciliation. English and Hebrew/RTL component tests cover this path.
No routes are mounted, no feature flags enabled, and actual provider session revocation,
provider verification, durable recovery and device checks remain release gates.

## Target signout candidate

The existing login and isolated invitation verification screen now offer a
separate role-change mode at /auth/verify-role-change. It is disabled unless
VITE_PILOT_ROLE_SIGNOUT_ENABLED is explicitly enabled and synthetic fixture
mode is off. The independent HTTP and service enableRoleSignout flags must
also be enabled. Only the pending account holder signs in with their existing
email/password in a nonpersistent client; a password change is not required,
and no password is sent to the pilot server. The fixed POST
/api/pilot/accounts/role-change-signout accepts an empty JSON object and a
verified bearer. The private SQL checks the exact pending role-change request,
current inactive profile and metadata, a fresh password proof and a matching
nonexpired Auth session created after the preparation claim. It returns only
role_signout_verified, without writing Auth, directory or clinical records.
After rechecking the same isolated account and session, the client calls
Supabase signOut({scope:"global"}). Uncertain outcomes do not auto-retry and
never claim approval or activation. All existing sessions must still be absent
at the separate administrator review and activation gates, including after
any concurrent sign-in. Provider access JWTs may remain valid until expiry;
the existing RLS/profile/session and post-activation cutoff checks are essential.

Official reference: https://supabase.com/docs/reference/javascript/auth-signout
and https://supabase.com/docs/guides/auth/sessions. Synthetic SQL and client
tests simulate the provider's session removal and verify unrelated accounts
are unaffected, stale/mismatched sessions are denied, and a newly created
session still blocks activation. Actual provider behavior, OAuth-only accounts
(the isolated workflow currently supports password accounts only), durable
reconciliation and the live endpoint remain release gates. No hosted project,
real session, deployment, secret or active database has been changed.

## Explicit completion recovery candidate

A lost provider reply may leave an already-approved role active in Auth but
the profile safely inactive. The existing directory now distinguishes
ready_for_recovery and awaiting_recovery_signout from unresolved failures.
With the independent VITE_PILOT_ROLE_RECOVERY_ENABLED and server/HTTP
enableRoleRecovery flags, the original eligible clinical administrator can
explicitly complete that exact request at /api/pilot/accounts/role-change-recover.
No additional provider writes are made, no existing claim is reset. SQL reuses
the normal completion transaction and checks the inactive profile, original
preparation and activation claims, exact correlated active Auth metadata,
absence of sessions, current actor and ownership/reference constraints. A new
completion cutoff and recovery_completed_at record are committed together.
A completed request is idempotent and never reactivates a subsequently frozen
account. Recovery is separately approved rather than extending the original
normal activation claim's ten-minute limit.

When correlated Auth metadata is already active but the exact request is still
unresolved, the existing isolated password signout may verify that account
only if recovery is explicitly enabled on both client and server. The SQL
gate refuses a completed or unrelated account; no invitation verification
behavior is widened. After signout, review and recovery both independently
check session absence. If provider state did not change, is inconsistent,
or cannot be verified, the system keeps the account inactive and requires
operator reconciliation rather than resetting the claim, replaying the write
or restoring privileges automatically. This candidate does not implement a
manual provider rollback, cancellation, administrator reassignment, or OAuth
verification. Real Supabase and recovery of ambiguous unapplied requests
remain release gates. All tests are synthetic; the live pilot is unchanged.
