// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usePatients } from "./usePatients.js";
import { usePatientState } from "./usePatientState.js";
import { idbGet, idbSet } from "../utils/patientLocalStorage.js";
import { loadPatientsFromSupabase, deletePatientFromSupabase } from "../utils/patientCloudService.js";
import { ensureMedplumPatient } from "../utils/patientMedplumService.js";
import { medplum } from "../medplumClient";

vi.mock("../medplumClient", () => ({ medplum: { getAccessToken: vi.fn() } }));
vi.mock("../lib/supabase", () => ({ isSupabaseConfigured: true }));
vi.mock("../utils/patientLocalStorage.js", () => ({
  KV_PATIENTS: "patients_v1",
  idbGet: vi.fn(),
  idbSet: vi.fn().mockResolvedValue(true),
  loadPatientsFromLocalStorage: vi.fn().mockReturnValue([]),
  safeWriteLocalBackup: vi.fn(),
}));
vi.mock("../utils/patientCloudService.js", () => ({
  loadPatientsFromSupabase: vi.fn(),
  deletePatientFromSupabase: vi.fn().mockResolvedValue(undefined),
  upsertPatientBatch: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../utils/patientMedplumService.js", () => ({
  APP_IDENTIFIER_SYSTEM: "urn:synthetic:test",
  ensureMedplumPatient: vi.fn(),
  createIfMissing: vi.fn().mockResolvedValue({ id: "synthetic-resource" }),
  resolveAudioAttachment: vi.fn().mockResolvedValue(null),
  carePlanItemToCarePlan: vi.fn(),
  upsertPlayableMedia: vi.fn(),
}));

const alpha = { id: "record-a", idNumber: "synthetic-a", firstName: "Alpha", therapistId: "test-owner" };
const beta = { id: "record-b", idNumber: "synthetic-b", firstName: "Beta", therapistId: "test-owner" };

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  localStorage.setItem("mc_therapistId", "test-owner");
  vi.spyOn(window, "alert").mockImplementation(() => {});
  vi.spyOn(window, "confirm").mockReturnValue(true);
  idbGet.mockResolvedValue([alpha, beta]);
  loadPatientsFromSupabase.mockResolvedValue([alpha, beta]);
  medplum.getAccessToken.mockReturnValue("synthetic-token-for-test");
  ensureMedplumPatient.mockImplementation(async p => "remote-" + p.idNumber);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
});

async function renderReadyPatients() {
  const hook = renderHook(usePatients);
  await waitFor(() => {
    expect(loadPatientsFromSupabase).toHaveBeenCalledTimes(1);
    expect(hook.result.current.patients).toHaveLength(2);
    expect(idbSet).toHaveBeenCalled();
  });
  return hook;
}

function startBulk(result, pending) {
  ensureMedplumPatient.mockImplementationOnce(() => pending.promise);
  let operation;
  act(() => { operation = result.current.handleSyncAllToMedplum(); });
  return operation;
}

describe("patient state snapshot", () => {
  it("applies two updates in one React batch without losing either record", () => {
    const { result } = renderHook(usePatientState);
    const original = result.current;
    act(() => {
      original.setPatients(prev => [...prev, alpha]);
      original.setPatients(prev => [...prev, beta]);
      expect(original.getPatients()).toEqual([alpha, beta]);
    });
    expect(result.current.patients).toEqual([alpha, beta]);
  });

  it("derives the selected patient from the latest records rather than a stale copy", () => {
    const { result } = renderHook(usePatientState);
    act(() => {
      result.current.setPatients([alpha, beta]);
      result.current.handleSelectPatient(" synthetic-a ");
    });
    expect(result.current.selectedPatient).toEqual(alpha);
    act(() => {
      result.current.setPatients(prev => prev.map(p => p.id === alpha.id ? { ...p, firstName: "Edited" } : p));
    });
    expect(result.current.selectedPatient.firstName).toBe("Edited");
    expect(result.current.findPatientById("synthetic-a").firstName).toBe("Edited");
  });

  it("rejects invalid state without replacing the existing records", () => {
    const { result } = renderHook(usePatientState);
    act(() => { result.current.setPatients([alpha]); });
    expect(() => result.current.setPatients(null)).toThrow(TypeError);
    expect(result.current.getPatients()).toEqual([alpha]);
  });
});

describe("bulk Medplum sync concurrency (mocked services)", () => {
  it("preserves edits and a new patient while a sync is in flight, and reads the next record fresh", async () => {
    const { result } = await renderReadyPatients();
    const pending = deferred();
    const operation = startBulk(result, pending);
    expect(ensureMedplumPatient).toHaveBeenCalledTimes(1);
    await act(async () => {
      await result.current.handleUpdatePatientInline({ idNumber: alpha.idNumber, firstName: "Edited alpha" });
      await result.current.handleUpdatePatientInline({ idNumber: beta.idNumber, firstName: "Edited beta" });
      medplum.getAccessToken.mockReturnValue(null);
      await result.current.handleCreatePatient({ idNumber: "synthetic-c", firstName: "New" });
      medplum.getAccessToken.mockReturnValue("synthetic-token-for-test");
    });
    await act(async () => { pending.resolve("remote-alpha"); await operation; });
    expect(result.current.patients).toHaveLength(3);
    expect(result.current.patients.find(p => p.idNumber === alpha.idNumber)).toMatchObject({
      firstName: "Edited alpha", medplumId: "remote-alpha", medplumSyncStatus: "ok",
    });
    expect(result.current.patients.find(p => p.idNumber === "synthetic-c").firstName).toBe("New");
    expect(ensureMedplumPatient.mock.calls[1][0]).toMatchObject({ idNumber: beta.idNumber, firstName: "Edited beta" });
  });

  it("skips a patient removed before its turn and does not restore it locally", async () => {
    const { result } = await renderReadyPatients();
    const pending = deferred();
    const operation = startBulk(result, pending);
    await act(async () => { await result.current.handleDeletePatient(beta.idNumber); });
    await act(async () => { pending.resolve("remote-alpha"); await operation; });
    expect(deletePatientFromSupabase).toHaveBeenCalledWith(beta.idNumber, "test-owner", false);
    expect(ensureMedplumPatient).toHaveBeenCalledTimes(1);
    expect(result.current.patients.map(p => p.idNumber)).toEqual([alpha.idNumber]);
  });

  it("does not restore the currently syncing patient after deletion", async () => {
    const { result } = await renderReadyPatients();
    const pending = deferred();
    const operation = startBulk(result, pending);
    await act(async () => { await result.current.handleDeletePatient(alpha.idNumber); });
    await act(async () => { pending.resolve("remote-alpha"); await operation; });
    expect(result.current.patients.map(p => p.idNumber)).toEqual([beta.idNumber]);
  });

  it("preserves an edit when the in-flight sync fails and continues to the next patient", async () => {
    const { result } = await renderReadyPatients();
    const pending = deferred();
    const operation = startBulk(result, pending);
    vi.spyOn(console, "error").mockImplementation(() => {});
    await act(async () => {
      await result.current.handleUpdatePatientInline({ idNumber: alpha.idNumber, firstName: "Edited during failure" });
    });
    await act(async () => { pending.reject(new Error("Synthetic failure")); await operation; });
    expect(result.current.patients.find(p => p.idNumber === alpha.idNumber)).toMatchObject({
      firstName: "Edited during failure", medplumSyncStatus: "error",
    });
    expect(result.current.patients.find(p => p.idNumber === beta.idNumber).medplumSyncStatus).toBe("ok");
  });
});
