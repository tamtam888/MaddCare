import { describe, expect, it, vi } from "vitest";
vi.mock("../medplumClient", () => ({ medplum: {} }));
import { normalizePatientPreserve, mergePatients, cleanUpdate } from "./patientModel.js";

describe("patient model regression", () => {
  it("preserves clinical collections and therapist sharing during normalization", () => {
    const p = normalizePatientPreserve({
      idNumber: " test-1 ", firstName: "Synthetic", street: "Test street",
      city: "Test city", history: [{ id: "h1" }], reports: [{ id: "r1" }],
      carePlans: [{ id: "c1" }], allowedTherapists: ["test-therapist"],
    });
    expect(p.idNumber).toBe("test-1");
    expect(p.address).toContain("Test street");
    expect(p.history).toEqual([{ id: "h1" }]);
    expect(p.reports).toEqual([{ id: "r1" }]);
    expect(p.carePlans).toEqual([{ id: "c1" }]);
    expect(p.allowedTherapists).toEqual(["test-therapist"]);
  });
  it("merges records with the same ID without dropping local clinical entries", () => {
    const local = { idNumber: "test-1", firstName: "Synthetic", history: [{ id: "h1" }], reports: [{ id: "r1" }], carePlans: [{ id: "c1" }] };
    const remote = { idNumber: "test-1", history: [{ id: "h1" }, { id: "h2" }], reports: [], carePlans: [{ id: "c2" }] };
    const result = mergePatients([local], [remote]);
    expect(result).toHaveLength(1);
    expect(result[0].history.map(x => x.id)).toEqual(["h1", "h2"]);
    expect(result[0].reports.map(x => x.id)).toEqual(["r1"]);
    expect(result[0].carePlans.map(x => x.id)).toEqual(["c1", "c2"]);
    expect(result[0].firstName).toBe("Synthetic");
    expect(local.history).toHaveLength(1);
  });
  it("keeps distinct patient records", () => {
    expect(mergePatients([{ idNumber: "a" }], [{ idNumber: "b" }]).map(x => x.idNumber)).toEqual(["a", "b"]);
  });
  it("keeps intentional empty address values but rejects empty clinical collection updates", () => {
    expect(cleanUpdate({ street: "", firstName: " ", history: [], reports: [], carePlans: [], city: " Test ", missing: null })).toEqual({ street: "", city: "Test" });
  });
});
