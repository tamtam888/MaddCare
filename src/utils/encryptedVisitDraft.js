// Recovery codec only: no storage, networking, password retention or clinical
// access decision. The caller must obtain the current verified clinical scope
// and authorized patient, and recheck both after asynchronous operations.
import { sealRecoveryPayload, openRecoveryPayload } from "./encryptedPatientBackup.js";

const FORMAT = "maddcare-encrypted-visit-draft";
const MAX_TEXT = 200_000;
const MAX_CIPHERTEXT = 4_500_000;
const identifier = value => typeof value === "string" && value.length > 0 && value.length <= 2048 && Boolean(value.trim());
const text = value => typeof value === "string" && value.length <= MAX_TEXT;

function validatedScope(scope) {
  if (!identifier(scope?.accountKey) || !identifier(scope?.patientKey)) throw new Error("Invalid draft scope");
  return { accountKey: scope.accountKey, patientKey: scope.patientKey };
}

function validatedDraft(snapshot) {
  if (!text(snapshot?.source) || !identifier(snapshot.entryId) ||
      !(snapshot.audioId === null || identifier(snapshot.audioId))) throw new Error("Invalid treatment draft");
  let reviewDraft = null;
  if (snapshot.reviewDraft !== null) {
    const review = snapshot.reviewDraft;
    if (!text(review?.source) || !text(review?.text) || !["ai", "local"].includes(review.kind) ||
        review.source !== snapshot.source.trim()) throw new Error("Invalid review draft");
    // Approval is never persisted or accepted on recovery.
    reviewDraft = { source: review.source, text: review.text, kind: review.kind, approved: false };
  }
  if (!snapshot.source.trim() && !snapshot.audioId && !reviewDraft?.text.trim()) throw new Error("Empty treatment draft");
  return { source: snapshot.source, audioId: snapshot.audioId, entryId: snapshot.entryId, reviewDraft };
}

export async function encryptVisitDraft(scope, snapshot, passphrase) {
  const payload = { version: 1, scope: validatedScope(scope), draft: validatedDraft(snapshot) };
  const envelope = await sealRecoveryPayload(FORMAT, payload, passphrase);
  if (envelope.ciphertext.length > MAX_CIPHERTEXT) throw new Error("Treatment draft too large");
  return envelope;
}

export async function decryptVisitDraft(scope, envelope, passphrase) {
  const expected = validatedScope(scope);
  // Bound untrusted input before decoding or deriving a key.
  if (typeof envelope?.ciphertext !== "string" || envelope.ciphertext.length > MAX_CIPHERTEXT ||
      typeof envelope.salt !== "string" || envelope.salt.length !== 24 ||
      typeof envelope.iv !== "string" || envelope.iv.length !== 16 ||
      typeof passphrase !== "string" || passphrase.length < 16) throw new Error("Invalid encrypted draft");
  const payload = await openRecoveryPayload(FORMAT, envelope, passphrase);
  if (payload?.version !== 1 || payload.scope?.accountKey !== expected.accountKey ||
      payload.scope?.patientKey !== expected.patientKey) throw new Error("Treatment draft scope mismatch");
  return validatedDraft(payload.draft);
}
