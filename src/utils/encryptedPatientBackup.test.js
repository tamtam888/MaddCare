import { describe, expect, it } from "vitest";
import { encryptPatientBackup, decryptPatientBackup } from "./encryptedPatientBackup.js";

const passphrase = "synthetic-backup-passphrase";
const checkpoint = {
  version: 1,
  current: {
    day: "2026-12-04", savedAt: "2026-12-04T12:00:00Z",
    patients: [{ idNumber: "synthetic-record", history: [{ title: "Synthetic history" }] }],
    pending: { version: 1, entries: [{ revision: "test-revision", patient: { idNumber: "synthetic-record" } }] },
  },
  previous: null,
};

describe("encrypted recovery archive", () => {
  it("round trips patient data and pending updates without cleartext in the file", async () => {
    const encrypted = await encryptPatientBackup(checkpoint, passphrase);
    expect(JSON.stringify(encrypted)).not.toContain("synthetic-record");
    expect(JSON.stringify(encrypted)).not.toContain("Synthetic history");
    expect(await decryptPatientBackup(encrypted, passphrase)).toEqual(checkpoint);
  });

  it("uses fresh salt and IV and rejects a wrong passphrase", async () => {
    const first = await encryptPatientBackup(checkpoint, passphrase);
    const second = await encryptPatientBackup(checkpoint, passphrase);
    expect(first.salt).not.toBe(second.salt);
    expect(first.iv).not.toBe(second.iv);
    await expect(decryptPatientBackup(first, "different-test-passphrase")).rejects.toThrow();
  });

  it("rejects tampering, invalid archives and short passphrases", async () => {
    const envelope = await encryptPatientBackup(checkpoint, passphrase);
    const bytes = Uint8Array.from(atob(envelope.ciphertext), ch => ch.charCodeAt(0));
    bytes[0] ^= 1;
    const damaged = { ...envelope, ciphertext: btoa(String.fromCharCode(...bytes)) };
    await expect(decryptPatientBackup(damaged, passphrase)).rejects.toThrow();
    await expect(decryptPatientBackup({ version: 2 }, passphrase)).rejects.toThrow();
    await expect(encryptPatientBackup(checkpoint, "short")).rejects.toThrow();
    await expect(encryptPatientBackup({ version: 1 }, passphrase)).rejects.toThrow();
  });
});
