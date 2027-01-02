import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, writeFile, readdir, rm, rename } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { persistMediaReview, openMediaReview, previewMediaRestore } from "./stagedMediaRecovery";
vi.mock("../../src/lib/pilotSession.js", () => ({
  syntheticAuth: false, currentPilotIdentity: () => null, isPilotLoggedIn: () => false,
}));
vi.mock("../../src/medplumClient", () => ({ medplum: {} }));

const identity = { userId: "synthetic-account", therapistId: "100000001", isAdmin: false };
const scope = 'patients_pending_v2:["synthetic-account","100000001","therapist"]';
const otherScope = 'patients_pending_v2:["synthetic-other","100000002","therapist"]';
const passphrase = "synthetic-review-folder-passphrase";
const patient = { idNumber: "synthetic-patient", therapistId: identity.therapistId,
  medplumId: "synthetic-medplum", firstName: "Synthetic private",
  history: [{ id: "synthetic-history", audioId: "audio-A" }] };
const audio = new Blob(["synthetic audio file"], { type: "audio/webm" });
const document = new Blob(["synthetic document file"], { type: "application/pdf" });
let root;

beforeEach(async () => { root = await mkdtemp(join(tmpdir(), "maddcare-synthetic-review-")); });
afterEach(async () => { await rm(root, { recursive: true, force: true }); });

// Real temporary filesystem bytes, with a small File System Access adapter.
// It does NOT touch the user's files or any live browser database.
function folder({ corrupt = false, failWrite = false } = {}) {
  return {
    queryPermission: async () => "granted",
    async getFileHandle(filename, { create = false } = {}) {
      const path = join(root, filename);
      try { await readFile(path); }
      catch (error) {
        if (error.code !== "ENOENT") throw error;
        if (!create) throw new DOMException("Missing synthetic file", "NotFoundError");
        await writeFile(path, "", { flag: "wx" });
      }
      return {
        async createWritable() {
          const staging = path + ".tmp";
          return {
            async write(contents) {
              if (failWrite) throw new Error("Synthetic quota failure");
              await writeFile(staging, corrupt ? contents.slice(0, -5) : contents);
            },
            async close() { await rename(staging, path); },
            async abort() { await rm(staging, { force: true }); },
          };
        },
        async getFile() { return new Blob([await readFile(path)]); },
      };
    },
  };
}

function fixture() {
  const checkpoint = { version: 1, scope,
    current: { day: "2026-12-28", patients: [structuredClone(patient)],
      pending: { version: 1, entries: [{ patient: { ...patient, firstName: "Synthetic offline edit" },
        base: structuredClone(patient), revision: "synthetic-revision" }] } }, previous: null };
  return {
    directory: folder(), checkpoint, scope, passphrase, isCurrent: vi.fn(s => s === scope),
    authorizePatient: vi.fn(async id => id === patient.idNumber),
    listDocuments: vi.fn(async key => key === patient.medplumId ? [{
      id: "doc-A", patientKey: key, filename: "synthetic-private.pdf", mimeType: document.type,
      size: document.size, createdAt: "2026-12-28T00:00:00Z",
    }] : []),
    readMedia: vi.fn(async (type, id) => type === "audio" && id === "audio-A" ? audio :
      type === "document" && id === "doc-A" ? document : null),
  };
}
const empty = () => ({ patientIds: [], pendingPatientIds: [], audioIds: [], documentIds: [] });

describe("persistent encrypted media recovery review", () => {
  it("writes encrypted bytes to disk, reopens after a new session and previews exact media and pending edit", async () => {
    const f = fixture();
    const saved = await persistMediaReview(f);
    expect(saved).toMatchObject({ verified: true, fileCount: 2 });
    const raw = await readFile(join(root, saved.filename), "utf8");
    expect(raw).not.toContain("synthetic-private.pdf");
    expect(raw).not.toContain("synthetic audio file");
    expect(raw).not.toContain("Synthetic offline edit");
    const restarted = fixture();
    const review = await openMediaReview({ ...restarted, filename: saved.filename });
    expect(review.checkpoint.current.pending.entries[0].patient.firstName).toBe("Synthetic offline edit");
    expect(review.files.map(x => new TextDecoder().decode(x.bytes))).toEqual(["synthetic audio file", "synthetic document file"]);
    const plan = previewMediaRestore({ review, identity, scope, isCurrent: restarted.isCurrent, destination: empty() });
    expect(plan.entries[0]).toMatchObject({ recoveryOnly: true, patient: { firstName: "Synthetic offline edit" } });
    expect(plan.files).toHaveLength(2);
    expect(await readdir(root)).toEqual([saved.filename]);
  });
  it("retains the archive after offline authorization failure and denies another account", async () => {
    const f = fixture();
    const saved = await persistMediaReview(f);
    f.authorizePatient.mockResolvedValue(false);
    await expect(openMediaReview({ ...f, filename: saved.filename })).rejects.toThrow("access not verified");
    await expect(openMediaReview({ ...f, filename: saved.filename, scope: otherScope, isCurrent: () => true }))
      .rejects.toThrow("scope");
    f.authorizePatient.mockResolvedValue(true);
    expect((await openMediaReview({ ...f, filename: saved.filename })).files).toHaveLength(2);
  });
  it("blocks a patient or media collision without modifying the existing inventory", async () => {
    const f = fixture();
    const saved = await persistMediaReview(f);
    const review = await openMediaReview({ ...f, filename: saved.filename });
    const occupied = { ...empty(), patientIds: [patient.idNumber] };
    const plan = previewMediaRestore({ review, identity, scope, isCurrent: f.isCurrent, destination: occupied });
    expect(plan.entries).toEqual([]);
    expect(plan.held).toHaveLength(2);
    const mediaConflict = previewMediaRestore({ review, identity, scope, isCurrent: f.isCurrent,
      destination: { ...empty(), documentIds: ["doc-A"] } });
    expect(mediaConflict.held).toEqual([{ type: "document", id: "doc-A", reason: "media-conflict" }]);
    expect(occupied.patientIds).toEqual([patient.idNumber]);
  });
  it("never reports success after interrupted or corrupted writes and keeps an earlier verified archive", async () => {
    const f = fixture();
    const saved = await persistMediaReview(f);
    const before = await readFile(join(root, saved.filename));
    for (const options of [{ failWrite: true }, { corrupt: true }]) {
      await expect(persistMediaReview({ ...fixture(), directory: folder(options) })).rejects.toThrow();
    }
    expect(await readFile(join(root, saved.filename))).toEqual(before);
    expect((await openMediaReview({ ...fixture(), filename: saved.filename })).files).toHaveLength(2);
  });
  it("rejects a newly added document during export before writing the archive", async () => {
    const f = fixture();
    const original = await f.listDocuments(patient.medplumId);
    f.listDocuments.mockReset().mockResolvedValueOnce(original).mockResolvedValue([...original, {
      ...original[0], id: "doc-B",
    }]);
    f.readMedia.mockImplementation(async type => type === "audio" ? audio : document);
    await expect(persistMediaReview(f)).rejects.toThrow("inventory changed");
    expect(await readdir(root)).toEqual([]);
  });
});
