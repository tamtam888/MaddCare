# Legacy local recovery preview (review only)

This candidate is deliberately isolated from live clinical routes, storage and
databases. It makes no changes to the source archive, destination, cloud, or
existing backup restore API. It does not authorize a migration on its own.

## Review flow
1. Verify external encrypted backups of the legacy patient cache and pending
   journals, media metadata and media blobs, including the last completed
   checkpoint. Inventory source SHA-256 and byte counts; encryption and verified
   backups of media still need a separate implementation. Never log clinical data.
2. A trusted administrator must verify current Auth account binding, active
   profile, role, current patient ownership and Medplum patient mapping from
   authoritative sources, with reviewed RLS. A client-supplied object or the
   legacy therapist ID alone is NOT proof of ownership. No real data or live
   accounts have been read during this review.
3. Explicitly approve the patient IDs to review. The candidate only considers
   the same legacy therapist/role scope and records whose original and current
   owner match the independently supplied target. A clinical admin does not
   automatically receive copies of every other therapist's local records.
   Local-only or reassigned records, ownerless data, shared-patient data and
   unscoped caches require manual review. Do not manufacture authoritative
   assignments from legacy data.
4. Generate the read-only plan with current destination cache, pending, audio and
   document IDs. Patient or pending collisions are held, not overwritten. The
   plan preserves legacy revisions, baselines, insert intent and flags each
   candidate recovery-only. No automatic inserts, updates or cloud replay.
   Missing, orphan, duplicate-reference, removed or conflicting media are held.
   Documents require a matching independently verified Medplum ID. Intentionally
   empty current snapshots do not revive previous records.
5. Optionally prepare an in-memory bundle using the exact verified archive bytes,
   a trusted decrypt/parse adapter and read-only media readers. All eligible
   files must match the independently reviewed manifest digest and size before
   the bundle is returned. No files are written. A proposed 32 MiB input-byte
   review limit reduces mobile memory exposure; larger archives require a
   streaming encrypted staging design. This is not an importable archive.
6. Before any real migration, build encrypted persistent staging and an
   idempotent no-overwrite activation transaction/rollback process. Verify
   current account identity, assignment, authorization, source hashes and
   destination conflicts AGAIN immediately before activation. Resolve every
   held record, including media missing from candidates; do not mark a patient's
   recovery complete merely because the patient metadata was eligible.
   Preserve source and quarantine until verified end-to-end and approved.

The older global browser cache and plain historical localStorage variants
lack the verified per-user checkpoint scope. They are not read by this
candidate. Use a separate administrator-reviewed export and reconciliation
workflow after backing up the source. Never silently relabel legacy or encrypted
backup scope to bypass the existing restore validation.

## Verification
Run `npx vitest run docs/local-recovery-review/legacyRecoveryPlan.test.js`.
Synthetic fixtures cover current ownership, account and role change, unverified
and missing ownership, pending edits, destination collisions, missing or
ambiguous references, malformed data, intentional empty snapshots and
integrity checks. Actual legacy storage extraction, encrypted staging,
resumable migration, manual recovery and end-to-end device verification remain
rollout blockers. Existing browser test execution was blocked by missing
Chromium in the local environment; the CI test remains configured.
