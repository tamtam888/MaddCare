import { describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { planLegacyRecovery, verifyLegacyBytes, prepareVerifiedLegacyBundle } from "./legacyRecoveryPlan";
vi.mock("../../src/lib/pilotSession.js", () => ({
  syntheticAuth: false, currentPilotIdentity: () => null, isPilotLoggedIn: () => false,
}));
vi.mock("../../src/medplumClient", () => ({ medplum: {} }));

const target = { userId: "synthetic-user-A", therapistId: "100000001", role: "therapist", isAdmin: false, active: true };
const A = { idNumber: "synthetic-A", therapistId: target.therapistId, medplumId: "synthetic-medplum-A",
  history: [{ id: "synthetic-history", audioData: "audio-A" }] };
const B = { idNumber: "synthetic-B", therapistId: "100000002", medplumId: "synthetic-medplum-B",
  history: [{ audioId: "audio-B" }] };
const hash = "a".repeat(64);
const blob = (id, more = {}) => ({ id, sha256: hash, size: 42, ...more });
function fixture() {
  return {
    target: { ...target },
    archive: { version: 1, scope: "patients_pending_v1:100000001:therapist",
      current: { patients: structuredClone([A, B]), pending: { version: 1, entries: [] } } },
    inventory: { archiveSha256: hash, audio: [blob("audio-A"), blob("audio-B")],
      documents: [blob("doc-A", { patientKey: A.medplumId }), blob("doc-B", { patientKey: B.medplumId })] },
    trustedAssignments: [
      { patientId: A.idNumber, userId: target.userId, therapistId: target.therapistId,
        ownerTherapistId: target.therapistId, medplumId: A.medplumId, active: true },
      { patientId: B.idNumber, userId: "synthetic-user-B", therapistId: B.therapistId,
        ownerTherapistId: B.therapistId, medplumId: B.medplumId, active: true },
    ],
    approvedPatientIds: [A.idNumber],
    destination: { patientIds: [], pendingPatientIds: [], audioIds: [], documentIds: [] },
  };
}

describe("legacy recovery preview, synthetic only", () => {
  it("selects only explicitly approved records with independently supplied assignment and matching owner", () => {
    const f = fixture();
    const before = structuredClone(f);
    const plan = planLegacyRecovery(f);
    expect(plan.counts).toEqual({ patientsReady: 1, patientsHeld: 1, audioReady: 1, documentsReady: 1, mediaHeld: 2 });
    expect(plan.scope).toContain("synthetic-user-A");
    expect(plan.patientCopies[0]).toMatchObject({ patient: A, recoveryOnly: true });
    expect(plan.audioCopies[0].id).toBe("audio-A");
    expect(plan.documentCopies[0].id).toBe("doc-A");
    expect(f).toEqual(before);
  });
  it("does not trust a shared or changed therapist ID, even for an explicitly approved record", () => {
    const f = fixture();
    f.approvedPatientIds.push(B.idNumber);
    f.archive.current.patients[1].allowedTherapists = [target.therapistId];
    const plan = planLegacyRecovery(f);
    expect(plan.heldPatients).toContainEqual({ patientId: B.idNumber, reason: "ownership-unverified" });
    expect(plan.patientCopies.map(p => p.patientId)).not.toContain(B.idNumber);
  });
  it("holds an assignment bound to a previous Auth user or inactive account", () => {
    for (const patch of [{ userId: "synthetic-other-user" }, { active: false }, { ownerTherapistId: B.therapistId }]) {
      const f = fixture();
      Object.assign(f.trustedAssignments[0], patch);
      expect(planLegacyRecovery(f).patientCopies).toEqual([]);
    }
  });
  it("does not let clinical admin use the role to import another owner's records", () => {
    const f = fixture();
    f.target.role = "admin";
    f.target.isAdmin = true;
    f.archive.scope = "patients_pending_v1:100000001:admin";
    f.approvedPatientIds = [B.idNumber];
    expect(planLegacyRecovery(f).patientCopies).toEqual([]);
  });
  it("rejects invalid identity, operational admin, unscoped and cross-account backup", () => {
    for (const patch of [{ active: false }, { role: "system_admin" }, { userId: "" }, { isAdmin: true }]) {
      const f = fixture();
      Object.assign(f.target, patch);
      expect(() => planLegacyRecovery(f)).toThrow();
    }
    for (const scope of [undefined, "patients_pending_v1:100000002:therapist"]) {
      const f = fixture();
      f.archive.scope = scope;
      expect(() => planLegacyRecovery(f)).toThrow("scope mismatch");
    }
  });
  it.each(["patientIds", "pendingPatientIds"])("holds collisions without overwriting %s", key => {
    const f = fixture();
    f.destination[key].push(A.idNumber);
    const plan = planLegacyRecovery(f);
    expect(plan.patientCopies).toEqual([]);
    expect(plan.audioCopies).toEqual([]);
    expect(plan.documentCopies).toEqual([]);
    expect(plan.heldPatients[0].reason).toBe("destination-conflict");
  });
  it("preserves the unacknowledged revision, baseline, and insert intent as recovery-only", () => {
    const f = fixture();
    const edited = { ...A, firstName: "Synthetic offline edit" };
    f.archive.current.pending.entries = [{ patient: edited, base: A, revision: "old", insertAttempted: true }];
    const plan = planLegacyRecovery(f);
    expect(plan.patientCopies[0]).toMatchObject({ patient: edited, base: A, legacyRevision: "old", insertAttempted: true, recoveryOnly: true });
  });
  it("holds a missing cloud record and a mismatched historical owner", () => {
    for (const entry of [
      { patient: A, base: A, cloudMissing: true, revision: "old" },
      { patient: A, base: { ...A, therapistId: B.therapistId }, revision: "old" },
    ]) {
      const f = fixture();
      f.archive.current.pending.entries = [entry];
      expect(planLegacyRecovery(f).patientCopies).toEqual([]);
    }
  });
  it("holds ambiguous references across all source patients, including unapproved patients", () => {
    const f = fixture();
    f.archive.current.patients[1].history = [{ audioId: "audio-A" }];
    f.archive.current.patients[1].medplumId = A.medplumId;
    const plan = planLegacyRecovery(f);
    expect(plan.audioCopies).toEqual([]);
    expect(plan.documentCopies).toEqual([]);
    expect(plan.heldMedia).toContainEqual({ type: "audio", id: "audio-A", reason: "ambiguous-reference" });
    expect(plan.heldMedia).toContainEqual({ type: "document", id: "doc-A", reason: "ambiguous-reference" });
  });
  it("quarantines removed, orphaned, missing and conflicting media", () => {
    const f = fixture();
    f.archive.current.pending.entries = [{ patient: { ...A, history: [{ audioId: "missing-A" }] }, base: A, revision: "old" }];
    f.inventory.audio.push(blob("orphan"));
    f.destination.documentIds.push("doc-A");
    const plan = planLegacyRecovery(f);
    expect(plan.audioCopies).toEqual([]);
    expect(plan.documentCopies).toEqual([]);
    expect(plan.heldMedia).toEqual(expect.arrayContaining([
      { type: "audio", id: "audio-A", reason: "removed-reference" },
      { type: "audio", id: "orphan", reason: "orphan" },
      { type: "audio", id: "missing-A", reason: "missing-source-blob" },
      { type: "document", id: "doc-A", reason: "destination-conflict" },
    ]));
  });
  it("does not copy documents unless their Medplum key matches trusted assignment", () => {
    const f = fixture();
    f.trustedAssignments[0].medplumId = "different-key";
    expect(planLegacyRecovery(f).heldMedia).toContainEqual({ type: "document", id: "doc-A", reason: "document-key-unverified" });
  });
  it("does not revive a preceding snapshot if the current snapshot is intentionally empty", () => {
    const f = fixture();
    f.archive.previous = structuredClone(f.archive.current);
    f.archive.current.patients = [];
    f.approvedPatientIds = [];
    const plan = planLegacyRecovery(f);
    expect(plan.patientCopies).toEqual([]);
    expect(plan.audioCopies).toEqual([]);
    expect(plan.documentCopies).toEqual([]);
  });
  it("rejects malformed or duplicate patient, media, or approval identifiers", () => {
    for (const mutate of [
      f => f.archive.current.patients.push(A), f => f.inventory.audio.push(blob("audio-A")),
      f => { f.inventory.documents[0].sha256 = "bad"; }, f => f.approvedPatientIds.push("absent"),
      f => f.archive.current.pending.entries.push({ patient: A, base: B, revision: "old" }),
    ]) {
      const f = fixture(); mutate(f);
      expect(() => planLegacyRecovery(f)).toThrow();
    }
  });
  it("verifies source bytes and sizes without accepting a changed or truncated file", async () => {
    const bytes = new TextEncoder().encode("synthetic recording");
    const digest = createHash("sha256").update(bytes).digest("hex");
    expect(await verifyLegacyBytes(bytes, digest, bytes.length)).toBe(true);
    expect(await verifyLegacyBytes(bytes.slice(1), digest, bytes.length)).toBe(false);
    const changed = bytes.slice(); changed[0] ^= 1;
    expect(await verifyLegacyBytes(changed, digest, bytes.length)).toBe(false);
  });
});

describe("verified in-memory recovery bundle", () => {
  function bundleFixture() {
    const f = fixture();
    const bytes = new TextEncoder().encode(JSON.stringify(f.archive));
    const media = new TextEncoder().encode("synthetic file");
    const digest = data => createHash("sha256").update(data).digest("hex");
    f.inventory.archiveSha256 = digest(bytes);
    for (const file of [...f.inventory.audio, ...f.inventory.documents]) {
      file.sha256 = digest(media);
      file.size = media.length;
    }
    const review = { ...f };
    delete review.archive;
    // Explicitly decode only the verified bytes, not an independently passed object.
    return { ...review, archiveBytes: bytes, originalMedia: media,
      decodeArchive: vi.fn(async data => JSON.parse(new TextDecoder().decode(data))),
      readMedia: vi.fn(async () => media),
    };
  }

  it("verifies archive and copies only eligible verified media into an isolated memory bundle", async () => {
    const f = bundleFixture();
    const result = await prepareVerifiedLegacyBundle(f);
    expect(result.reviewOnly).toBe(true);
    expect(result.media.map(file => file.id)).toEqual(["audio-A", "doc-A"]);
    expect(f.readMedia.mock.calls).toEqual([["audio", "audio-A"], ["document", "doc-A"]]);
    expect(result.media[0].bytes).toEqual(f.originalMedia);
    expect(result.media[0].bytes).not.toBe(f.originalMedia);
  });

  it("rejects a changed archive before decoding or reading any media", async () => {
    const f = bundleFixture();
    f.archiveBytes[0] ^= 1;
    await expect(prepareVerifiedLegacyBundle(f)).rejects.toThrow("Archive integrity");
    expect(f.decodeArchive).not.toHaveBeenCalled();
    expect(f.readMedia).not.toHaveBeenCalled();
  });

  it("fails the whole in-memory preparation if even one eligible media file differs", async () => {
    const f = bundleFixture();
    f.readMedia.mockResolvedValueOnce(f.originalMedia).mockResolvedValueOnce(new Uint8Array(f.originalMedia.length));
    await expect(prepareVerifiedLegacyBundle(f)).rejects.toThrow("Media integrity");
  });

  it("uses the reviewed manifest and assignment snapshot even if caller objects change during decoding", async () => {
    const f = bundleFixture();
    const originalDecode = f.decodeArchive;
    f.decodeArchive = async bytes => {
      f.inventory.audio[0].sha256 = "b".repeat(64);
      f.trustedAssignments[0].userId = "different-user";
      return originalDecode(bytes);
    };
    const bundle = await prepareVerifiedLegacyBundle(f);
    expect(bundle.media.map(file => file.id)).toEqual(["audio-A", "doc-A"]);
  });

  it("refuses to start reading media larger than the review memory budget", async () => {
    const f = bundleFixture();
    f.inventory.audio[0].size = 40 * 1024 * 1024;
    await expect(prepareVerifiedLegacyBundle(f)).rejects.toThrow("memory review limit");
    expect(f.readMedia).not.toHaveBeenCalled();
  });
});
