import { captureAudioWriter, loadAudioBlob } from "./audioStorage.js";
import { safeUuid } from "./patientModel.js";

async function sameAudio(a, b) {
  if (!a || a.size !== b.size || a.type !== b.type) return false;
  const [left, right] = await Promise.all([a.arrayBuffer(), b.arrayBuffer()]);
  const x = new Uint8Array(left), y = new Uint8Array(right);
  return x.every((value, i) => value === y[i]);
}

// Reuse a matching original; otherwise restore the authenticated copy to a
// fresh patient-scoped ID, never overwrite any existing media.
export async function recoverVisitAudio(draft, patientKey, isCurrent, {
  load = loadAudioBlob, captureWriter = captureAudioWriter, newId = safeUuid,
} = {}) {
  if (!draft.audioId) return { audioId: null, blob: null };
  const assertCurrent = () => { if (!isCurrent()) throw new Error("Draft access changed"); };
  assertCurrent();
  let existing = null;
  try { existing = await load(draft.audioId, patientKey); } catch { /* Legacy or inaccessible local copy. */ }
  assertCurrent();
  if (!draft.audioBlob) return { audioId: existing ? draft.audioId : null, blob: existing };
  const matches = await sameAudio(existing, draft.audioBlob);
  assertCurrent();
  if (matches) return { audioId: draft.audioId, blob: existing };
  const writer = captureWriter(patientKey);
  const audioId = newId();
  if (!writer.isCurrent() || !isCurrent()) throw new Error("Draft access changed");
  await writer.save(audioId, draft.audioBlob);
  if (!writer.isCurrent() || !isCurrent()) throw new Error("Draft access changed");
  return { audioId, blob: draft.audioBlob };
}
