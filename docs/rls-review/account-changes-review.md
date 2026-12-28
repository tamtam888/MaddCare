# Account invitation and role-change preparation (synthetic pilot only)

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
5. The invitation acceptance/password setup, session management, cancellation
   and final activation procedure are NOT implemented. An inactive profile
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
  decisions remain required. The reservation intentionally stays locked
  until an approved cancellation or finalization workflow exists.

## Verification and constraints

46 new PGlite assertions cover direct browser denial, role spoofing boundaries,
legacy ID/reference and email collisions, duplicate requests, incorrect Auth
correlation, linked inactive profiles, old JWT denial, session revocation
prerequisite, last eligible administrator and transactional rollback. Run
npm test in docs/rls-review for this suite plus previous RLS and deactivation
assertions. Mock Auth rows represent provider responses, NOT an actual invite
or session revocation. Real concurrency, session refresh races and live
Supabase API tests remain unverified. Nothing is wired to an active route.

Required before release: trusted backend transport with validated claims,
Auth API integration, final activation/cancellation, handling failed or
ambiguous provisioning, secure invitation/password UX, explicit linking of
existing pilot users, checked backup and restore, owner approval, and real
synthetic login/permission tests on mobile and desktop. No browser
service-role keys or direct client profile mutations.
