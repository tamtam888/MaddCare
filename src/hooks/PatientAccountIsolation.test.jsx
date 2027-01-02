// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usePatients } from "./usePatients.js";
import { getCurrentIdentity, patientJournalKey } from "../utils/patientIdentity.js";
import { idbGet, idbSet, loadPatientsFromLocalStorage, safeWriteLocalBackup } from "../utils/patientLocalStorage.js";
import { loadPatientsFromSupabase } from "../utils/patientCloudService.js";

const fixture = vi.hoisted(() => ({ identity: null, db: new Map() }));
vi.mock("../lib/pilotSession.js", () => ({
  syntheticAuth: false,
  currentPilotIdentity: () => fixture.identity,
  isPilotLoggedIn: () => Boolean(fixture.identity),
}));
vi.mock("../lib/supabase", () => ({ isSupabaseConfigured: true }));
vi.mock("../medplumClient", () => ({ medplum: { getAccessToken: () => null } }));
vi.mock("../utils/patientCloudService.js", () => ({
  loadPatientsFromSupabase: vi.fn(), deletePatientFromSupabase: vi.fn(), upsertPatientBatch: vi.fn(),
}));
vi.mock("../utils/patientLocalStorage.js", async importOriginal => ({
  ...await importOriginal(),
  idbGet: vi.fn(async key => fixture.db.get(key) ?? null),
  idbSet: vi.fn(async (key, value, extras = []) => {
    fixture.db.set(key, JSON.parse(JSON.stringify(value)));
    for (const [k, v] of extras) fixture.db.set(k, JSON.parse(JSON.stringify(v)));
    return true;
  }),
}));

const a = { userId: "synthetic-account-A", therapistId: "100000001", isAdmin: false };
const b = { userId: "synthetic-account-B", therapistId: "100000002", isAdmin: false };
const pA = { id: "synthetic-a", idNumber: "100000101", firstName: "Synthetic A", therapistId: a.therapistId };
const pB = { id: "synthetic-b", idNumber: "100000102", firstName: "Synthetic B", therapistId: b.therapistId };
const key = identity => patientJournalKey(identity);
const cache = identity => "patients_v1:" + key(identity);
const journal = patient => ({ version: 1, entries: [{ patient, revision: "synthetic-revision", base: patient }] });

beforeEach(() => {
  fixture.identity = a;
  fixture.db.clear();
  localStorage.clear();
  vi.clearAllMocks();
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); localStorage.clear(); });

async function ready() {
  const hook = renderHook(usePatients);
  await waitFor(() => expect(hook.result.current.localStorageStatus).toBe("ready"));
  return hook;
}

describe("verified account local storage boundaries", () => {
  it("does not load or rewrite shared legacy records, pending changes or backups", async () => {
    fixture.db.set("patients_v1", [pA, pB]);
    const oldKey = "patients_pending_v1:100000001:therapist";
    fixture.db.set(oldKey, journal(pA));
    localStorage.setItem("patients_backup", JSON.stringify([pA, pB]));
    const h = await ready();
    expect(h.result.current.patients).toEqual([]);
    expect(idbGet.mock.calls.flat()).not.toContain("patients_v1");
    expect(idbGet.mock.calls.flat()).not.toContain(oldKey);
    expect(fixture.db.get("patients_v1")).toEqual([pA, pB]);
    expect(fixture.db.get(oldKey)).toEqual(journal(pA));
    expect(JSON.parse(localStorage.getItem("patients_backup"))).toEqual([pA, pB]);
    expect(loadPatientsFromSupabase).not.toHaveBeenCalled();
  });

  it("preserves unsynced changes across A -> B -> A account switching", async () => {
    fixture.db.set(cache(a), [pA]);
    fixture.db.set(cache(b), [pB]);
    const first = await ready();
    await act(async () => { await first.result.current.handleUpdatePatientInline({ idNumber: pA.idNumber, firstName: "A offline edit" }); });
    await waitFor(() => expect(fixture.db.get(key(a))?.entries[0]?.patient.firstName).toBe("A offline edit"));
    first.unmount();
    fixture.identity = b;
    const second = await ready();
    expect(second.result.current.patients.map(p => p.firstName)).toEqual(["Synthetic B"]);
    expect(loadPatientsFromLocalStorage(key(b))).toEqual([]);
    await act(async () => { await second.result.current.handleUpdatePatientInline({ idNumber: pB.idNumber, firstName: "B offline edit" }); });
    await waitFor(() => expect(fixture.db.get(key(b))?.entries[0]?.patient.firstName).toBe("B offline edit"));
    expect(fixture.db.get(cache(a))[0].firstName).toBe("A offline edit");
    second.unmount();
    fixture.identity = a;
    const third = await ready();
    expect(third.result.current.patients.map(p => p.firstName)).toEqual(["A offline edit"]);
    expect(loadPatientsFromLocalStorage(key(a))[0].firstName).toBe("A offline edit");
  });

  it("does not reuse a previous cache after role change or therapist ID reassignment", async () => {
    fixture.db.set(cache(a), [pA]);
    const reassigned = { ...a, userId: "synthetic-new-account" };
    const clinicalAdmin = { ...a, isAdmin: true };
    expect(new Set([key(a), key(reassigned), key(clinicalAdmin)]).size).toBe(3);
    for (const identity of [reassigned, clinicalAdmin]) {
      fixture.identity = identity;
      const h = await ready();
      expect(h.result.current.patients).toEqual([]);
      h.unmount();
    }
    expect(fixture.db.get(cache(a))).toEqual([pA]);
  });

  it("rejects a delayed cache read when identity changes during loading", async () => {
    let release;
    idbGet.mockImplementationOnce(async () => null).mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
    const h = renderHook(usePatients);
    await waitFor(() => expect(release).toBeTypeOf("function"));
    fixture.identity = b;
    await act(async () => { release([pA]); });
    expect(h.result.current.patients).toEqual([]);
    expect(idbSet).not.toHaveBeenCalled();
  });

  it("never reads or writes an unverified account's cache using forged browser flags", async () => {
    fixture.identity = null;
    localStorage.setItem("mc_logged_in", "1");
    localStorage.setItem("mc_therapistId", a.therapistId);
    localStorage.setItem("mc_role", "admin");
    expect(key(getCurrentIdentity())).toBeNull();
    const h = renderHook(usePatients);
    await waitFor(() => expect(h.result.current.localStorageStatus).toBe("error"));
    expect(h.result.current.patients).toEqual([]);
    expect(idbGet).not.toHaveBeenCalled();
    expect(idbSet).not.toHaveBeenCalled();
  });

  it("requires specific consent and blocks exports from a changed account", async () => {
    fixture.db.set(cache(a), [pA, pB]);
    const h = await ready();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    h.result.current.handleExportPatients("en");
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("not encrypted"));
    expect(click).not.toHaveBeenCalled();

    confirm.mockImplementation(() => {
      fixture.identity = b;
      return true;
    });
    h.result.current.handleExportPatients("he");
    expect(confirm).toHaveBeenLastCalledWith(expect.stringContaining("אינו מוצפן"));
    expect(click).not.toHaveBeenCalled();

    confirm.mockClear();
    h.result.current.handleExportPatients();
    expect(confirm).not.toHaveBeenCalled();
    expect(click).not.toHaveBeenCalled();
  });

  it("imports clinical data without importing ownership or sharing permissions", async () => {
    const shared = { ...pA, therapistId: b.therapistId, allowedTherapists: [a.therapistId] };
    fixture.db.set(cache(a), [shared]);
    const h = await ready();
    const notice = vi.spyOn(window, "alert").mockImplementation(() => {});
    const imported = [
      { ...pA, therapistId: a.therapistId, allowedTherapists: ["synthetic-extra"], history: [{ id: "synthetic-note" }] },
      { idNumber: "100000103", firstName: "Synthetic new", therapistId: b.therapistId, allowedTherapists: [b.therapistId] },
    ];
    act(() => { h.result.current.handleImportPatients(new File([JSON.stringify(imported)], "synthetic.json")); });
    await waitFor(() => expect(notice).toHaveBeenCalledWith("Patients imported successfully!"));
    expect(h.result.current.patients.find(p => p.idNumber === pA.idNumber)).toMatchObject({
      therapistId: b.therapistId, allowedTherapists: [a.therapistId], history: [{ id: "synthetic-note" }],
    });
    expect(h.result.current.patients.find(p => p.idNumber === "100000103")).toMatchObject({
      therapistId: a.therapistId, allowedTherapists: [],
    });
  });

  it("rejects an import colliding with a hidden cached patient without changing either record", async () => {
    fixture.db.set(cache(a), [pA, pB]);
    const h = await ready();
    const notice = vi.spyOn(window, "alert").mockImplementation(() => {});
    act(() => { h.result.current.handleImportPatients(new File([JSON.stringify([{ ...pB, firstName: "Synthetic changed" }])], "synthetic.json")); });
    await waitFor(() => expect(notice).toHaveBeenCalledWith("Import failed. Please check the file and try again."));
    expect(h.result.current.patients.map(p => p.firstName)).toEqual(["Synthetic A"]);
    expect(fixture.db.get(cache(a)).find(p => p.idNumber === pB.idNumber)).toMatchObject(pB);
  });

  it("does not import a file whose read completes after account switching", async () => {
    fixture.db.set(cache(a), [pA]);
    const h = await ready();
    let reader;
    vi.spyOn(FileReader.prototype, "readAsText").mockImplementation(function () { reader = this; });
    vi.spyOn(FileReader.prototype, "result", "get").mockReturnValue(JSON.stringify([{ ...pA, firstName: "Synthetic changed" }]));
    act(() => { h.result.current.handleImportPatients(new File(["[]"], "synthetic.json")); });
    fixture.identity = b;
    await act(async () => { await reader.onload(); });
    expect(h.result.current.patients.map(p => p.firstName)).toEqual(["Synthetic A"]);
    expect(fixture.db.get(cache(a))[0]).toMatchObject(pA);
  });

  it("does not fall back to legacy data after an empty or missing scoped backup", () => {
    localStorage.setItem("patients", JSON.stringify([pB]));
    safeWriteLocalBackup([pA], key(a));
    expect(loadPatientsFromLocalStorage(key(a))[0]).toMatchObject(pA);
    expect(loadPatientsFromLocalStorage(key(b))).toEqual([]);
    safeWriteLocalBackup([], key(a));
    expect(loadPatientsFromLocalStorage(key(a))).toEqual([]);
    expect(JSON.parse(localStorage.getItem("patients"))).toEqual([pB]);
  });
});
