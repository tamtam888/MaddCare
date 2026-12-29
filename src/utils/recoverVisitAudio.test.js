import { describe, expect, it, vi } from "vitest";
import { recoverVisitAudio } from "./recoverVisitAudio.js";
vi.mock("./audioStorage.js", () => ({ captureAudioWriter: vi.fn(), loadAudioBlob: vi.fn() }));
vi.mock("./patientModel.js", () => ({ safeUuid: vi.fn() }));

const draft = { audioId: "original-fixture", audioBlob: new Blob(["synthetic recording"], { type: "audio/webm" }) };
const fixture = existing => {
  const save = vi.fn().mockResolvedValue(undefined);
  const captureWriter = vi.fn(() => ({ isCurrent: () => true, save }));
  return { load: vi.fn().mockResolvedValue(existing), captureWriter, save, newId: () => "new-fixture" };
};
describe("restoration of authenticated checkpoint audio", () => {
  it("reuses the identical patient-scoped original without a write", async () => {
    const deps = fixture(new Blob(["synthetic recording"], { type: "audio/webm" }));
    expect(await recoverVisitAudio(draft, "patient-a", () => true, deps)).toEqual({ audioId: draft.audioId, blob: expect.any(Blob) });
    expect(deps.save).not.toHaveBeenCalled();
    expect(deps.load).toHaveBeenCalledWith(draft.audioId, "patient-a");
  });
  it.each([null, new Blob(["different local data"], { type: "audio/webm" })])("restores missing or conflicting bytes only to a new ID", async existing => {
    const deps = fixture(existing);
    expect(await recoverVisitAudio(draft, "patient-a", () => true, deps)).toEqual({ audioId: "new-fixture", blob: draft.audioBlob });
    expect(deps.captureWriter).toHaveBeenCalledWith("patient-a");
    expect(deps.save).toHaveBeenCalledWith("new-fixture", draft.audioBlob);
  });
  it("does not write after scope changes during the asynchronous read", async () => {
    const deps = fixture(null);
    let current = true;
    deps.load.mockImplementation(async () => { current = false; return null; });
    await expect(recoverVisitAudio(draft, "patient-a", () => current, deps)).rejects.toThrow("access changed");
    expect(deps.captureWriter).not.toHaveBeenCalled();
  });
  it("does not report a recording as restored if local storage fails", async () => {
    const deps = fixture(null);
    deps.save.mockRejectedValue(new Error("Synthetic quota failure"));
    await expect(recoverVisitAudio(draft, "patient-a", () => true, deps)).rejects.toThrow("quota");
  });
  it("retains compatibility with old reference-only checkpoints", async () => {
    const deps = fixture(null);
    expect(await recoverVisitAudio({ audioId: "old-fixture" }, "patient-a", () => true, deps)).toEqual({ audioId: null, blob: null });
    expect(deps.save).not.toHaveBeenCalled();
  });
});
