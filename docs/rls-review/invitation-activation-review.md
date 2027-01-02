# Invitation activation readiness (synthetic candidate)

This is a pre-activation gate, not an activation operation. Existing accounts,
clinical authorization and role-change preparation are unchanged. The
server functions are not mounted in HTTP routes; enableActivationReview
defaults to false. The SQL is synthetic-only and is loaded by the existing
invitation-dispatch test, not an applied migration.

- A linked inactive invited account must independently authenticate with a
  recent password login. The exact access token is verified at the configured
  project's Auth user endpoint using the existing transport. The trusted
  inactive app metadata must agree with the signed claims and recorded
  invitation, current profile, confirmed email and live session. OTP or
  invitation acceptance alone is not a password-login proof. No request body
  can supply a password, target Auth UID, role, session or proof timestamp.
- Only the private least-privilege operator may record the verified proof
  or inspect readiness. Proof is a private request/UID/session/timestamp
  record, not a new user directory. No password or raw password hash leaves the database. The private proof stores a one-way digest of the provider password hash to detect a credential change between proof and finalization; no digest is returned or logged. Verify the managed Auth schema and password-change/session semantics before rollout. Proof must be recent (10 minutes at recording,
  24 hours at review, conservative defaults for owner review).
- The original currently authorized administrator can inspect only the
  exact request, directory ID and expected role. Non-clinical administrator
  review applies to therapists only, as in the existing proposal. Current
  provider metadata, linked inactive profile, identity uniqueness, email
  and absence of existing clinical references are rechecked. Ineligible
  requests fail closed instead of returning private information.
- Four states: awaiting_confirmation, awaiting_password_proof,
  awaiting_session_revocation, ready_for_review. Any remaining target
  session row blocks readiness. A new session or expired proof can reverse
  readiness. No state changes profile.active, app metadata, clinical RLS
  or grants. No browser can read the proof table or execute the functions.
- The separately disabled finalization candidate is documented in `invitation-finalization-review.md`. Before live activation: provide the invited user's password-login
  proof flow and global session sign-out using the isolated Auth client,
  test actual Auth JWT AMR semantics and session deletion against dummy
  accounts, verify password/identity stability, fresh administrator approval,
  provider/DB coordination, collision/integration constraints, and safe
  recovery after ambiguous writes. Readiness is a snapshot, not permission
  to activate. The final operation must revalidate under concurrency;
  external provider changes cannot be assumed transactional with SQL.
  Role change finalization and cancellation remain separate pending gates.

References: https://supabase.com/docs/guides/auth/sessions and
https://supabase.com/docs/guides/auth/signout. Session rows and access-token
revocation must be verified independently; an SDK sign-out response alone
does not prove an access token is unusable.

The existing invitation-dispatch suite now checks the additional readiness
states, denied callers, malformed/mismatched requests, non-password and
stale authentication, invalid/missing sessions, clinical access denial with
an existing synthetic patient, private proof storage, new sessions after
readiness and stale proof, identity mismatch and administrator revocation.
PGlite and simulated Auth responses cannot prove real provider behavior.
No external project, email, patient, credential or user was modified.
