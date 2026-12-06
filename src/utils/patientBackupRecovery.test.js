import { describe, expect, it, vi } from "vitest";
vi.mock("../medplumClient", () => ({ medplum: {} }));
import { planPatientBackupRecovery } from "./patientBackupRecovery.js";

const identity = { therapistId: "test-owner", isAdmin: false };
const scope = "patients_pending_v1:test-owner:therapist";
const first = { idNumber: "synthetic-a", therapistId: "test-owner", phone: "old" };
const second = { idNumber: "synthetic-b", therapistId: "test-owner", phone: "saved" };
function archive(patients, entries = []) {
  return { version: 1, scope, current: { patients, pending: { version: 1, entries } } };
}

describe("additive patient recovery", () => {
  it("skips existing IDs and creates local-only recovery entries for missing records", () => {
    const result = planPatientBackupRecovery(archive([first, second]), scope, identity, new Set(["synthetic-a"]));
    expect(result.skipped).toBe(1);
    expect(result.entries).toEqual([expect.objectContaining({
      patient: expect.objectContaining(second), recoveryOnly: true, base: null,
    })]);
  });

  it("preserves unsynced data and its baseline without allowing automatic replay", () => {
    const edited = { ...second, phone: "unsynced" };
    const result = planPatientBackupRecovery(archive([second], [{ revision: "old-revision", patient: edited, base: second }]), scope, identity, new Set());
    expect(result.entries[0]).toMatchObject({ patient: edited, base: second, recoveryOnly: true });
    expect(result.entries[0].revision).not.toBe("old-revision");
  });

  it("rejects another account's archive, an unscoped archive, and out-of-scope records", () => {
    expect(() => planPatientBackupRecovery(archive([first]), "another-scope", identity, new Set())).toThrow();
    expect(() => planPatientBackupRecovery({ ...archive([first]), scope: undefined }, scope, identity, new Set())).toThrow();
    expect(() => planPatientBackupRecovery(archive([{ ...first, therapistId: "other-owner" }]), scope, identity, new Set())).toThrow();
  });

  it("rejects malformed and ambiguous IDs rather than doing a partial recovery", () => {
    expect(() => planPatientBackupRecovery(archive([first, first]), scope, identity, new Set())).toThrow();
    expect(() => planPatientBackupRecovery(archive([{ ...first, idNumber: "" }]), scope, identity, new Set())).toThrow();
    expect(() => planPatientBackupRecovery(archive([first], [{ revision: "invalid", patient: second }]), scope, identity, new Set())).toThrow();
  });
});
