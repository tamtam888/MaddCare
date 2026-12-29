import { describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { encryptPatientBackup, decryptPatientBackup } from "../../src/utils/encryptedPatientBackup.js";
import { collectScopedMediaInventory, encryptScopedMediaReview, decryptScopedMediaReview } from "./encryptedMediaBackup";
vi.mock("../../src/lib/pilotSession.js", () => ({
  syntheticAuth: false, currentPilotIdentity: () => null, isPilotLoggedIn: () => false,
}));
vi.mock("../../src/medplumClient", () => ({ medplum: {} }));

const scope = 'patients_pending_v2:["synthetic-user","100000001","therapist"]';
const otherScope = 'patients_pending_v2:["synthetic-other","100000002","therapist"]';
const passphrase = "synthetic-review-backup-passphrase";
const patient = { idNumber: "synthetic-patient", medplumId: "synthetic-medplum",
  history: [{ id: "synthetic-note", audioData: "audio-A" }] };
const audio = new Blob(["synthetic recording bytes"], { type: "audio/webm" });
const doc = new Blob(["synthetic document bytes"], { type: "application/pdf" });
const digest = text => createHash("sha256").update(text).digest("hex");
function fixture() {
  const checkpoint = { version: 1, scope, current: { patients: [structuredClone(patient)],
    pending: { version: 1, entries: [{ patient: structuredClone(patient), base: structuredClone(patient), revision: "old" }] } }, previous: null };
  const inventory = [
    { type: "audio", id: "audio-A", patientId: patient.idNumber, size: audio.size, mimeType: audio.type, sha256: digest("synthetic recording bytes") },
    { type: "document", id: "doc-A", patientId: patient.idNumber, patientKey: patient.medplumId,
      size: doc.size, mimeType: doc.type, sha256: digest("synthetic document bytes"), filename: "synthetic-private.pdf", createdAt: "2026-12-01T00:00:00Z" },
  ];
  return { checkpoint, inventory, scope, isCurrent: vi.fn(s => s === scope), authorizePatient: vi.fn(async id => id === patient.idNumber),
    passphrase, readMedia: vi.fn(async (type, id, patientKey) => type === "audio" && id === "audio-A" && patientKey === patient.idNumber ? audio : type === "document" && id === "doc-A" && patientKey === patient.medplumId ? doc : null),
    listDocuments: vi.fn(async key => key === patient.medplumId ? [inventory[1]] : []),
  };
}

describe("encrypted scoped patient and media review archive", () => {
  it("collects an inventory of actual bytes from scoped audio and document adapters", async () => {
    const f = fixture();
    expect(await collectScopedMediaInventory(f)).toEqual(f.inventory);
    expect(f.listDocuments).toHaveBeenCalledWith(patient.medplumId);
    expect(f.readMedia).toHaveBeenCalledWith("document", "doc-A", patient.medplumId);
    expect(f.readMedia).toHaveBeenCalledWith("audio", "audio-A", patient.idNumber);
    expect(f.authorizePatient).toHaveBeenCalledWith(patient.idNumber);
  });
  it("round-trips both byte-identical files, metadata, pending edits and checkpoint without visible cleartext", async () => {
    const f = fixture();
    const envelope = await encryptScopedMediaReview(f);
    expect(f.readMedia).toHaveBeenCalledWith("document", "doc-A", patient.medplumId);
    expect(f.readMedia).toHaveBeenCalledWith("audio", "audio-A", patient.idNumber);
    const text = JSON.stringify(envelope);
    for (const privateValue of ["synthetic-user", "synthetic-patient", "synthetic-private.pdf", "synthetic recording bytes"]) {
      expect(text).not.toContain(privateValue);
    }
    const result = await decryptScopedMediaReview({ ...f, envelope });
    expect(result.reviewOnly).toBe(true);
    expect(result.checkpoint).toEqual(f.checkpoint);
    expect(result.files.map(x => [x.id, new TextDecoder().decode(x.bytes)])).toEqual([
      ["audio-A", "synthetic recording bytes"], ["doc-A", "synthetic document bytes"],
    ]);
  });
  it("keeps the existing checkpoint API and prevents it from silently importing a media archive", async () => {
    const f = fixture();
    const old = await encryptPatientBackup(f.checkpoint, passphrase);
    expect(await decryptPatientBackup(old, passphrase)).toEqual(f.checkpoint);
    const media = await encryptScopedMediaReview(f);
    await expect(decryptPatientBackup(media, passphrase)).rejects.toThrow();
    await expect(decryptScopedMediaReview({ ...f, envelope: { ...media, encrypted: old } })).rejects.toThrow("Missing protected media manifest");
  });
  it("blocks wrong password, modified ciphertext and incorrect account scope", async () => {
    const f = fixture();
    const envelope = await encryptScopedMediaReview(f);
    await expect(decryptScopedMediaReview({ ...f, envelope, passphrase: "wrong-synthetic-password" })).rejects.toThrow();
    const damaged = { ...envelope, encrypted: { ...envelope.encrypted,
      ciphertext: (envelope.encrypted.ciphertext[0] === "A" ? "B" : "A") + envelope.encrypted.ciphertext.slice(1) } };
    await expect(decryptScopedMediaReview({ ...f, envelope: damaged })).rejects.toThrow();
    await expect(decryptScopedMediaReview({ ...f, envelope, scope: otherScope, isCurrent: () => true })).rejects.toThrow("scope");
  });
  it("rejects cross-patient or ambiguous media and missing referenced audio before reading bytes", async () => {
    for (const mutate of [
      f => { f.inventory[0].patientId = "another-patient"; },
      f => { f.inventory[1].patientKey = "another-medplum"; },
      f => { f.inventory.shift(); },
      f => { f.inventory.push(f.inventory[0]); },
      f => { f.checkpoint.current.patients.push({ ...patient, idNumber: "other" }); },
    ]) {
      const f = fixture(); mutate(f);
      await expect(encryptScopedMediaReview(f)).rejects.toThrow();
      expect(f.readMedia).not.toHaveBeenCalled();
    }
  });
  it("rejects missing, changed-size, or changed-hash blobs instead of reporting success", async () => {
    for (const changed of [null, new Blob(["short"], { type: audio.type }), new Blob(["X".repeat(audio.size)], { type: audio.type })]) {
      const f = fixture();
      f.readMedia.mockResolvedValueOnce(changed);
      await expect(encryptScopedMediaReview(f)).rejects.toThrow();
    }
  });
  it("requires permission and current account before and after asynchronous reads", async () => {
    const f = fixture();
    f.authorizePatient.mockResolvedValueOnce(false);
    await expect(encryptScopedMediaReview(f)).rejects.toThrow("access not verified");
    expect(f.readMedia).not.toHaveBeenCalled();
    const next = fixture();
    next.readMedia.mockImplementationOnce(async () => { next.isCurrent.mockReturnValue(false); return audio; });
    await expect(encryptScopedMediaReview(next)).rejects.toThrow("scope");
    const restore = fixture();
    const envelope = await encryptScopedMediaReview(restore);
    restore.authorizePatient.mockResolvedValue(false);
    await expect(decryptScopedMediaReview({ ...restore, envelope })).rejects.toThrow("access not verified");
  });
  it("fails inventory collection if a listed file is missing or document ownership is inconsistent", async () => {
    const f = fixture();
    f.listDocuments.mockResolvedValue([{ ...f.inventory[1], patientKey: "wrong" }]);
    await expect(collectScopedMediaInventory(f)).rejects.toThrow("Document reference");
    const next = fixture();
    next.readMedia.mockResolvedValue(null);
    await expect(collectScopedMediaInventory(next)).rejects.toThrow("Media file missing");
  });
  it("does not finalize an archive after patient authorization is revoked during reading", async () => {
    const f = fixture();
    f.authorizePatient.mockResolvedValueOnce(true).mockResolvedValue(false);
    await expect(encryptScopedMediaReview(f)).rejects.toThrow("access not verified");
    expect(f.readMedia).toHaveBeenCalled();
  });
  it("includes audio referenced only by the previous checkpoint or pending baseline", async () => {
    const f = fixture();
    const previous = structuredClone(f.checkpoint.current);
    previous.patients[0].history = [{ audioId: "old-audio" }];
    f.checkpoint.previous = previous;
    await expect(encryptScopedMediaReview(f)).rejects.toThrow("Referenced local audio missing");
    expect(f.readMedia).not.toHaveBeenCalled();
    const pending = fixture();
    pending.checkpoint.current.pending.entries[0].base.history = [{ audioId: "base-audio" }];
    await expect(encryptScopedMediaReview(pending)).rejects.toThrow("Referenced local audio missing");
  });
  it("detects an inconsistent protected media digest even when the outer ciphertext is valid", async () => {
    const f = fixture();
    const envelope = await encryptScopedMediaReview(f);
    const payload = await decryptPatientBackup(envelope.encrypted, passphrase);
    payload.mediaReview.files[0].sha256 = "f".repeat(64);
    const altered = { ...envelope, encrypted: await encryptPatientBackup(payload, passphrase) };
    await expect(decryptScopedMediaReview({ ...f, envelope: altered })).rejects.toThrow("Media integrity");
  });
  it("rejects oversized media before file reads", async () => {
    const f = fixture();
    f.inventory[0].size = 9 * 1024 * 1024;
    await expect(encryptScopedMediaReview(f)).rejects.toThrow("memory limit");
    expect(f.readMedia).not.toHaveBeenCalled();
  });
});
