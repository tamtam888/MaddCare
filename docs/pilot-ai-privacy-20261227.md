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

- The AI proxy now checks the caller's token against Supabase Auth, live administrator-managed claims and the profile under the caller's RLS permissions. See the implementation review below. CORS alone is not authentication. Rate limits, provider retention/configuration and medical-data processing review remain release gates. Generic filtering cannot identify all names in a direct API request without approved context.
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

## Authenticated AI proxy review (2026-12-29)
- Both AI routes require a current authenticated clinical role (therapist or clinical admin), verified by the configured Supabase Auth endpoint, current app_metadata and the RLS-scoped active profile. Directory-only administrators, anonymous users, expired/foreign tokens, mismatched identities, inactive profiles, invalid configuration and verification outages are denied before clinical body parsing or provider access. No service-role key or patient ID is sent to Auth; the profile query uses the authenticated therapist ID only.
- The browser sends its current account's access token in the Authorization header, over HTTPS (loopback only for development), with redirect following disabled; an account switch or cancellation while resolving the token prevents the request. Both note and report requests use the configured AI server when available. Existing preview and approval workflows remain intact. Tests use only fake tokens, synthetic profiles, mocked network and synthetic text.
- Deployment requires server-only environment SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY (or existing public SUPABASE_ANON_KEY), matching the frontend project, and a restricted ALLOWED_ORIGIN. Do not use a service-role key. Missing configuration deliberately blocks AI requests; local note entry remains available. No production environment was changed.
- This is an application authorization gate, not proof that arbitrary free text is anonymized, that supplied content belongs to an authorized patient, or that a signed-out access token is immediately revoked. No patient data is queried by the AI proxy. A distributed limiter, strict live-session revocation, provider data-handling review and staged end-to-end tests with two synthetic users remain release requirements.

## HTTP error and upstream transport hardening (2026-12-30)
The existing AI proxy now returns fixed JSON error codes for invalid, oversized and unsupported HTTP bodies rather than passing parser exceptions to the default Express handler. Error responses are marked no-store; exception text and clinical body content are not echoed or logged by this handler. Authentication still precedes body parsing. The provider request refuses redirects, avoids reading upstream error bodies, and keeps its timeout active until the response body has been processed. Synthetic tests exercise an actual loopback Express parser and an injected provider transport without calling any real provider or database. CI installs and audits the server's separate locked production dependencies, previously outside the root dependency audit. Distributed rate limiting, provider retention policy and actual gateway authorization still require staged verification. No live configuration, routes, clinical functionality or database changes.

## AI proxy dependency remediation (2026-12-30)
The newly added separate AI server audit in CI 52797588905 found five known dependency vulnerabilities (two moderate, two high, one critical); all other workflow steps passed, including the new HTTP safety tests. Updated the server lockfile through npm audit fix --package-lock-only --ignore-scripts --omit=dev, without force or an Express major-version change. Express 4.22.3, body-parser 1.20.9, path-to-regexp 0.1.13, proxy-addr 2.0.8 and qs 6.16.3 are resolved. A fresh local npm audit reported zero known vulnerabilities; npm ci and all three synthetic HTTP safety tests passed locally. The changed commit requires its own CI verification. No actual AI provider call, production change or clinical data was used.

## Just-in-time browser dictation privacy (2026-12-30)
Live browser speech recognition now requires a separate, non-persistent confirmation before the recognition instance is constructed or started. The Hebrew/English message distinguishes browser speech service processing of raw audio from MedicalCare's later AI text redaction and preserves existing typing and recording alternatives. The recognition instance is invalidated before stop, lock or unmount; delayed callbacks from older instances cannot append to or restart a subsequent draft. Already displayed finalized text is retained, but callbacks received after explicit stop are discarded. Synthetic tests mock speech recognition; no real microphone or speech provider is contacted. This is not proof of on-device recognition, provider consent/retention compliance or anonymization, and does not change the local recording workflow.

## Per-process AI request quota (2026-12-30)
After the existing verified Auth and clinical-profile check, both AI routes share a rolling quota of 30 admitted requests per authenticated account per 60 seconds, before parsing the clinical payload. Token/session changes do not reset the account quota. Responses over quota use a fixed 429 code, no-store and Retry-After. Bounded in-memory state retains only verified account IDs and admission timestamps; capacity exhaustion or missing identity fails closed. The quota is a proposed pilot default, not a clinically measured threshold. Ordinary manual documentation remains unaffected. No patient data, credentials or database writes are added. This is process-local only: restarts and multiple instances reset or split capacity, and upstream Auth checks still precede the limiter. A distributed gateway limit, upstream abuse controls, and provider policy verification remain acceptance gates. Synthetic Node tests cover rolling expiry, account separation, refreshed token/session, capacity, and denial before downstream processing.

## Explicit provider storage opt-out and server report allowlist (2026-12-30)
Every outbound Chat Completions request now explicitly sets `store: false` at the final transport boundary, regardless of any caller-supplied storage setting. Only the existing model, two plain-text messages (system/user), temperature and token limit are forwarded. Optional account metadata, tools, stream flags and message metadata are not forwarded. The server report projection independently excludes exact visit dates, replaces any supplied visit number with the selected visit's relative ordinal, limits record counts before mapping, and accepts only scalar text/numeric fields; reviewed note content, exercises, clinical measures and deterministic metrics remain available. Existing generic redaction still runs on the projection. This does not guarantee removal of dates, names or other indirect identifiers embedded in unrestricted clinical text.
Official OpenAI documentation: https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create and https://developers.openai.com/api/docs/guides/your-data. Explicit storage opt-out does not establish Zero Data Retention (ZDR), which depends on approved organization/project configuration and applicable endpoint/model restrictions. Default abuse-monitoring logs can retain content. Verify project data controls, data-sharing settings, retention, contractual suitability, and approval for the intended processing before sending real clinical data. No provider project settings were accessed or changed; synthetic transport only.

## Recheck clinical authorization around AI requests (2026-12-31)
Both existing AI routes now revalidate the initially admitted account and caller-scoped clinical profile immediately before provider invocation and again before returning a successful provider result. The same bearer token is used and the quota is charged only at initial admission. A rejected, mismatched or unavailable authorization prevents invocation or suppresses the result, with a fixed no-store error. This adds two Auth/profile checks per successful request. The existing synthetic RLS candidate checks the current Auth session and profile; actual immediate session revocation requires that policy to be installed and verified in an approved isolated environment. This cannot retract information already transmitted to the provider, guarantee uninterrupted authority during network I/O, or enforce patient-level authorization over caller-supplied free text. No active database or provider configuration changed, and tests use synthetic data only.


## Read-only hosted configuration review and client environment guard
The existing pilot project security advisor reported three warnings (legacy privileged login function callable by anon and authenticated, mutable search path on intake update trigger). The existing reviewed `proposed-policy.sql` and `test-rls.mjs` already address these exact warnings; no active DB changes made. Do not revoke legacy access until the approved backup and coordinated Auth/RLS rollout.
Vercel project metadata (names and targets only, without decrypting/reading secret values) showed `VITE_MEDPLUM_SECRET` configured in medical-care for development, preview and production. The currently inspected `src/medplumClient.js` does not reference this key; actual historical exposure remains unverified. Vite documents that `VITE_` variables are exposed to client code: https://vite.dev/guide/env-and-mode.html. Added a fail-closed startup/build name guard for obvious browser-prefixed secrets (including this exact key, private keys, passwords, service roles and OpenAI API keys). It emits names only, never values. Existing public configuration and server-only secrets remain allowed. This is not a full secret scanner, not proof of leakage, and does not validate key types or provider retention. Before any approved release, owner must review whether the configured value is a real credential, rotate/revoke it if so, remove the unsafe browser-prefixed configuration in a coordinated manner, and confirm integrations still work. No existing env settings changed, no new deployments. OpenAI provider retention/project configuration remains unverified; see https://developers.openai.com/api/docs/guides/your-data.


## Patient-scoped AI proxy authorization candidate
Both AI routes now require the selected patient identifier in a dedicated application-proxy request header. It is not part of the reviewed model payload, never forwarded as provider metadata, and is additionally redacted from free text at the server. The UI discloses this internal authorization transfer. The proxy uses the configured Supabase project and the caller's verified bearer token to fetch only patient ID and access columns; checks exact row identity, existing RLS and independent owner/shared/clinical-admin authorization. Missing, malformed, missing-cloud-record, unrelated, ambiguous or revoked scopes fail closed before provider invocation and are rechecked before invocation and result return. Manual documentation remains available if a patient is local-only or access is unavailable. No schema, live settings or actual patient records changed. This adds an identifier transfer to the trusted application proxy (not the AI model); verify proxy hosting/logging configuration, TLS and data-processing approval before enabling. Free text can still be pasted from another source: authorizing a selected patient does not prove arbitrary narrative belongs to them. Staged actual gateway, revocation, provider-retention and clinical fidelity review remain blocking gates. Synthetic regression tests only.


## Explicit AI transport origin boundaries
Production frontend requires a separately configured, exact HTTPS `VITE_AI_TRUSTED_ORIGIN` (origin only, no path, credentials, query or fragment) matching the request origin, before reading the session or attaching bearer/patient headers. No fallback to arbitrary HTTPS or implicit same-origin destination. Explicit development exception is loopback AI proxy port 3001 only. Server browser-origin policy requires explicit `ALLOWED_ORIGIN` (one or comma-separated exact HTTPS frontend origins); missing/invalid/wildcard configuration blocks AI routes, not health checks, and unapproved origins are denied before authentication and clinical parsing. The explicit development mode permits known loopback frontend ports 5173/4173 only. Non-browser clients with no Origin remain subject to mandatory account/patient/rate checks; CORS is not authentication. No actual service origin was verified or configured; this is fail-closed code, not an approval of any live host. Before release, owner must independently confirm the actual AI proxy host, allowed frontend origins, log/data controls and set the new configuration, then verify on isolated synthetic staging. Local/manual documentation remains available. No live env, DB or deployment changes.

## Reject incomplete or refused clinical AI responses
Both routes share a provider transport that now accepts only one nonempty assistant text completion with `finish_reason: stop` and no refusal or tool/function calls. Token-limit truncation, content filtering, refusal and unexpected response shapes return the existing fixed error instead of partial content; manual documentation remains available. Existing provider storage and payload restrictions are unchanged. This detects transport-level completion only, not medical accuracy, omissions within a normally stopped response, or clinical approval. Synthetic regression tests only; no real provider calls. See OpenAI's completion response reference: https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create.

## Foreground-only browser dictation
Browser speech recognition now aborts when the page becomes hidden or receives pagehide, invalidates callbacks before abort, and rejects starts/restarts while hidden. Returning to the foreground does not restart recognition; the clinician explicitly starts and confirms again. Previously finalized or manually entered text stays in the draft. The separate local recording workflow is unchanged. Synthetic component regression simulates visibility, late events and pagehide; real Android and browser-provider behavior still require acceptance. This limits capture lifecycle, not provider retention or audio already transmitted. See https://developer.mozilla.org/en-US/docs/Web/API/SpeechRecognition/abort.

## Browser diagnostic data minimization
Removed raw error objects, error messages, malformed storage payloads and AI endpoint configuration from the reviewed MedicalCare-owned console paths for visit AI, patient storage, cloud queue and patient/Medplum synchronization/authentication. Logs retain fixed operation context, not clinical data or provider diagnostics. User-facing local fallback, durable retry, save/restore and aggregate sync outcomes are unchanged. Regression tests inject synthetic private markers into provider errors/cache content and confirm omission without disabling existing failure handling. This does not establish third-party SDK, browser/network, hosted provider, reverse proxy or historical log retention safety. No live records or logs accessed.


## Explicit provider commissioning gate (review candidate)
Both AI routes now require a server-only, exact `AI_PROVIDER_PROCESSING_APPROVAL=approved` before the JSON parser or provider invocation. Missing, ambiguous or negative configuration rejects with a fixed no-store 503; request headers/body cannot enable it. The health endpoint and local/manual note flows are unchanged. No environment setting was changed; the deployed pilot is not affected by this candidate. A future authorized operator must record actual provider project/model, approved purpose, applicable processing terms, retention settings, logging, permitted data types, and review of all remaining security gates before enabling this switch. It is an explicit administrative acknowledgment, never an independent check of provider settings or regulatory compliance. Only synthetic data may be used in testing. OpenAI's documented data controls distinguish application-state opt-out from abuse-monitoring retention (https://developers.openai.com/api/docs/guides/your-data). The existing `store: false` does not establish zero retention. The switch must be removed/disabled if approval is revoked or provider configuration changes; do not rely on client consent alone. No automatic approval, external data submission, new deployment, or alteration of the active database.
