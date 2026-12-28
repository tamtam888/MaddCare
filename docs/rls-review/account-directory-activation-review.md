# Existing user directory: pending invitation review and approval

Candidate only, no live route, service credentials, DB migration or
deployment. Existing deactivation and invitation behavior unchanged.
Additional independent frontend flags VITE_PILOT_ACTIVATION_REVIEW_ENABLED
and VITE_PILOT_ACTIVATION_ENABLED default off, as do the matching server
flags enableActivationReview and enableActivation. Activation requires
review enabled. Synthetic/portfolio fixtures do not use these routes.

- An eligible inactive directory row offers a check of its invitation.
  The private SQL resolves by exact directory ID and expected role, checks
  live administrator identity, prohibits self-targets and restricts the
  original approving administrator and allowed roles. A non-eligible row
  returns a generic state. It returns the request ID only for an eligible
  linked invitation, no Auth UID, email, clinical data or password proof
  detail. This recovers the request after reload without browser storage.
  Already activated and subsequently disabled accounts are not eligible
  for repeat activation. Uncertain claimed operations require reconciliation.
- Status is a snapshot: awaiting confirmation, password proof, session
  revocation, ready for review, reconciliation required or not eligible.
  It reuses the existing private readiness function. No account change
  is made. Only when ready and the separate activation flag is on does the
  UI offer confirmation with selected name and role. The actual server
  rechecks all prerequisites using the existing two-phase activation
  sequence; it never relies on the displayed earlier status. A new
  session after review blocks final activation.
- The fixed same-origin review and activation POST routes use the existing
  bounded JSON, exact Origin and bearer verification. They accept only
  target directory ID and expected role; final activation additionally
  requires the correlated request ID. No browser role elevation, arbitrary
  operation, caller Auth UID or password is accepted. Existing verified
  session checks are reused. Only fixed status and safe request reference
  are returned. Both server handler and SQL operator boundary tested.
- After an activation response the directory is fetched again and active
  status and role must match before reporting success. No optimistic update.
  Ambiguous responses hold further mutations for the mounted page and
  show the request ID. An already-activated historical response cannot
  re-enable a subsequently disabled account. No automatic retry.
- Remaining: the invited person's isolated password-login proof UI and
  server route, global sign-out, reviewed same-origin service deployment,
  provider configuration, operator reconciliation and request recovery
  where dispatch never linked a profile. Role-change lifecycle remains
  separate. Verify actual Supabase token/session and managed schema behavior,
  provider concurrency and integration boundaries before enabling any flag.

Tests: synthetic HTTP/SQL verifies original admin/request binding,
independent flags, unavailable proof, changed session after review,
successful activation and blocked replay; UI verifies bilingual review,
independent approval flag, no early activation, confirmed directory
refresh and uncertain hold. No real invitation or activation was sent.
