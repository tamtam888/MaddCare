# Pilot AI data minimization - review candidate

No deployed AI endpoint, production database, public demo, or patient data was
changed. All tests used synthetic data and mocked network requests.

## Implemented in the review branch

- Both visit-note improvement and multi-visit report generation now preview
  the outgoing clinical payload and require a separate explicit send action.
  Canceling does not make a request. The original note/header remains local.
- A single pure redaction helper shared by client and AI server removes known
  patient demographics from allowlisted clinical text and common email,
  telephone, long ID, UUID, URL and date patterns. Report visit chronology
  uses visit order instead of exact dates. All goal and exercise text passes
  through the same helper; the full patient object is never sent to AI.
- The AI server applies an additional generic filter to the already
  allowlisted input before calling the provider; error responses and speech
  result objects are not dumped to the console.
- Hebrew and English privacy review and dictation notices are provided.
  Automatic redaction is not complete de-identification: unknown names,
  indirect identifiers, uncommon formats, rare clinical descriptions, and
  other details can remain; overly broad matches can also remove useful
  clinical content. The therapist must review the outgoing text and the
  returned draft, which still needs approval before saving.

## Outstanding security work (do not use real clinical data yet)

- The existing AI proxy does not verify authenticated Supabase identity on
  its routes. CORS is not authentication. Server-side authentication and
  rate limits, provider retention/configuration and medical-data processing
  review remain release gates. Generic filtering cannot identify all names
  in a direct API request without approved context.
- Browser SpeechRecognition may process speech using a browser-provider
  service before the text can be redacted; the UI now warns of this. Do not
  dictate identifiers. On-device speech recognition must be specifically
  implemented/verified before promising local-only speech processing.
- MaddVideo handoff URLs in PatientDetailsPage, PatientsPage, MediaPage and
  AppointmentDrawer carry patient identifiers/names, therapist identifiers
  and sometimes a list of active patient IDs. Referrer controls do not
  remove URL history/log exposure. Do not remove fields unilaterally before
  reviewing MaddVideo's receiver and deletion-filter semantics. Replace the
  existing scheme with an authenticated, short-lived, scoped handoff after
  both applications are reviewed. No MaddVideo URL or video consent change
  was made in this commit.
- Actual provider behavior, mobile review layout, Hebrew/English and
  production integration must still be verified before deployment.

## Test evidence

155 local Vitest tests (including existing Intake tests) passed, ESLint
passed with zero warnings, and Vite build passed with an existing dynamic
import optimization warning for LoginPage. New synthetic tests cover known
Hebrew/English identifiers, generic patterns, report fields, no request
before approval, cancel flow, and keeping the source unchanged.
