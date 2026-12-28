# Existing user directory: secure account deactivation candidate

No deployment, external service, new package, real account, database or
credentials changed. Keep the live directory read-only until explicitly
approved. VITE_PILOT_ACCOUNT_ADMIN_ENABLED defaults to off; synthetic/
portfolio fixtures retain their existing UI and never call this endpoint.
Only deactivation is introduced, using the previously reviewed private
SQL and server transport. It freezes access rather than deleting users,
clinical records or changing ownership. Other operations are still disabled.

- The current UsersPage offers a confirmed deactivation action only for an
  eligible separate active account. A clinical admin can administer roles
  within existing server restrictions; a system admin can deactivate only
  therapists. No self-deactivation. No browser-provided Auth UID, role for
  the actor, password, arbitrary operation or database query. The displayed
  target role is an expected value, never authorization.
- The client validates the existing verified identity and SDK token again
  before sending a same-origin fixed-path POST with bearer authorization,
  no cookies, no redirects and no cache. No local flags or stored tokens
  are used for authorization. A response is accepted only for the same
  verified account/session. A backend-confirmed result is followed by a
  fresh directory read; no optimistic update. A lost/ambiguous response
  freezes additional actions for the mounted page and displays the request
  ID for operator reconciliation, not a retry button. Refresh does not
  persist this hold; server idempotency and target active checks remain
  authoritative. Durable reconciliation UI remains a rollout prerequisite.
- The separate Web Request/Response handler is disabled unless configured
  with the exact HTTPS pilot origin and reviewed injected service. It
  accepts only POST /api/pilot/accounts/deactivate, exact Origin, bounded
  JSON (2048 bytes), an explicit bearer token and three allowlisted fields.
  No CORS, cookies, arbitrary URLs/operations or raw upstream error bodies.
  It forwards only the fixed deactivate operation to the existing verified
  server transport, which in turn checks current Auth user, recent login,
  directory role and SQL authority. The handler returns only a committed
  state or fixed error code, with no-store. HTTP test executes real PGlite
  policy/transport functions against synthetic Auth responses.
- Not mounted in server.js, not routed by the existing Vercel rewrite, and
  no dedicated database login/pool has been provisioned. The current Vite
  proxy and AI proxy are not sufficient to approve a production route.
  Before enabling, approve a same-origin route deployment with dedicated
  operator connection, request-body limits, request timeout/rate limiting,
  no sensitive logging, verified proxy origin mapping and no service-key
  exposure. Confirm actual Supabase RLS and token refresh behavior. The
  frontend deliberately refuses the SPA HTML fallback as uncertain.
- Invitation, activation, role-change and proof UI/transport remain pending;
  do not expose role-change staging until the completion and recovery
  lifecycle is fully available. Verify directory refresh, revoked user on
  another device, system versus clinical admin, and mobile/RTL before
  enabling. No real Supabase API was used.

Verification: existing full suite plus directory component tests (disabled
default, allowed target, cancel, confirmed refresh, uncertain network and
Hebrew/English restrictions), client boundary tests (session change,
unknown result, disabled flag, invalid targets and no blind retries), and
private synthetic HTTP transport tests (scope, body/method/origin, clinical
restriction, actual deactivation and unchanged patient records).
