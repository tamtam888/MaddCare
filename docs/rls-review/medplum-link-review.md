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

## Remaining rollout blockers

- MedicalCare and Medplum currently authenticate independently. The presence
  of a Medplum token/profile does not prove that the logged-in MedicalCare
  therapist owns that Medplum account. A trusted administrator must confirm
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
  and share revocation between asynchronous requests. The link-integrity
  change does not resolve cross-account session binding or stale in-flight
  operations. Verify gateway behavior with synthetic users before rollout.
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
