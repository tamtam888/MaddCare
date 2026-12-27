# Pilot local account isolation (not deployed)

## Scope and change
The current app already gates clinical hooks on verified identity and remounts
the clinical app when the verified account or role changes. The shared
patient cache and localStorage fallback were still global; the pending journal
and daily/folder backup scope used only therapist ID and role.

This change uses the verified Auth user ID, therapist ID, and clinical role
as the production scope. The patient cache, pending journal and fallback backup
are written into separate keys for that scope. Daily checkpoints and encrypted
folder backups use the exact same scope. Existing atomic cache+journal writes,
cloud reconciliation, and intentional empty snapshots remain unchanged.
In-flight saves retain their original captured keys, and delayed reads cannot
populate a changed account. No browser flag establishes a production identity.
The established synthetic-test build retains its legacy fixture keys.

## Legacy recovery is a mandatory rollout gate
Legacy keys are left untouched, including the shared IndexedDB cache, historical
localStorage backups, therapist-ID-only pending journals and daily checkpoints.
They are not automatically imported into a verified account: the legacy
data predates verified Auth binding. Old encrypted exports also have the old
scope and cannot be restored directly into the new one.
Before deploying, create and verify an external backup; review every legacy
pending record and its ownership with the administrator using synthetic data.
Develop and test a reviewed, additive migration that preserves journal baselines,
conflicts, audio references, and intentionally empty snapshots. No legacy key
may be deleted or rewritten until recovery is verified and the owner approves.
For a new scope without a cache, the app starts empty and loads authorized cloud
records after reconnection. Unsynced legacy records are preserved but will not
appear automatically. Do not enable this change on the active pilot until the
migration strategy is approved and tested.

## Remaining boundaries
This is application-level cache isolation, not encryption at rest or an OS-level
boundary. Same-origin scripts, browser developer tools, extensions, or a shared
OS account may still access browser storage. Local audio and document stores
currently have global ID-based access and are not fixed here. Inventory unused
legacy storage utilities and verify Medplum session isolation, service-worker
caches, offline account switching and multi-tab concurrency. Do not deploy until
these and the live RLS/account mapping are verified. No live data was accessed
or modified in this task.

## Tests
PatientAccountIsolation.test.jsx uses production-path verified-identity stubs,
a synthetic IndexedDB adapter and real jsdom localStorage. It covers account
switching with pending edits, role and account reassignment, delayed loads,
forged local flags, preserved legacy records, and no legacy fallback. Existing
patient persistence, concurrency and backup-folder tests remain in place.
Manual browser testing with separate synthetic accounts is still required.
