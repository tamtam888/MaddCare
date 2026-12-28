# Media-inclusive encrypted recovery review (not active)

The existing patient checkpoint encrypt/decrypt and folder backup behavior are
unchanged. The candidate reuses its AES-256-GCM, fresh random salt and IV,
PBKDF2-SHA256 key derivation and existing base64 helpers; no new encryption
algorithm or provider was introduced. The outer review-format marker is
intentionally not accepted by the old restore API, so a media archive cannot
normally be mistaken for a complete patient-only restore. The inner authenticated
payload also contains a media-format marker and the exact account scope.
No app-release branch, live database or deployment is created by this work.

## Review path
1. Obtain the existing verified daily checkpoint for the authenticated account,
   including its previous checkpoint and pending journal. Bind the exact scope
   with the existing account-scoped key. A boolean or client-supplied string is
   not proof of account verification: the future trusted adapter must check
   the verified identity, active role and reviewed RLS.
2. Enumerate referenced local audio across current/previous checkpoints and
   pending baselines, and enumerate documents by each unique Medplum patient key.
   Collect file IDs, metadata, actual byte sizes and SHA-256 hashes through the
   scoped read-only adapters. Do not silently omit missing files or guess an
   ambiguous patient mapping.
3. Recheck account and patient access before reading, after async operations and
   before returning the encrypted archive. Read each candidate again and verify
   metadata, byte size and digest against the manifest. Encrypt checkpoint,
   manifest and actual media bytes together using existing local encryption.
   Return no successful archive if any required file is missing or mismatched.
4. Decrypt in memory, authenticate the ciphertext, verify the exact account
   scope and current patient access, validate every reference and file digest.
   Return a review-only object, not a database import, and do not log plaintext.
5. Before activation, implement trusted adapters against the existing scoped
   audio/document stores and verified patient cloud membership, check a consistent
   checkpoint/inventory revision and compare document inventory again at commit.
   Do not claim complete backup if the inventory adapter omitted documents.
   Test durable encrypted export, interrupted write, quota, resumed restoration,
   conflict checks, add-only transaction/rollback, and read-back verification.

## Limits
The proposed memory review cap is 8 MiB for checkpoint plus media bytes and a
24 MiB base64 ciphertext cap; base64 and Web Crypto still use additional memory.
Large recordings require a streaming/chunked encrypted export design before
mobile rollout. External URLs, MaddVideo cloud recordings, unlinked legacy
blobs, and unapproved or revoked patient records are not fetched by this
candidate. Existing patient-only offline backups are unchanged; the media-review
path requires current authorization (not available offline if it cannot be
verified). No automatic import, legacy deletion, cloud write or file export
is performed. The existing backup does not yet include media in the live UI.

## Verification
Synthetic tests exercise collection, encrypt/decrypt round trips with exact bytes,
wrong passphrase, tampering, scope mismatch, permission loss, missing/ambiguous
files, byte size/hash checks, previous checkpoint and pending audio references,
oversized media and backward compatibility with the existing checkpoint API.
Existing browser tests still await a successful Chromium run.
