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
now use separate account/role database namespaces; see the media follow-up below. Inventory unused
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

## Media follow-up (not deployed)
Audio and document databases use the same verified-account scope as the patient
cache. A different account/role cannot accidentally list, load, overwrite or
delete the previous account's media through normal app operations. Reads check
the captured scope again before returning; old database contents are never
automatically imported. An audio recording captures a write-only scoped writer
before the microphone request, so a delayed stop saves bytes to the originating
account, not to the next one. Preview creation is skipped after unmount or scope
change. Document transactions close their database connections and previews
cancel delayed responses. Document errors use existing bilingual UI conventions.

The original global audio and document databases remain unchanged. Existing
audio/document references may not resolve under the new scope until reviewed
migration copies the bytes and metadata to the verified owner. A recording that
finishes during logout may be preserved as an unlinked blob and requires a
recovery/association workflow; do not claim a saved clinical note in that case.
Disk/quota failures and unsaved text drafts are not solved by namespacing.
Shared-patient media access, revocation, encryption at rest, Medplum sessions
and MaddVideo stores still require end-to-end review. This is not a browser
security boundary against same-origin scripts or device access.

Tests: src/utils/localMediaIsolation.test.js exercises scoped reads, writes,
deletes, stale async operations and legacy preservation with a synthetic IDB
double. tests/pilot-local-media.spec.js exercises real IndexedDB on an intercepted
blank page against an unconfigured local Vite dev server, with external network
requests blocked. The latter is included in pilot CI after Chromium installation.
Local execution of the browser spec could not start Chromium (missing binary and
download denied); its results are pending. Before deployment, require successful
real-browser tests and verify legacy media recovery with synthetic backups.


## Document identity and session lifetime follow-up

A document's account namespace alone does not identify its patient. The normal
document preview, download, deletion and encrypted-review adapter now supply
the exact existing patient key. The document store checks metadata against the
requested patient within the same IndexedDB transaction before accessing or
deleting bytes. Unknown/mismatched keys do not reveal data or remove files.
No new database version, migration or patient key format is introduced.

Media scope also includes the verified identity epoch for asynchronous
operations. A logout then re-login to the same account invalidates old reads
and recording previews, even though the persistent storage key is unchanged.
An outstanding microphone write may still preserve its bytes in the original
namespace for review, intentionally without publishing a stale preview.
Downloads from an unmounted document panel are suppressed.
These checks are not proof of current cloud patient membership, nor do they
prevent direct same-origin IndexedDB access or encrypt files. Patient key
collisions, per-patient audio association, share revocation, legacy media
recovery and storage encryption require additional review before rollout.


## Patient-scoped recordings and shared-access follow-up

New local audio entries store a patient key alongside the Blob in the existing
account database (no new database or IndexedDB schema version). Recording
captures that patient before starting the microphone; normal read, delete,
and write paths check the key, including the encrypted-review adapter and
Medplum attachment lookup. Another patient cannot read, overwrite or delete
the same recording ID. Existing bare blobs are retained unchanged but are
not automatically attributed or played through this new path: review and
recover their associations from verified backups before rollout.

For the normal patient-history playback flow, shared-patient audio requires
a fresh minimal Supabase read of the current patient ID, owner, sharing list
and RLS access; an unavailable service or offline state blocks opening shared
audio, while eligible locally owned records and clinical admin preserve their
existing offline behavior. This gate also runs before shared patient full-sync
and visit-sync entry, and before audio upload. The existing reconciliation
timer checks visible shared patients roughly once per minute while online;
once the patient is removed from the active snapshot, later high-level
Medplum sync steps are blocked and the patient UI is unmounted. A previously
sent request or already downloaded/played audio cannot be recalled.

This is application-level protection for normal paths. Local ownership is
derived from the current patient snapshot, not authoritative proof of
ownership changes while offline. External legacy inline/URL audio has no
new local Blob binding; it is subject to the history playback gate, but server
URL access/security context must be verified separately. Document shared
access, actual MaddVideo/Medplum gateway policies, browser storage encryption
and legacy recovery remain rollout gates. No provider or active DB was used.
