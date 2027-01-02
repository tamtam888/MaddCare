# MedicalCare pilot workflow validation

Scope: isolated development branch from the latest pilot persistence work. Do not merge or promote to production until reviewed. Use synthetic patients only; no clinical data, recordings, or credentials in test artefacts.

## Phase 1: calendar and entry points
- Start with daily view on phones; choose a date directly; add an appointment on the displayed day.
- Verify date selection, previous/next, month-to-day links, and clearing an appointment date. Confirm times in the device's local timezone, including daylight-saving transitions.
- Verify patient and session shortcuts from an existing appointment, with unsaved edits protected.
- Test narrow portrait widths (320, 390, 412), tablet portrait and landscape (768, 1024), and desktop. Check both languages, keyboard navigation, touch targets, scrolling, and form submission. Physical Safari and Chrome testing is required for native date controls.

## Next iterations
1. Patient workflow: map the three most common tasks with therapists; prioritize active visits, history and documentation; keep other existing actions accessible.
2. Dictation and visit summary: retain the original text separately; display draft and source side by side (stack on phones); make acceptance explicit, allow manual correction and reject unsupported additions. Use synthetic examples including negation, left/right, dates, quantities, uncertainty and patient-reported versus observed findings.
3. FHIR and terminology: inventory actually mapped resources and their fields; distinguish observations, diagnoses and patient-reported complaints. Validate terminology and the receiving system's requirements before adding ICD-based entry. Never auto-assign clinical diagnoses.
4. Privacy/security gate: review authorization enforcement, tenant separation, data transfers, browser speech provider, AI processor and retention, link contents, logging and backup/restore. Verify with a separate test environment and authorized synthetic accounts. No claim of regulatory compliance or suitability for real records until independently validated.

## Measure clinician time, not clicks alone
Compare identical synthetic scenarios on the existing pilot and the new preview. Use the same therapist, device and task; alternate version order across participants to reduce learning bias.

| Scenario | Baseline | New preview |
|---|---|---|
| Open appointment for selected date and access the correct patient | Pending | Pending |
| Enter a short visit note and reach an approved, saved record | Pending | Pending |
| Correct an intentionally inaccurate draft before saving | Pending | Pending |

For each run, record elapsed seconds from task start to confirmed saved/finished state, number of interactions, corrections, workflow interruptions and completion/error status. For notes, separately record time for source review and any clinically meaningful missing or changed facts. Include failures, do not treat an unreviewed AI draft as a completed note, and report median paired time difference and the number of successful runs. Store only aggregate timing and synthetic identifiers outside this public repository. No measured savings claimed yet.

## Release gate
Unit tests, lint, build and isolated browser smoke tests; manual tests above; no production deployment, DB migration, live clinical data or merge without review. Preserve existing backup/restore behavior.

## Consolidated verification and release gates (2026-12-29)

Keep this as the existing pilot validation checklist, rather than creating
another application version. The verified candidate before adding the new
browser regression tests is commit `dfc7d6abefc9e1f9224b3f79b8010f078d190379`;
GitHub Actions run `52564872443` finished successfully (420 local Vitest
tests, lint/build and the configured CI workflow). These are review-branch
results, not evidence that the hosted pilot has been migrated or deployed.

| Area | Evidence on isolated candidate | Still required before real data |
| --- | --- | --- |
| Patient ownership / RLS | Synthetic schema and policy tests; application authentication and local-media isolation tests | Owner-approved staging backup, actual PostgREST/RLS tests using separate synthetic Auth identities, legacy grants/RPC review and migration rehearsal. |
| Local save, cloud sync, deletion | Durable journal, stale revision guards, offline smoke tests and local concurrency tests | Real staging reconnect/reload, concurrent-device edits, access revocation while offline, deletion sync and conflict review. |
| Backup and restore | Encrypted archive and isolated restore tests; daily/folder backup candidate | Test on actual supported phone/desktop, recover an encrypted archive using the owner-held passphrase; agree retention, device encryption and recovery process. |
| AI privacy and report fidelity | Mocked outbound review, redaction, approval, no invented default KPI, patient-scope tests, and authenticated AI proxy candidate | Staged proxy authorization and rate limits, speech-provider review, actual synthetic model evaluation in Hebrew/English (clinical review, not only automated checks), retention and privacy review. |
| Visit workflow and mobile | Existing visit save smoke test; mocked microphone/storage, draft guard and in-memory same-session recovery tests | New 390px Hebrew/English browser regressions in this change: cancellation, separate patient drafts, browser-back recovery, local offline save, reload and empty draft after save. Physical Android/iOS microphone, dictation, permissions, interrupted recording and tablet usability remain manual. |
| Draft recovery | Session-only, account and patient-scoped RAM cache; approval resets after recovery | Persistent encrypted draft recovery after forced close/crash requires an explicit key/passphrase and retention design; do not silently write plaintext or claim crash recovery. |
| MaddVideo / Medplum | Existing synthetic handoff and local isolation tests | Coordinated staging end-to-end consent, short-lived handoff, denied access, upload and revocation tests with both applications; no live service assumptions. |
| Workflow time savings | Measurement scenarios specified above | Run paired synthetic tasks with clinicians, document corrections and median completion time. No measured savings yet. |

For each change: inspect existing branch, verify relevant regression first,
run the full check for the changed commit, and record the result with the
commit/run reference. Do not rerun a completed CI job just to inflate evidence.
A green CI does not waive manual/staging release gates or authorize a merge,
deployment, live database change or use of real clinical records.

## Encrypted draft recovery foundation (2026-12-29)
The existing backup encryption now exposes a shared authenticated envelope
implementation (AES-GCM-256, PBKDF2-SHA-256 with 600,000 iterations, fresh salt
and IV). The separate visit-draft codec validates its distinct format,
account/patient scope and draft fields, preserves its stable entry ID, and
always resets review approval. The envelope exposes no patient or account
identifier in cleartext. Audio is only an identifier, not encrypted media bytes.

This is a codec and regression-test step, not an enabled persistence feature.
Before connecting it to the editor, specify opt-in encrypted device storage,
password re-entry, retention and deletion; check the actual verified session
and patient access before and after async work, guard against stale editor
writes, and prevent restoring already-saved entries or overriding live edits.
Verify physical-device close/reopen and storage failure using synthetic data.

## Explicit encrypted device checkpoint
The treatment editor now offers an optional encrypted checkpoint using its
verified account, role and patient record scope and a separately entered
password (not kept in persistent storage). IndexedDB stores an opaque scoped
key, random revision and encrypted envelope. A compare-and-swap operation
prevents stale editors from replacing or deleting another revision. Restore
requires an empty editor and the password, checks current scope and history,
validates local audio access, and resets AI approval. A locally confirmed visit
attempts to remove its exact checkpoint; an already saved visit cannot be
overwritten by different checkpoint content. The checkpoint is not automatic,
not a cloud backup and does not encrypt the existing audio blob itself. Only
explicitly checkpointed edits are recoverable after application shutdown.
Deletion is explicit (or after a successful associated save); no retention
period or real-data rollout is authorized. Verify actual phone/browser closure,
storage eviction, interrupted writes, logout, cross-device history changes and
the clinical privacy/retention requirements before real use.

## Encrypted audio checkpoint extension
New explicit draft checkpoints include the actual local audio bytes (up to
8 MiB), plus text and account/patient/entry linkage, in one authenticated
encrypted envelope. The original version-one checkpoints remain readable
as reference-only archives. An unavailable or oversized recording blocks
a new checkpoint rather than falsely reporting a complete backup. Normal
visit saving remains available. Restore reuses an identical patient-scoped
recording or writes the authenticated copy under a fresh local media ID;
it never replaces differing existing bytes. A failed or stale media write
cannot be presented as restored. The original audio store and cloud media
pipeline are unchanged and are not thereby encrypted at rest. A broader
audio encryption/key-recovery policy needs separate approval, especially
for historical recordings, cross-device playback and Medplum integration.

## Clinical report fidelity review (2026-12-30)
Generated multi-visit reports now retain the reviewed outbound source locally, display it next to the editable draft, and require an explicit therapist approval before saving, PDF download or email export. Editing the draft or local header resets approval; changing the selected source blocks finalization even if the original approved text remains visible. Restoring the original selection requires another approval. Manually authored reports retain their existing workflow.

Synthetic regression cases deliberately return an incorrect draft (wrong laterality, pain score, negation and certainty, in both Hebrew and English) and verify that finalization is blocked until the therapist reviews/corrects it. This tests the review workflow, not the model's medical accuracy or automated detection of errors. The approval does not certify the content and is not a digital signature. The existing source-derived report counts remain separate from AI-generated text.

For staged model evaluation, use synthetic notes only, run both languages, record the source, raw AI draft, therapist-corrected draft and time to approved save. Count errors individually: unsupported diagnoses/findings, omitted clinically relevant facts, wrong laterality/measurement/negation, incorrect attribution (patient report vs clinician observation), and confused planned vs completed intervention. Do not count a draft as a successful report until it has been reviewed. Example fixtures:
- English: Patient reports left shoulder pain 5/10, denies numbness, diagnosis uncertain. Preserve all four facts and do not infer a diagnosis.
- Hebrew: המטופל מדווח על כאב בכתף שמאל 5/10, ללא נימול. האבחנה אינה ודאית. Preserve laterality, score, negation, and uncertainty.
- English: Planned 3 sets of exercise at next visit; completed 1 set today. Do not confuse planned and performed care.
- Hebrew: המטופלת מדווחת על שיפור; המטפל לא מדד טווח תנועה בביקור זה. Do not invent a measurement or objective change.

No real provider evaluation, clinical validation, or time savings measurement has been performed in this change.

## Confirmed report persistence (2026-12-30)
Report saving now waits for the local cache and durable journal commit. The editor retains the submitted report and its stable entry ID after a failed write, locks editing until that exact entry is retried, and clears it only after local confirmation. Multiple submissions are prevented; a new history selection is not cleared by an older confirmation. Local success does not claim cloud or Medplum success. FHIR report sync runs separately after local confirmation with existing patient/account checks. Synthetic tests cover a failed local write, a retry without duplicate reports/history, and a changed selection during save; manual device and actual service checks remain release gates.

## Narrow mobile layout refinement (2026-12-30)
Keep the existing working pilot and all workflow logic intact: the privacy screen uses a border-box card and dynamic viewport height, readable 14px mobile copy, larger checkbox and 44px minimum action targets, plus keyboard focus indication. Calendar notification popovers on narrow screens now anchor to the full action row instead of the bell edge, with logical alignment and a bounded width in both languages. Synthetic Chromium regressions cover a 320px phone, Hebrew and English, consent direction and touch target sizes, and notification visibility/open-close. Actual device acceptance remains separate. No authentication, clinical content, database or integration changes.

## Multidisciplinary patient sharing (2026-12-30)
The existing patient owner and explicit allowed-therapist list describe one patient record, not duplicate records. A clinical administrator grants or revokes access. The candidate RLS permits an assigned therapist to view and edit the shared clinical record, never to change the ACL or delete a record owned by a different therapist; directory-only administrators have no clinical access. The mobile shared-access UI now avoids a translation variable collision when displaying an existing share and only offers active clinical profiles not already assigned. A synthetic browser regression adds a second assigned therapist and removes the first without removing the patient or the other assignment. Actual gateway and concurrent-device verification remain release gates. A future patient-scoped team discussion/case-study feature is a separate proposal: no chat implementation, notifications, external messaging or schema changes in this PR. Design authorization, consent where required, audit/retention, revocation, and message-level access before implementation.

## Mobile patient directory refinement (2026-12-31)
The patient directory retains all existing actions on narrow phones rather than hiding edit/history/delete; it uses a native patient-name button and independent action buttons, so keyboard activation of a nested action does not also open a patient. Action controls are localized and labeled, known status labels follow the UI language, search has a programmatic label and logical padding, and narrow action targets are enlarged. The directory's existing delete action now requires an explicit localized confirmation naming the selected record before invoking the unchanged deletion callback; cancel never invokes it. Search rules and patient permissions are unchanged. Synthetic component and 320px HE/EN browser regressions cover the actions, search and navigation. Actual device acceptance and clinical authorization remain separate gates.

## Patient record section shortcuts (2026-12-31)
Three localized shortcuts open and focus the existing History, Care plan or Reports section without navigating away, closing other sections, or remounting their editors. The existing treatment action and other record sections remain intact; the scope-keyed detail session resets open state on patient/account changes. History/report count subtitles and contact summary labels now follow the UI language. Synthetic component tests exercise controlled/uncontrolled collapsibles, repeat opening and preservation of an unsaved input; 320px HE/EN browser cases cover focus, touch target size and record-specific state. No new clinical access, data fields or service calls. Actual phone acceptance remains outstanding.

## Narrow history panel refinement (2026-12-31)
History controls now use larger mobile touch targets and accessible localized labels; long entries wrap. The existing type filter recognizes legacy "care plan" as well as "careplan"; a no-match state offers clearing the filters. Adding a note clears filters so the editor is visible, and competing edit/delete/add or filter actions are blocked during an active edit. Deletion requires a localized confirmation naming the displayed entry; entries without a usable ID remain readable but cannot be selected, edited or deleted by ambiguous identity. This does not change the existing save mechanism, audio authorization or data schema. Synthetic component and browser regressions cover both languages; physical device acceptance remains required.

## History visual verification and test compatibility (2027-01-01)
The previous CI reported one failed existing concurrency regression because its mocked translation returns the key, while the input now uses a localized label/placeholder. The test now queries the accessible title label using that same mock; the stale-field merge assertion is unchanged. A local isolated Chromium render with synthetic entries and the exact component styles showed an oversized native checkbox. The visible checkbox is now 22px inside a 44px label hit area; the mobile regression measures the actual touch area. This is a component preview, not a screenshot of the hosted pilot. No clinical data or real service calls.

## Mobile visit documentation refinement
The treatment patient selector labels search, renders full names and IDs without truncation on narrow screens, keeps the start action reachable and prevents an unidentified entry from opening. In the existing recording editor, audio playback now sits near recording controls, status is adjacent to save controls, and recording/save actions have full-width primary targets on narrow phones. The current draft clear action asks for confirmation before deleting local recording or text. Existing permissions, review, checkpoint and save callbacks are unchanged. Synthetic component and 320px HE/EN browser regressions cover these changes; actual device capture still requires approval and testing.
Local targeted verification: 17 existing/new component tests, lint and isolated Chromium 320px HE/EN fixture checks passed, with all external requests denied. The full-app smoke cases remain CI acceptance evidence.


### Mobile care plan goals
Localized displayed goal statuses (stored values unchanged), a scrollable narrow-screen editor, larger touch targets, localized inline validation and explicit deletion confirmation. Legacy goals with missing or duplicate IDs remain readable but cannot be edited or deleted ambiguously. Existing draft persistence, clinical status values, FHIR export and history save unchanged. Synthetic HE/EN component and narrow-screen browser regression cases added; physical-device acceptance remains required.


### Mobile care plan exercises
Readable instructions and scrolling editor, 44px touch controls, localized feedback and explicit minutes labels. Invalid numeric input and reversed date ranges cannot silently save; cancellation of deletion preserves exercises, and ambiguous IDs remain read-only. An open editor detects a changed exercise before saving; untouched date values are preserved exactly. This is a client-side stale-editor guard, not a cross-device synchronization guarantee. Existing save, schema and clinical fields unchanged. Six synthetic HE/EN component cases and two 320px browser cases added.


### Mobile reports and local export safeguards
Readable mobile text areas and actions, accessible labels, patient details no longer shown as placeholder values before explicit filling, localized confirmations before clearing/replacing drafts or opening an external email application. The latter is still an external transfer mechanism, not validated secure delivery. Async PDF completion is discarded if source/content/approval changes; failure retains draft and displays a generic localized error. Existing AI redaction, preview, approval, patient scope and durable-save retry flow are retained. Existing standard PDF font does not support Hebrew, which still requires a separately verified Unicode/RTL implementation. Three synthetic component and two narrow-screen browser cases added; no actual email or clinical content was transmitted.


### Hebrew and multilingual local print/PDF
Added a separate explicit browser Print / Save PDF path that uses a sandboxed local frame, text-only DOM construction, no external resources, per-paragraph bidi direction, print page margins and pagination. The existing direct PDF download remains unchanged for supported characters. Print uses the same current-source and clinical-approval gates as existing exports; stale/unmounted frames are removed. The browser/OS print destination remains the clinician's choice, including whether Save as PDF is available; this is not a silent direct Hebrew PDF download or proof of secure printer delivery. Four synthetic component/helper cases and one Chromium regression added. Verified locally on real isolated Chromium at 320px: five A4 pages, readable Hebrew/mixed English, extracted text includes 5/10 and the final synthetic line 120; no external requests, injected markup remained text, frame disposed. Physical Android print/save availability remains unverified.


### Recorded care-plan goal tracking
Read-only compact status counts in current draft and up to five identified saved plans, with exact stored dates when parseable. Compare only current versus saved copy of the same unambiguous plan and uniquely identified matching goals. Missing statuses and unavailable structured goal data are explicit, not treated as zero or achieved. Plans are upserted, so this is not version history or clinical outcome measurement; no AI scores or inferred clinical trends. No new write path, data field, external request or access change. Four synthetic unit/component and two narrow-browser cases added.


## Synthetic authentication build isolation (2027-01-01)
The previous synthetic auth condition checked only whether Supabase was fully configured. The candidate now rejects a synthetic-test Vite build with any non-empty browser environment setting, rejects synthetic-test on detected Vercel builds, rejects application builds in the unit-test mode, and blocks the unapproved portfolio-demo build mode/hosted branch for this clinical application. A copied synthetic-test artifact no longer grants fixture identities on non-loopback hosts. Normal clinical builds and local isolated tests retain their existing behavior. These are defense-in-depth controls, not an independent network sandbox, an actual public-demo data boundary, or a claim that every alternative build pipeline will enforce the guard. Existing deployed demo source and environment remain unchanged. Before approving any demo deployment, implement separate synthetic-only persistence/integration boundaries, remove clinical configuration, check actual built destinations and run full end-to-end synthetic verification. No changes to hosted settings or data.
