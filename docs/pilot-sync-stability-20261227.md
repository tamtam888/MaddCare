# Pilot sync stability - 2026-12-27

Scope: isolated branch based on the latest mobile pilot commit. Do not merge or deploy until reviewed. The branch-only Vercel deployment setting prevents automatic Git deployments for this branch. No DB changes or credentials are required by the tests.

## Changes
- Treat a missing record as an ambiguous state, not proof of deletion. Remove it from the active list; preserve the complete local copy, including unsynced changes, in the same account-scoped durable journal and local recovery checkpoint. A bilingual notice reports how many are held. A returning identical authorized cloud copy can clear the hold; a different copy needs review. Legacy local-only records absent from a successful cloud read are held rather than discarded. Do not recreate held IDs from an import or create form.
- Read all patient pages with stable ID order and exact-count checks. A failed, malformed or incomplete read is not used to infer absence.
- Reconcile when the app returns to the foreground, as well as at startup/reconnect.
- Existing clinical records use update-only writes and verify the returned ID; an explicitly new journal entry uses insert-only. Persist the insert intent before sending; an ambiguous insert with no cloud row is held rather than automatically attempted again. A failed/partial batch requires another cloud read before replay.
- Before an existing-record write, read the latest authorized row and compare it against the durable journal baseline. Condition the update on the exact observed database timestamp (including legacy null), and advance the timestamp on successful writes from this client. A changed or missing row leaves the draft pending for reconciliation; no clinical JSON is sent in URL filters.
- Retain the existing encrypted export and distinguish recovery-only records from active care. Imported recovery archives retain the hold marker.

## Validation and remaining release gates
- Existing tests plus new synthetic unit/integration tests cover absent clean and edited records, backup, reopen offline, new inserts, ambiguous inserts, failed/incomplete snapshots, returning cloud records, app focus, and an update racing a deletion.
- Validate in a separate Supabase test project with two synthetic therapist accounts/devices and realistic RLS and RPC policies. Never use real clinical data.
- Test device reload, offline edit, deletion on the second device, return to the first app, and encrypted archive verification. Review held records without automatically re-creating them.
- This does not establish that an absent row was actually deleted, nor guarantee a transactional snapshot across paginated reads. The timestamp-conditional update reduces the read/write race for this client; a dedicated server-owned revision and deletion protocol are still needed for complete multi-device protection, including callers that do not advance the timestamp. Live gateway behavior remains unverified.
- A held record with different remote data needs manual review; no automatic overwrite or new conflict-resolution interface is introduced. Local IndexedDB is not itself encrypted by the encrypted-export mechanism. Authorization, RLS, Medplum, MaddVideo, AI privacy and mobile device tests remain separate gates.
