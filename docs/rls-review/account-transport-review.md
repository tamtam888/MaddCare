# Trusted pilot account transport (candidate, not mounted)

This implements the transport boundary for the existing private review SQL
functions, using the current server codebase. No new hosting, package, live
credentials, external provider writes, public HTTP endpoint or UI change.
The module in server/pilotAccountAdmin.js is disabled unless explicitly
constructed with configuration; server.js does not load or mount it.

## Boundary

- Fixed configured HTTPS pilot origin, Supabase project reference and
  publishable/legacy anon key; reject service-role and secret keys in the
  public-key position. Bearer token only, no cookie identity. Require exact
  typed operation payload with request UUID and directory ID; no client
  Auth UID, actor, raw JWT claims or SQL. Only reserve_invitation,
  deactivate, and stage_role_change are supported, with the existing
  conservative directory role model.
- Decode the access token for preliminary checks (issuer, audience, expiry,
  subject, session ID, authenticated non-anonymous role) without considering
  it verified. Validate the exact token at the fixed Supabase Auth user
  endpoint and compare the returned user UID, confirmed email and current
  trusted app_metadata. Do not trust user_metadata. Reject cross-project
  and stale role claims. Require a signed recent password, OTP or TOTP
  authentication event within ten minutes, not a token refresh. This
  conservative freshness window is pending owner review; no new MFA
  enrollment is imposed here. Reference:
  https://supabase.com/docs/guides/auth/jwt-fields
  and https://supabase.com/docs/reference/javascript/auth-getuser.
- The injected connection pool must use a dedicated least-privilege login
  allowed to SET ROLE to medicalcare_account_operator, never a general
  privileged database/service-role connection. No pool driver or secret
  provisioning is implemented here. Begin transaction, set local operator
  role, bounded statement/lock timeouts and transaction-local sanitized
  claims. Existing private actor() rechecks live Auth user/session/profile;
  a new private resolver obtains linked UID from the directory ID and
  expected role under the same profile lock. Browser cannot call resolver.
- Only static parameterized SQL. Re-check authentication freshness before
  executing the operation. Commit only recognized states, return only state.
  Roll back failed operations, discard connection after rollback/commit
  transport failures, never return upstream diagnostic bodies or raw
  database errors. Uncertain COMMIT outcome must be reconciled using the
  same request UUID, not automatically retried. Claims and role are
  transaction-local; pool must be dedicated and clean between uses.
- The later provider adapter must implement sending invitations, request
  correlation, verified Auth metadata update and session revocation before
  invoking the existing link/prepare functions. Final activation and
  cancellation are still blocked. The current module performs no Auth
  mutations, sends no invitations, and has no public route.

## Verification

24 new tests with real disposable PGlite SQL plus synthetic Auth HTTP
responses, using a local transaction-pool fixture. They cover disabled
configuration, public-key restrictions, cross-project/invalid tokens,
provider failure, subject and metadata mismatch, recent authentication,
privilege escalation, target UID injection, direct browser resolver denial,
successful deactivation and idempotency, reservation and staged role
change, old JWT denial through RLS, transaction-local claims cleanup,
membership revocation and ambiguous commit response. Auth fixture does
not prove cryptographic JWT verification or a real Auth API call. The
PGlite pool fixture uses its privileged *local* root to model SET LOCAL ROLE;
it does not prove the deployment login's least-privilege configuration.
Run npm test in docs/rls-review.

Before connecting a public endpoint: a dedicated reviewed DB login/pool
with timeouts and TLS, actual project and Auth API verification, recent
authentication UX, request size limits, origin/CSRF policy and durable
rate limiting (not included), reviewed audit/access and reconciliation
workflow, real concurrency tests, secure provider mutations, activation
and cancellation, existing account linking, verified backup/restore and
explicit approval. Test all changes with synthetic data only. Clinical
cache revalidation and integration sign-out remain separate concerns.
