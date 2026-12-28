# Pilot invitation dispatch (candidate, not mounted)

Adds the next stage to the existing private invitation reservation and server
transport. Independent opt-in is required for both the transport and the
provider adapter. The current AI server, clinical UI, deployed services and
hosted Supabase remain unchanged. No actual email or API mutation was sent
during testing.

## Flow

1. Use the same verified, recently authenticated administrator and conservative
   role policy as the existing transport. Accept only a request UUID,
   therapist directory ID, requested role, email and display name. No browser
   Auth UID, actor identity or redirect value.
2. In one database transaction reserve the existing account-change request
   and claim a single invitation dispatch. Reject existing Auth/profile
   email, other pending email reservation, existing/legacy clinical
   references, and conflicting request retries. Contact data is stored in
   a private table for correlation/reconciliation; review access and
   retention before production.
3. Only after a confirmed commit call the official Supabase Auth Admin SDK
   inviteUserByEmail. The server adapter is configured with the exact
   project's server-only key, a trusted SDK factory, nonpersistent session
   and fixed pilot /auth/accept-invite redirect. The SDK fetch wrapper
   restricts Auth origin, denies redirects and uses a bounded timeout.
   No clinical claims are sent in editable user_metadata.
4. Record only the Auth UID returned by the provider. Recheck new unconfirmed
   invitation evidence in Auth (matching email, new created_at/invited_at,
   no prior MedicalCare claims or linked profile), the caller's current
   authorization and reserved request. This is a conservative safeguard,
   not proof against all external cross-service signup races; disable
   uncontrolled signup paths and verify provider timestamp precision before
   rollout. Never infer an account link by searching for an email.
5. The provider adapter checks the returned UID and current user, writes
   only correlated app_metadata with medicalcare_active=false, verifies
   the response, then the private SQL function rechecks and links the
   inactive profile using the existing link_invited_account operation.
   The earlier direct operator link grant is revoked in this extended
   proposal. No password is stored in the profile and no clinical role
   is activated.
6. If provider call, response, authorization, metadata update or link is
   uncertain, return a reconciliation-required state. An identical retry
   cannot send another email or silently adopt another identity. A lost
   initial COMMIT acknowledgement does not dispatch at all. The previously
   approved receipt may be returned for a completed inactive link.
   No automatic provider resend, deletion, activation or compensation.

## Verification and release gate

19 new synthetic tests using real disposable PGlite SQL and a mock Auth
Admin SDK. Includes disabled configuration, fixed project/redirect and
SDK session options, invalid or escalated requests, existing email
collision, successful inactive linking, repeat/changed requests, lost
provider and SQL responses, metadata failure, unrelated UID, revoked
administrator during dispatch, direct browser and operator bypass denial.
Tests simulate Auth inserts/updates; they do NOT prove actual provider mail,
timestamp behavior, modern/legacy API-key handling, delivery, signed
invitation acceptance, cross-connection races, or real Supabase operation.
Previous SQL and transport tests run separately on their preceding
proposals as well. The SDK contract is based on the existing locked
auth-js implementation and the official Auth user guide:
https://supabase.com/docs/guides/auth/users

Before enabling: implement secure /auth/accept-invite callback and password
setup, final account activation and cancellation, provider reconciliation,
actual dedicated DB pool configuration, rate limits and audit retention,
MaddVideo/Medplum checks, backup and verified restore, explicit owner
approval, real isolated synthetic Auth and mobile tests. The SDK factory,
secret and actual DB login have not been configured. Never send a real
invitation before the acceptance flow and approval are ready. Revocation
after the committed dispatch claim can still allow an already authorized
email to be sent; the next SQL stage rechecks and refuses linking, leaving
the target inactive. The current app remains read-only for account changes.
