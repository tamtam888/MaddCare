# Staged local media recovery (review only)

This candidate extends the existing encrypted media review archive and existing
verified folder writer. It is not exposed in the application and does not
write to patient stores, restore a clinical record, change Supabase, or deploy.

- Capture a checkpoint and scoped media manifest, verify media bytes, then
  re-enumerate to detect changes before writing.
- Use a fresh random archive filename. Refuse an existing filename; verify
  the actual written file by reopening and decrypting it.
- Reopen only with the same authenticated account/therapist/clinical role scope,
  current patient authorization, folder access, and correct passphrase.
- Preview additive recovery using the established patient recovery planner.
  Hold patient/media conflicts rather than replacing records. No import occurs.
- A failed write can leave an invalid new file; never report success or delete
  the earlier verified archive. An offline authorization refusal preserves it.
- The existing review size limit is 8 MiB of combined checkpoint and raw media,
  with a 26 MiB outer-file read cap. Long recordings require a separately
  reviewed approach. Filename checks reduce accidental collisions; browser
  File System Access does not provide an atomic exclusive-create guarantee.

## Verification

Local Vitest: 244 passing tests, including five new temporary-filesystem tests
on encrypted bytes, reopening and pending edits, authorization failures,
conflicts, failed or corrupt writes, and inventory changes. Folder permissions
and patient access are synthetic adapters. ESLint passed for changed files.

Previous verified GitHub Actions run 52195297391 had four passing Chromium
IndexedDB isolation tests. The new browser test adds real IndexedDB and OPFS
archives, simulated authorization, offline/reconnect, page closure/reopen,
and another account. Local Chromium could not launch (binary missing);
the new browser test needs CI confirmation. OPFS is not the user's real
chosen backup directory.

Before rollout, verify actual device folder permissions including mobile,
live Auth/RLS with synthetic records in an isolated test environment, storage
quotas and long recordings, and design a transactional, additive clinical
restore with safe interruption recovery. Do not treat previews as completed
patient restores.
