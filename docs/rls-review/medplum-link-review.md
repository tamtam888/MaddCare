# Medplum link integrity and authorization review (pilot only)

## Implemented on the review branch

The existing patient synchronization service now requires a successful,
unambiguous identifier lookup. A failed lookup, duplicate, missing or
mismatched cached ID, unexpected returned identifier, or mismatched clinical
subject stops synchronization rather than creating, reusing or updating the
wrong record. Full patient sync no longer falls back to the stored ID after a
failed lookup. Patient demographics can still refresh on an exact match and
preserve unrelated FHIR identifiers. Observations, DiagnosticReports,
CarePlans, Media and their Binary upload path retain the existing workflow.
The synthetic test suite verifies successful sync and failure scenarios without
contacting Medplum. This is not a server-side authorization check.

## Account binding guard on the same review branch

The existing client now has a restricted app-facing facade in non-synthetic
mode. The Medplum SDK and existing application calls remain in place. The
facade requires a verified clinical MedicalCare account and the deliberately
optional administrator-managed Auth `app_metadata.medicalcare_medplum_binding`.
The object must contain the exact therapistId, role and requestId (matching
the current MedicalCare account/role approval request), projectId,
membershipId and practitionerId. Missing/malformed/mismatched binding locks
Medplum functionality, NOT local patient saving or Supabase operations.
No binding was provisioned in the live pilot. Existing accounts must be
reviewed and linked by a trusted operator before enabling this integration.

Before each supported FHIR operation, a fresh Medplum `auth/me` response
must match the approved project, membership and Practitioner. A therapist
cannot use a project-admin membership; a clinical admin may use an explicitly
mapped membership; super-admin and directory-only accounts are denied.
Never accept a browser flag, editable identifier, email or display name as
proof. The client checks the MedicalCare identity epoch and Medplum token
before transmission and before returning a response. Once a document has
used an integration scope, a MedicalCare account change/lock requires a
page reload before another scope may connect. Logout remains callable after
the application locks. The SDK debug exposure on window was removed.

This protects normal app workflows but cannot revoke an already-sent request,
prevent arbitrary browser API calls, or replace actual Medplum AccessPolicy.
The SDK may refresh tokens internally; a token change fails closed and requires
a retry. Account binding is not yet proven against a real provider; test the
exact membership response, token refresh and OAuth round trip, role changes,
and cross-account sign-out in the isolated provider environment. Do not set
the trusted claim merely to work around the gate. In particular, verify the
membership's actual allowed resources and patient criteria before assigning
binding. Existing records are not modified by installing the guard.

## Remaining rollout blockers

- MedicalCare and Medplum authenticate independently. The new application guard
  requires an explicit binding. A trusted administrator must confirm
  the project and each account-to-Practitioner membership mapping, not rely
  on a name, browser flag or editable FHIR identifier.
- Inspect actual Medplum ProjectMembership and AccessPolicy configuration
  before enabling the combined security rollout. Supabase RLS does not govern
  FHIR API requests. A normal Practitioner default policy can be broader
  than MedicalCare's assigned-patient rule (see official documentation).
- Verify least-privilege policy for Patient and all relevant linked resources
  (Observation, DiagnosticReport, CarePlan, Media, Binary and Appointment),
  plus Practitioner, Communication, Basic and PlanDefinition. Check direct
  ID reads, searches, writes, subject changes, Binary security context, and
  ownership/share changes. Deny clinical access to directory-only admin and
  leave clinical admin visibility intact. Do not assume a matching identifier
  is proof of permission or account ownership.
- Rehearse identity/account switches, sign-out, token renewal, role changes,
  and share revocation between asynchronous requests. The app guard rejects
  changed scopes and stale responses but cannot cancel already-sent operations.
  Verify gateway behavior with synthetic users before rollout.
- Preserve local saving if an external sync fails, show a localized separate
  sync failure state, and reconcile ambiguous records manually. Do not
  automatically delete duplicates, reassign patient ownership or migrate a
  stored remote ID. No patient data was read or written in Medplum here.
- Verify the separate Medplum backup and restoration plan before any live
  policy edits. Do not create another hosted project or change production
  settings without owner approval.

Official reference:
https://www.medplum.com/docs/access/access-policies
https://www.medplum.com/docs/access/projects
