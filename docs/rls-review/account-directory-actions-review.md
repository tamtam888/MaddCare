# Existing user directory: secure account deactivation candidate

No deployment, external service, new package, real account, database or
credentials changed. Keep the live directory read-only until explicitly
approved. VITE_PILOT_ACCOUNT_ADMIN_ENABLED defaults to off; synthetic/
portfolio fixtures retain their existing UI and never call this endpoint.
Deactivation and invitation dispatch are introduced, using the previously reviewed private SQL and server transport. Deactivation freezes access rather than deleting users, clinical records or changing ownership. Invitation creates an inactive profile only. The independent invitation flag VITE_PILOT_INVITES_ENABLED and server enableInvites both default off. Activation review and guarded approval are separately opt-in as documented in `account-directory-activation-review.md`. Role-change staging, status review and approval now have an isolated directory candidate (see account-changes-review.md); all flags remain disabled.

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
  with the exact HTTPS pilot origin and reviewed injected service. It accepts only POST /api/pilot/accounts/deactivate and the separately disabled POST /api/pilot/accounts/invite, exact Origin, bounded JSON (2048 bytes), explicit bearer token and exact allowlisted fields.
  No CORS, cookies, arbitrary URLs/operations or raw upstream error bodies.
  It forwards only the fixed deactivate or invitation dispatch operation to the existing verified server transport, which in turn checks current Auth user, recent login,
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
- Invitation uses the existing directory modal style with a distinct safe form: name, unique directory ID, email and requested role, never a password. The operational administrator can invite therapists only. The clinical administrator can select the three proposed roles. Explicit confirmation precedes the request. The response must be linked_inactive followed by a verified inactive directory row; uncertain outcomes hold subsequent actions and show the request reference. No real email was sent. The activation review and confirmation candidate is now connected to the existing directory in isolated tests; password-proof UI/transport and the private role-change transport now have isolated candidates; the role-change directory UI is now connected in isolated tests; the target signout flow is now an isolated candidate; actual provider revocation verification and live mounting remain pending;
  do not expose role-change staging until the completion and recovery
  lifecycle is fully available. Verify directory refresh, revoked user on
  another device, system versus clinical admin, and mobile/RTL before
  enabling. No real Supabase API was used.

Verification: existing full suite plus directory component tests (disabled
default, allowed target, cancel, confirmed refresh, uncertain network and
Hebrew/English restrictions), client boundary tests (session change,
unknown result, disabled flag, invalid targets and no blind retries), and
private synthetic HTTP transport tests (scope, body/method/origin, clinical
restriction, actual deactivation and unchanged patient records). Invitation tests additionally cover independent opt-in, unauthorized/extra fields, synthetic provider dispatch, no duplicate send, uncertain result, matching inactive directory refresh, Hebrew/RTL and no admin-supplied password. Invitation request references for linked inactive accounts now have a separately reviewed directory recovery path. No automatic activation or retry is exposed. Requests without a linked profile still require operator reconciliation.
