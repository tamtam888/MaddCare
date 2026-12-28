# Invitation acceptance and password setup (pilot candidate)

No real Auth invitation was sent or accepted. The new /auth/accept-invite
route is disabled by default and deliberately outside both ClinicalApp and
SystemAdminApp, including when a user has an existing session. Enable only
with VITE_PILOT_INVITE_ACCEPT_ENABLED=true in an explicitly approved pilot
build, never on the public demo. The existing login and role guards remain
unchanged. On the callback path only, the normal Supabase client disables
automatic URL session detection, so implicit access/refresh tokens do not
replace an existing session.

## Required Auth invitation template (not applied)

The supported callback uses a custom Auth **Invite user** template URL:

    {{ .RedirectTo }}#token_hash={{ .TokenHash }}&type=invite

The approved redirect must be the exact pilot /auth/accept-invite URL
already constrained by the server adapter. Use an exact redirect allowlist,
no arbitrary redirect or third-party analytics/tracking on the callback.
A URL fragment avoids sending the token hash in HTTP request URLs, but is
still sensitive. The page scrubs query/fragment credentials from browser
history immediately on mount; a reload after scrubbing requires the
administrator's reconciliation process. No automatic token exchange before
a deliberate click. Link scanners, mail rewriting and real fragment delivery
are not yet tested. Default implicit/PKCE callbacks, query tokens, recovery
tokens and malformed/duplicate parameters are deliberately rejected.
See https://supabase.com/docs/guides/auth/auth-email-templates and
https://supabase.com/docs/reference/javascript/auth-verifyotp.
Template editing/SMTP plan eligibility must be confirmed on the existing
project before enabling dispatch; no paid plan or template change is assumed.

## Isolated setup

- Create a separate Supabase client with the existing exact project and
  public/anon key, a distinct storageKey, persistSession=false,
  autoRefreshToken=false, detectSessionInUrl=false. Never use a service key,
  normal clinical session, local login/display flags or user_metadata.
- Explicitly verify the invitation once using verifyOtp(token_hash,
  type=invite). Verify the returned session token with getUser, confirmed
  email, matching Auth UID and trusted inactive app_metadata containing
  the correlated request, role and therapist ID. If provider metadata has
  not yet been linked, refuse setup; do not retry or link by email. Clinical
  access remains blocked by the existing inactive-profile/metadata rules.
- Require matching password of at least 12 characters and at most 72 UTF8
  bytes (conservative review policy); also rely on actual configured Auth
  password policy before rollout. Recheck current verified identity and
  session before updateUser({password}). No profile/role/activation write.
  Clear form fields on submit. Do not store, log or transmit passwords to
  anything other than the invited account's Auth call.
- One attempt at password mutation. If its outcome is uncertain, stop and
  require operator reconciliation; no blind retry or success claim. End
  the temporary local Auth session (best-effort SDK sign-out) and discard
  its nonpersistent client. No automatic clinical navigation or main
  session changes. A sign-out transport failure does not prove that the
  provider session is revoked; the later activation gate must verify
  session invalidation and fresh login. A user may explicitly return
  to the existing login screen.
- Bilingual, RTL/LTR, reuses the existing login style; no new design system,
  password reset workflow or duplicate clinical routes.

## Verification and next gate

19 added Vitest assertions (controller, component and existing App route
integration) exercise callback parsing, SDK options, invalid/active/mismatched
identity, expiry, password confirmation and UTF8 limits, no privilege or
profile mutation, stale session/role, duplicate/uncertain writes, cancellation,
scrubbing, Hebrew/English RTL/LTR and the disabled callback boundary.
Mock Auth responses do not prove actual email delivery, invitation token
exchange, password rules, SDK session isolation in a real browser, or sign-out
at the provider. Test with dummy accounts in an approved isolated environment.

Before activating an account: implement trusted administrator finalization
with independent server-side checks of the recorded invitation, linked
inactive account, confirmed email and password setup, session revocation,
current approved role and all clinical/integration ownership constraints.
Do not infer completion from a client message. Wire the user-management
endpoint only after reviewed DB backup/restore, provider configuration,
transport/audit/reconciliation controls and explicit approval. No real
database, account or email template was changed here.
