import { describe, expect, it } from "vitest";
import { encryptVisitDraft, decryptVisitDraft } from "./encryptedVisitDraft.js";
import { decryptPatientBackup, sealRecoveryPayload } from "./encryptedPatientBackup.js";

const scope = { accountKey: "synthetic-account-therapist", patientKey: "synthetic-patient-record" };
const password = "synthetic-draft-passphrase";
const draft = {
  source: "Synthetic visit: no pain. בדיקת דמה",
  audioId: "synthetic-audio-id",
  entryId: "synthetic-entry-id",
  reviewDraft: { source: "Synthetic visit: no pain. בדיקת דמה", text: "Synthetic summary", kind: "ai", approved: true },
};

describe("encrypted visit draft recovery", () => {
  it("retains source, review and identifiers, but never approval or cleartext", async () => {
    const envelope = await encryptVisitDraft(scope, draft, password);
    expect(Object.keys(envelope).sort()).toEqual(["ciphertext", "format", "iterations", "iv", "salt", "version"]);
    for (const value of [scope.accountKey, scope.patientKey, draft.source, draft.audioId, draft.entryId, draft.reviewDraft.text, password]) {
      expect(JSON.stringify(envelope)).not.toContain(value);
    }
    expect(await decryptVisitDraft(scope, JSON.parse(JSON.stringify(envelope)), password)).toEqual({
      ...draft, reviewDraft: { ...draft.reviewDraft, approved: false },
    });
  });

  it("denies a different account, role or patient even with the correct password", async () => {
    const envelope = await encryptVisitDraft(scope, draft, password);
    for (const other of [
      { ...scope, accountKey: "synthetic-other-therapist" },
      { ...scope, accountKey: "synthetic-account-admin" },
      { ...scope, patientKey: "synthetic-other-patient" },
    ]) await expect(decryptVisitDraft(other, envelope, password)).rejects.toThrow("scope mismatch");
  });

  it("uses a fresh salt and IV; denies wrong passwords and modified ciphertext", async () => {
    const a = await encryptVisitDraft(scope, draft, password);
    const b = await encryptVisitDraft(scope, draft, password);
    expect(a.salt).not.toBe(b.salt);
    expect(a.iv).not.toBe(b.iv);
    await expect(decryptVisitDraft(scope, a, "incorrect-passphrase")).rejects.toThrow();
    const damaged = { ...a, ciphertext: (a.ciphertext[0] === "A" ? "B" : "A") + a.ciphertext.slice(1) };
    await expect(decryptVisitDraft(scope, damaged, password)).rejects.toThrow();
  });

  it("rejects the other archive format and authenticated invalid payloads", async () => {
    const envelope = await encryptVisitDraft(scope, draft, password);
    await expect(decryptPatientBackup(envelope, password)).rejects.toThrow();
    await expect(decryptVisitDraft(scope, { ...envelope, format: "maddcare-encrypted-backup" }, password)).rejects.toThrow();
    const invalid = await sealRecoveryPayload("maddcare-encrypted-visit-draft", {
      version: 1, scope, draft: { ...draft, entryId: null },
    }, password);
    await expect(decryptVisitDraft(scope, invalid, password)).rejects.toThrow("Invalid treatment draft");
  });

  it("rejects empty scope, missing entry ID, mismatched review, empty drafts and malformed parameters", async () => {
    await expect(encryptVisitDraft({}, draft, password)).rejects.toThrow();
    await expect(encryptVisitDraft(scope, { ...draft, entryId: null }, password)).rejects.toThrow();
    await expect(encryptVisitDraft(scope, { ...draft, reviewDraft: { ...draft.reviewDraft, source: "other" } }, password)).rejects.toThrow();
    await expect(encryptVisitDraft(scope, { source: "", audioId: null, entryId: "fixture", reviewDraft: null }, password)).rejects.toThrow();
    await expect(encryptVisitDraft(scope, draft, "short")).rejects.toThrow();
    await expect(decryptVisitDraft(scope, { ciphertext: "x", salt: "x", iv: "x" }, password)).rejects.toThrow();
    await expect(decryptVisitDraft(scope, { ciphertext: "x".repeat(20_000_001) }, password)).rejects.toThrow();
  });

  it("supports an audio-only draft by reference, not by copying media bytes", async () => {
    const snapshot = { source: "", reviewDraft: null, entryId: "synthetic-entry", audioId: "synthetic-audio" };
    expect(await decryptVisitDraft(scope, await encryptVisitDraft(scope, snapshot, password), password)).toEqual(snapshot);
  });
});

describe("encrypted audio attachment", () => {
  const audioBlob = new Blob(["synthetic protected audio"], { type: "audio/webm;codecs=opus" });
  it("authenticates the text, audio bytes and scope in one envelope", async () => {
    const envelope = await encryptVisitDraft(scope, { ...draft, audioBlob }, password);
    expect(JSON.stringify(envelope)).not.toContain("synthetic protected audio");
    expect(JSON.stringify(envelope)).not.toContain(btoa("synthetic protected audio"));
    const recovered = await decryptVisitDraft(scope, envelope, password);
    expect(recovered.audioBlob.type).toBe(audioBlob.type);
    expect(await recovered.audioBlob.text()).toBe("synthetic protected audio");
    expect(recovered.reviewDraft.approved).toBe(false);
    await expect(decryptVisitDraft({ ...scope, patientKey: "other-patient" }, envelope, password)).rejects.toThrow();
    await expect(decryptVisitDraft(scope, envelope, "different-passphrase")).rejects.toThrow();
  });

  it("rejects missing audio ID, invalid MIME, empty and oversized recordings", async () => {
    await expect(encryptVisitDraft(scope, { ...draft, audioId: null, audioBlob }, password)).rejects.toThrow();
    await expect(encryptVisitDraft(scope, { ...draft, audioBlob: new Blob(["fixture"], { type: "text/html" }) }, password)).rejects.toThrow();
    await expect(encryptVisitDraft(scope, { ...draft, audioBlob: new Blob([], { type: "audio/webm" }) }, password)).rejects.toThrow();
    await expect(encryptVisitDraft(scope, { ...draft, audioBlob: new Blob([new Uint8Array(8 * 1024 * 1024 + 1)], { type: "audio/webm" }) }, password)).rejects.toThrow("too large");
  });

  it("rejects an authenticated version-two envelope without its required audio bytes", async () => {
    const incomplete = await sealRecoveryPayload("maddcare-encrypted-visit-draft", { version: 2, scope, draft }, password);
    await expect(decryptVisitDraft(scope, incomplete, password)).rejects.toThrow("Invalid draft audio");
  });
});
