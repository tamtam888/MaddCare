# MaddVideo pilot security review (not deployed)

Scope: MedicalCare pilot only; MaddVideo pilot-therapists-v1 inspected read-only.
No live patient rows, media files, or media endpoints were accessed in this review.
No database, storage, deployment, branch merge, or production settings changed.

## Findings and scope
- MedicalCare's PatientDetailsPage, PatientsPage, MediaPage and AppointmentDrawer launch external workflows with patient identity and therapist context in URL parameters. The receiver depends on this context today; removing it unilaterally can break registration, Intake and patient linking.
- MaddVideo's currentTherapistStore and patientBridgeStore treat URL/local persistence as identity and membership. Intake and session stores have unscoped record-ID operations. Admin pages rely on a local flag. These are not authorization boundaries.
- The media list and upload server handlers use privileged storage access without independently authenticating the calling therapist or checking patient membership. Signed links must be issued only after verified authorization. Upload also needs validated content, size and server-controlled storage paths.
- MedicalCare has consent controls on several launch screens, but UI controls alone do not enforce consent at the server. The calendar launch now checks explicit consent on this review branch (not deployed).
- Intake sync must use verified identity and the reviewed RLS policy; current integration compatibility needs end-to-end verification before rollout.

## Candidate
mediaAuthorization.js is an isolated server-side review candidate, not an active route.
It validates a MedicalCare pilot Auth token, trusted role/active claims, current profile,
and patient ownership or explicitly authorized sharing using a user-scoped client.
Clinical admin may access every patient; system_admin is denied clinical media access.
No caller-provided role, therapist ID or membership list is trusted. Capture and upload
also require current dated video consent. The authoritative consent field mapping and
query projection must be verified against the actual schema in an isolated environment.
Policy for historical playback after consent revocation remains an explicit review item.
The configuration gate requires an explicit boolean true; it is not proof of RLS
installation. The module is deliberately disabled until the reviewed RLS is validated.

## One-time handoff candidate
handoff.js reuses the media authorization candidate (inject createMediaAuthorizer).
It issues a cryptographically random 256-bit code with a maximum lifetime of 60
seconds, stores only its hash, and returns a configured HTTPS receiver URL with
the opaque code in a fragment, not in a query string. The receiver must independently
sign in to the same trusted MedicalCare Auth; no bearer token is passed in the link.
The code binds the specific patient, mode, language and verified user/therapist.
Redemption rechecks current membership, clinical role and dated video consent.
The PostgreSQL adapter in handoffStore.js atomically deletes the matching unexpired
row before returning the workflow context. The SQL is a private-schema prototype;
no live migration was generated or applied. Expired rows must be purged on schedule.
A dedicated restricted backend database role and verified private schema configuration
are required before integration; never allow browser access to this store.

The caller cannot choose the redirect host. Deployment configuration must use an
explicitly approved isolated receiver URL, never the existing public deployment.
Future endpoints must accept POST only over HTTPS, enforce origin/CSRF protections
appropriate to the authentication transport, rate limit, and set Cache-Control:
no-store. Do not log codes, tokens, or patient identifiers. The receiver must clear
the fragment immediately, retain the code in memory only and use POST to redeem
with its independently verified session. If authentication or redemption fails,
show a localized retry message; never fall back to legacy unverified links.
No patient details are returned by the handoff other than the authorized ID needed
to load workflow context. Every subsequent media/data request needs separate checks.

The complete new path is not connected to either application yet. The legacy four
launchers remain intact to avoid breaking the existing workflows. Before enabling,
wire both apps together and verify the current consent mapping and persistent store
under actual reviewed RLS in an isolated environment. The 60-second lifetime is
a proposed safety default; require a fresh launch if login exceeds it.

Tests: `npm ci --prefix docs/rls-review --ignore-scripts` then
`REQUIRE_HANDOFF_DB=1 npm exec -- vitest run docs/maddvideo-review/handoff.test.js`.
The database tests use the existing pinned PGlite dependency. They verify atomic
redemption, expiry cleanup, and denial of direct private-schema access. CI explicitly
requires these tests after installing the isolated dependency.

The composed integration rehearsal also executes the actual guarded MedicalCare
RLS candidate, media authorizer and private handoff store together. It uses a
test-only adapter for Auth and PostgREST, but profile and patient reads execute
as authenticated SQL under simulated JWT claims. It verifies unrelated
therapist denial, clinical versus directory-only admin, HE/EN workflow context,
cross-user and replay rejection, consent withdrawal, share removal and session
revocation before redemption. This validates the current candidate's SQL
projection against synthetic data with the existing consent field names. It
does not verify real PostgREST syntax, the live token gateway, the receiver UI,
media upload/list/signed URL routes, or concurrent revocation between the final
authorization check and an actual media operation. Every downstream operation
must independently authorize at the point of access. No live service was called.

## Test and rollout plan
1. Verify backups (MedicalCare and separate MaddVideo storage), Auth account mapping,
   ownerless synthetic rows, and RLS against isolated synthetic users. No live migration
   until owner approval.
2. Replace URL-derived identity with a verified session and a short-lived, single-use
   opaque server handoff. Exchange via POST; do not place bearer tokens, patient names,
   identifiers or lists in links. Validate destination and replay protection. Preserve
   the four existing workflow entry points and language support.
3. Integrate server authorization before every media list, signed-link, upload and capture
   operation; check current consent for capture/upload. Validate content and storage
   paths, minimize signed-link lifetime, and scope local stores/caches by verified user.
   Secure Intake and clinical vs operational admin routes. Fail closed on uncertainty.
4. Test with synthetic therapist A, therapist B, clinical admin, operational admin,
   anonymous user, revoked consent/access, account switch, offline/reconnect and both
   HE/EN workflows. Confirm existing recordings and Intake are preserved.
5. Obtain approval before modifying either active database or deploying either app.
   The review code is stored only in MedicalCare's existing isolated security branch.

## HTTP and browser contract candidate (2026-12-30)
`handoffHttp.js` is an unmounted Fetch Request/Response adapter. It is disabled by default and requires exact HTTPS API, MedicalCare and MaddVideo origins and an injected shared admission control using a trusted gateway key (not request-provided identity or patient data). Issue and redeem each accept only their own origin, POST JSON and a Bearer header. The adapter rejects extra body fields, query strings, unsupported encodings, oversized bodies (2 KiB cap), and missing admission control; it uses fixed generic errors, no-store, no-referrer, and narrowly scoped CORS without credentials. The deployment adapter still needs a trusted origin/HTTPS mapping, real distributed limiter, request timeouts and sanitized infrastructure logs. CORS is not authentication; the already reviewed handoff service rechecks access and consent.

`handoffClient.js` is a browser contract, not wired into the app. It issues only the scoped patient/mode/language payload, validates the configured receiver and opaque fragment, and never puts tokens into links. The receiver bootstrap must call it synchronously before third-party scripts/analytics, use history.replaceState to clear query/fragment, and keep the code only in a one-attempt memory closure; no localStorage, sessionStorage or legacy fallback. It independently obtains the receiver's current clinical session, checks account epoch before/after async steps, and drops context when the account changes. Lock/unmount must discard the closure and clear the displayed context; downstream media endpoints still need authorization. If the code expires during login, start again from MedicalCare.

Eight dependency-free Node tests exercise the candidate HTTP and browser contracts together with the actual handoff service and a test-only memory store (synthetic identities, no real network, RLS/database or media). The existing isolated PostgreSQL/RLS tests remain the evidence for atomic storage and policy. This is not a deployed or fully integrated secure path. The four existing launchers and the separate MaddVideo repository remain unchanged; coordinated staging, consent and storage review, downstream authorization, actual browser/bootstrap testing and explicit owner approval are required before activation.

## Private media read contract (review candidate, 2026-12-30)
The read-only receiver source review confirmed that the existing list route returns storage paths and one-hour signed URLs, and the upload route also issues one-hour signed URLs. `mediaRead.js` is an unmounted alternative: a patient-scoped catalog adapter using the reviewed patient_media fields, no signed URLs or storage paths in list responses, and authenticated bounded byte-range playback (maximum 4 MiB per response). The candidate checks verified clinical identity and patient membership before lookup, again after lookup, and again after fetching the bytes before returning them. It denies inconsistent patient/record/path association, unsupported MIME, invalid byte counts, unauthorized actors, and storage errors. Authorized list metadata retains the original display name and timestamp in the private response only. Existing media is not modified or deleted. The explicit historicalReadPolicy setting requires current consent in this rehearsal only; it does not decide whether existing recordings may be read after consent withdrawal in the eventual production policy. That decision needs clinical/privacy approval. Legacy paths and formats that fail validation need inventory/compatibility review, not automatic deletion.
The private byte adapter still needs real storage-bound range reads, verified MIME/size and object integrity, authenticated browser/HTTP transport, request admission/timeouts, infrastructure log redaction, and end-to-end browser playback including seek and large videos. Nothing can revoke bytes already delivered, and revocation can race with the final response. Eight synthetic Node checks execute the candidate with the actual media authorizer using mocked Auth, catalog and private bytes; no real media, database, URL or credential is accessed. The current MaddVideo route and repo remain untouched, including upload and existing signed URLs. A coordinated staging integration and explicit owner approval are required before activation.

## Private media upload contract (review only)
`mediaUpload.js` is an unmounted staging candidate. It verifies clinical identity, patient membership and current dated consent before consuming the file, then rechecks access after inspection, before storage, before publication, and before returning success. It bounds the body (proposed 32 MiB maximum per request, lower configurable), checks declared size/type and common signatures, and requires an injected full-file sandboxed parser/scanner before any write. Signature checks alone do not prove a media file is safe or valid. It creates a random server-controlled path under the authorized patient; original names are protected labels only. No overwrite or storage URL is allowed. The injected private storage adapter must enforce create-if-absent and integrity. The staging adapter must atomically reserve a unique operation ID scoped to the verified account/patient and content fingerprint, publish only the matching pending entry after successful storage, and return the same media ID for a matching already-published retry. Pending/conflicting retries fail closed; uncertain outcomes stay private for controlled reconciliation, never automatic deletion of existing recordings. Publication/revocation cannot be made atomic across separate live systems by this candidate.
Nine synthetic Node tests exercise the contract with the actual candidate authorizer, test-only reservation map, synthetic byte signatures and injected inspection/storage; no real file, network, media parser or storage is used. Real persistent reservation/publication adapter, hidden pending objects, isolated storage bucket, integrity checks, full format validation/scanner, HTTP request-size enforcement and timeouts, reconciliation after interrupted upload, normal browser recording/capture and replay across devices still need coordinated staging and approval. Compatibility of historical and larger recordings must be measured before adopting the proposed cap. No change to the active MaddVideo upload endpoint or existing MedicalCare local audio workflow.

## Persistent upload staging rehearsal (2026-12-31)
`upload-stage-store.sql` defines a private synthetic-only schema guarded by an explicit review setting; it is not a deployment migration. It enforces unique upload ID/path and verified account/patient/operation binding, file path/type/size constraints, and a published-only private view. `uploadStageStore.js` implements atomic reservation (unique constraint, no overwrite), exact-match publication and a read adapter over the published view. Identical completed retries return the original ID, pending retries remain blocked, and conflicting content is rejected. No cleanup, deletion or automatic publish of uncertain objects is included. The publish call is trusted backend-only and requires a preceding successful verified storage write; SQL cannot independently prove bytes in a separate object store. Dedicated least-privilege server grants, private storage integrity, reconciliation policy, and legacy catalog mapping remain integration gates. The adapter expects READ COMMITTED against the same authoritative database.
Five local Node tests execute actual PostgreSQL-compatible PGlite on a temporary path with synthetic data, including parallel reservations, exact binding, browser-role denial, actual upload/read candidates with mocked storage and inspection, and pending/published state across close/reopen. No hosted database or media access. This is not a multi-process production database test or an actual storage scanner; tests simulate the external service. Existing `patient_media` and the live routes are unchanged.


## Handoff receiver cancellation (review candidate, 2027-01-01)
The earlier receiver discarded only the unredeemed code; an in-flight redemption could still return patient context after a receiver unmount/close if the account epoch had not changed. The candidate now owns an AbortController for the single attempt, forwards the caller signal, aborts on discard, and checks cancellation after session resolution, network response, response parsing and at the receiver return boundary. Even an adapter that ignores the abort cannot deliver a late context. Duplicate redemption cannot take ownership of the first attempt. Three added synthetic checks cover discard during session lookup, transport, response parsing, caller abort and duplicate attempt. A request already processed by the server may consume the one-time code; do not retry it or fall back to legacy URLs. This does not clear already delivered context or revoke bytes already returned. Actual receiver integration must invoke discard on lock, patient change and unmount, clear rendered context and cancel downstream requests; mobile browser, consent and real staged gateway tests remain outstanding. No change to live launchers or the MaddVideo repository, storage or deployment.


## Media transfer cancellation hardening (2027-01-01, review only)
The upload reader now cancels a stalled pending native ReadableStream read on request abort, releases the reader, rejects before inspection/reservation/storage and does not wait on a potentially stalled producer cancellation. Oversized/invalid bodies also cancel without waiting. Media list and playback check cancellation before authorization, after async catalog/authorization stages and after private byte retrieval; playback forwards an optional signal to the storage adapter, and late responses return fixed no-store 409 without metadata or bytes. Four additional synthetic regression cases cover stalled uploads, oversize cancellation, pre-aborted reads and cancellation during catalog/storage calls. Existing current-consent, ownership, retry and bounded range checks are preserved. This does not provide an end-to-end deadline for all future adapters, cancel an external adapter that ignores signals, erase already delivered bytes, or undo completed publication. Actual HTTP adapter must pass the request signal and enforce deadlines, including upstream provider/storage/inspection operations. Actual mobile/browser interruption and authorized staging remain required. No live services, data, credentials or deployed route changes.


## Media HTTP adapter (unmounted review candidate, 2027-01-01)
The new mediaHttp.js Fetch adapter composes the current private list, bounded byte-range play and upload services. It is disabled unless explicitly configured with exact HTTPS API/receiver origins, trusted gateway admission and services. Only POST is accepted; strict preflight, bearer shape, identity encoding, no query/fragment, allowlisted JSON (2 KiB), raw upload metadata headers and declared length bound, and no-store generic errors. The upload service must independently enforce the same or lower bound for chunked bodies. No caller-provided identity, storage path, redirect or signed URL is accepted. The clinical service still verifies membership/consent; CORS and header shape alone are not authorization. The adapter forwards request cancellation, imposes a bounded overall response deadline (default 30s, configurable to 120s), and rejects late responses even if an adapter does not resolve. Underlying dependencies must support independent timeouts/cancellation; a response timeout cannot undo a completed write or stop an uncooperative dependency. Keep pending/ambiguous upload reconciliation and no automatic deletion. Browser playback must use authenticated bounded requests; a native media element cannot attach arbitrary Bearer headers by itself. Actual HTTP hosting, trusted admission/rate limits, validated storage and inspector adapters, protected receiver UI, real staged browser tests and coordinated approval remain required. No routes mounted or live configuration changed.
Six synthetic Node tests cover composed upload/list/play with injected test-only auth/catalog/storage, consent revocation, input and origin denial, preflight, deadlines and client abort. Added to existing CI. No real media, keys, services or database accessed.


## Private media browser client (unmounted review candidate, 2027-01-01)
A patient-bound client now composes the media HTTP candidate from the receiver side. It requires an exact configured HTTPS API origin and a verified actor/epoch, gets a current session for each request, rejects account changes, cancellation and expired/mismatched credentials, and forwards only allowlisted list/range/upload fields. No patient ID/token in URL, storage URLs, cookies, redirects, cache, legacy fallback or persistent storage. The client validates response shape and bounded length, exact byte-range/total/type, and disallows unexpected metadata. Native response streams and pending requests cancel on dispose/caller abort/deadline; late responses are discarded even if the adapter ignores cancellation. Upload uses a caller-retained stable operation ID and raw bounded Blob; no automatic retry or overwrite. Six synthetic local tests compose the actual HTTP/read/upload candidates with injected mock auth/storage, verify Hebrew labels, revocation, invalid responses, account changes and interruption. It returns bounded bytes rather than wiring native playback, seek/streaming, video UI, or persistent state. Receiver integration must create it from an authorized handoff, dispose on lock/unmount/patient switch, clear rendered media/metadata and revoke any UI-created object URLs. Previously delivered bytes and in-flight server writes cannot be undone by disposal; actual network, storage, browser/device and authorized staging verification still required. No change to active applications or deployment.
