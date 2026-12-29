import { currentPilotIdentityEpoch, syntheticAuth } from "../lib/pilotSession.js";
import { getCurrentIdentity, patientJournalKey } from "./patientIdentity.js";

// Production databases are separate per verified account and clinical role.
// Legacy unscoped databases stay intact; no automatic cross-account import.
export function captureLocalMediaScope() {
  const scope = syntheticAuth ? "synthetic" : patientJournalKey(getCurrentIdentity());
  if (!scope) throw new Error("Verified local media session required");
  const epoch = syntheticAuth ? null : currentPilotIdentityEpoch();
  const isCurrent = () => syntheticAuth ||
    (currentPilotIdentityEpoch() === epoch && patientJournalKey(getCurrentIdentity()) === scope);
  return {
    databaseName: base => syntheticAuth ? base : `${base}:account:${scope}`,
    isCurrent,
    assertCurrent() {
      if (!isCurrent()) throw new Error("Local media session changed");
    },
  };
}
