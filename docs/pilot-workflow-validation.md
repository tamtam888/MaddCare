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
