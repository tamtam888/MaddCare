// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usePatients } from "./usePatients.js";
import { usePatientState } from "./usePatientState.js";
import PatientHistory from "../components/PatientHistory.jsx";
import CarePlanSection from "../components/CarePlanSection.jsx";
import { idbGet, idbSet, loadPatientsFromLocalStorage, safeWriteLocalBackup } from "../utils/patientLocalStorage.js";
import { loadPatientsFromSupabase, deletePatientFromSupabase, upsertPatientBatch } from "../utils/patientCloudService.js";
import { createIfMissing, ensureMedplumPatient } from "../utils/patientMedplumService.js";
import { medplum } from "../medplumClient";

vi.mock("../i18n/LanguageContext", () => ({ useLanguage: () => ({ t: key => key, lang: "en" }) }));
vi.mock("../components/CarePlanGoals", () => ({
  default: ({ onChange }) => <button onClick={() => onChange([{ id: "new-goal" }])}>Change goals</button>,
}));
vi.mock("../components/CarePlanExercises", () => ({
  default: ({ onChange }) => <button onClick={() => onChange([{ id: "new-exercise" }])}>Change exercises</button>,
}));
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
  idbSet.mockReset().mockResolvedValue(true);
  loadPatientsFromLocalStorage.mockReset().mockReturnValue([]);
  localStorage.clear();
  localStorage.setItem("mc_therapistId", "test-owner");
  vi.spyOn(window, "alert").mockImplementation(() => {});
  vi.spyOn(window, "confirm").mockReturnValue(true);
  idbGet.mockImplementation(async key => key === "patients_v1" ? [alpha, beta] : null);
  loadPatientsFromSupabase.mockResolvedValue([alpha, beta]);
  medplum.getAccessToken.mockReturnValue("synthetic-token-for-test");
  ensureMedplumPatient.mockImplementation(async p => "remote-" + p.idNumber);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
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

describe("focused patient detail updates", () => {
  it("preserves a newly attached report and its history when an earlier field callback runs", async () => {
    const { result } = await renderReadyPatients();
    const update = result.current.handleUpdatePatientInline;
    medplum.getAccessToken.mockReturnValue(null);
    await act(async () => {
      await result.current.handleSaveReportEntry(alpha.idNumber, { id: "report-1", name: "Synthetic report" });
      await update(alpha.idNumber, { phone: "555-0100" });
    });
    const patient = result.current.patients.find(p => p.idNumber === alpha.idNumber);
    expect(patient.phone).toBe("555-0100");
    expect(patient.reports).toEqual([expect.objectContaining({ id: "report-1" })]);
    expect(patient.history).toEqual([expect.objectContaining({ id: "report-1" })]);
    expect(result.current.patients.find(p => p.idNumber === beta.idNumber).phone).not.toBe("555-0100");
  });

  it("composes functional patches from the same callback against the latest record", async () => {
    const { result } = await renderReadyPatients();
    const update = result.current.handleUpdatePatientInline;
    await act(async () => {
      await update(alpha.idNumber, { carePlanDraft: { id: "draft", goals: [], exercises: [] } });
      await update(alpha.idNumber, p => ({ carePlanDraft: { ...p.carePlanDraft, goals: [{ id: "goal" }] } }));
      await update(alpha.idNumber, p => ({ carePlanDraft: { ...p.carePlanDraft, exercises: [{ id: "exercise" }] } }));
    });
    expect(result.current.patients.find(p => p.idNumber === alpha.idNumber).carePlanDraft).toMatchObject({
      goals: [{ id: "goal" }], exercises: [{ id: "exercise" }],
    });
  });

  it("allows explicit clearing of draft, consent date, and the last history item", async () => {
    const { result } = await renderReadyPatients();
    await act(async () => {
      await result.current.handleUpdatePatientInline(alpha.idNumber, {
        carePlanDraft: { id: "draft" }, videoConsentGiven: true, videoConsentDate: "2026-01-01",
        history: [{ id: "note" }], phone: "555-0100",
      });
      await result.current.handleUpdatePatientInline(alpha.idNumber, {
        carePlanDraft: null, videoConsentGiven: false, videoConsentDate: null, history: [], phone: "",
      });
    });
    expect(result.current.patients.find(p => p.idNumber === alpha.idNumber)).toMatchObject({
      carePlanDraft: null, videoConsentGiven: false, videoConsentDate: null, history: [], phone: "",
    });
  });

  it("ignores unrelated fields and does not change the selected patient", async () => {
    const { result } = await renderReadyPatients();
    act(() => result.current.handleSelectPatient(beta.idNumber));
    await act(async () => {
      await result.current.handleUpdatePatientInline(alpha.idNumber, {
        phone: "555-0100", therapistId: "unexpected-owner", idNumber: "unexpected-id",
      });
    });
    expect(result.current.selectedPatient.idNumber).toBe(beta.idNumber);
    expect(result.current.patients.find(p => p.idNumber === alpha.idNumber)).toMatchObject({
      therapistId: "test-owner", idNumber: alpha.idNumber, phone: "555-0100",
    });
  });

  it("does not recreate a removed patient from a late detail callback", async () => {
    const { result } = await renderReadyPatients();
    const update = result.current.handleUpdatePatientInline;
    await act(async () => {
      await result.current.handleDeletePatient(alpha.idNumber);
      await update(alpha.idNumber, { phone: "555-0100" });
    });
    expect(result.current.patients.map(p => p.idNumber)).toEqual([beta.idNumber]);
  });
});

describe("detail component mutation contracts", () => {
  it("adds a history entry without dropping entries not yet visible in the component", () => {
    const visible = { id: "old", type: "note", title: "Old note", date: "2026-01-01" };
    const addedElsewhere = { id: "concurrent", type: "report", title: "New report", date: "2026-01-02" };
    const onMutateHistory = vi.fn();
    render(<PatientHistory history={[visible]} onMutateHistory={onMutateHistory} />);
    fireEvent.click(screen.getByRole("button", { name: "historyAddEntry" }));
    const mutate = onMutateHistory.mock.calls[0][0];
    const next = mutate([visible, addedElsewhere]);
    expect(next).toHaveLength(3);
    expect(next).toEqual(expect.arrayContaining([visible, addedElsewhere]));
  });

  it("removes only the requested history entry from the latest list", () => {
    const visible = { id: "old", type: "note", title: "Old note", date: "2026-01-01" };
    const addedElsewhere = { id: "concurrent", type: "report", title: "New report", date: "2026-01-02" };
    const onMutateHistory = vi.fn();
    render(<PatientHistory history={[visible]} onMutateHistory={onMutateHistory} />);
    fireEvent.click(screen.getByRole("button", { name: "deleteEntry" }));
    expect(onMutateHistory.mock.calls[0][0]([visible, addedElsewhere])).toEqual([addedElsewhere]);
  });

  it("merges goals and exercises against the latest draft rather than rendered props", () => {
    const patient = { ...alpha, carePlanDraft: { id: "draft", goals: [], exercises: [] } };
    const onPatchPatient = vi.fn();
    render(<CarePlanSection patient={patient} onPatchPatient={onPatchPatient} />);
    fireEvent.click(screen.getByRole("button", { name: "Change goals" }));
    fireEvent.click(screen.getByRole("button", { name: "Change exercises" }));
    const withGoals = { ...patient, ...onPatchPatient.mock.calls[0][0](patient) };
    const withBoth = { ...withGoals, ...onPatchPatient.mock.calls[1][0](withGoals) };
    expect(withBoth.carePlanDraft).toMatchObject({
      id: "draft", goals: [{ id: "new-goal" }], exercises: [{ id: "new-exercise" }],
    });
  });
});

describe("durable offline patient edits (synthetic IndexedDB and cloud)", () => {
  it("retains a locally saved edit across offline restart, then replays it against the unchanged cloud record", async () => {
    const records = new Map([["patients_v1", [alpha, beta]]]);
    idbGet.mockImplementation(async key => records.get(key) ?? null);
    idbSet.mockImplementation(async (key, value, additional = []) => {
      records.set(key, structuredClone(value));
      for (const [k, v] of additional) records.set(k, structuredClone(v));
      return true;
    });
    const connectivity = vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
    let hook = await renderReadyPatients();
    connectivity.mockReturnValue(false);
    act(() => window.dispatchEvent(new Event("offline")));
    await act(async () => {
      await hook.result.current.handleUpdatePatientInline(alpha.idNumber, { phone: "555-0101" });
    });
    await waitFor(() => {
      expect(records.get("patients_v1").find(p => p.idNumber === alpha.idNumber).phone).toBe("555-0101");
      expect(records.get("patients_pending_v1:test-owner:therapist").entries).toHaveLength(1);
    });
    hook.unmount();

    hook = renderHook(usePatients);
    await waitFor(() => {
      expect(hook.result.current.patients.find(p => p.idNumber === alpha.idNumber)?.phone).toBe("555-0101");
    });
    hook.unmount();

    connectivity.mockReturnValue(true);
    hook = renderHook(usePatients);
    await waitFor(() => expect(loadPatientsFromSupabase).toHaveBeenCalledTimes(2));
    await waitFor(() => {
      expect(hook.result.current.patients.find(p => p.idNumber === alpha.idNumber)?.phone).toBe("555-0101");
    });
    await waitFor(() => {
      expect(records.get("patients_pending_v1:test-owner:therapist").entries).toHaveLength(0);
    }, { timeout: 2500 });
    expect(records.get("patients_v1").find(p => p.idNumber === alpha.idNumber).phone).toBe("555-0101");
  });

  it("keeps a recovered pending edit when the cloud has a different version instead of overwriting it", async () => {
    const localEdit = { ...alpha, phone: "555-0101" };
    const entries = [{ revision: "test-revision", base: alpha, patient: localEdit }];
    idbGet.mockImplementation(async key => key === "patients_v1" ? [localEdit, beta] : { version: 1, entries });
    loadPatientsFromSupabase.mockResolvedValue([ { ...alpha, phone: "555-0199" }, beta ]);
    const { result } = await renderReadyPatients();
    await waitFor(() => expect(result.current.cloudSyncStatusFor(alpha.idNumber)).toBe("error"));
    expect(result.current.patients.find(p => p.idNumber === alpha.idNumber).phone).toBe("555-0101");
    expect(idbSet).toHaveBeenLastCalledWith(
      "patients_v1", expect.any(Array),
      [["patients_pending_v1:test-owner:therapist", { version: 1, entries }]],
    );
  });
});

describe("local recovery safeguards", () => {
  it("does not resurrect legacy records when IndexedDB contains an intentionally empty list", async () => {
    idbGet.mockImplementation(async key => key === "patients_v1" ? [] : null);
    loadPatientsFromLocalStorage.mockReturnValue([alpha]);
    loadPatientsFromSupabase.mockResolvedValue([]);
    const { result } = renderHook(usePatients);
    await waitFor(() => expect(result.current.localStorageStatus).toBe("ready"));
    await waitFor(() => expect(idbSet).toHaveBeenCalled());
    expect(result.current.patients).toEqual([]);
    expect(loadPatientsFromLocalStorage).not.toHaveBeenCalled();
    expect(idbSet.mock.lastCall[1]).toEqual([]);
  });

  it("does not erase another therapist's cached records when saving the visible list", async () => {
    const hidden = { id: "hidden-record", idNumber: "synthetic-hidden", firstName: "Other therapist", therapistId: "other-owner" };
    idbGet.mockImplementation(async key => key === "patients_v1" ? [alpha, beta, hidden] : null);
    const { result } = await renderReadyPatients();
    await act(async () => { await result.current.handleUpdatePatientInline(alpha.idNumber, { phone: "555-0102" }); });
    await waitFor(() => expect(idbSet.mock.lastCall[1]).toEqual(expect.arrayContaining([
      expect.objectContaining({ idNumber: hidden.idNumber, therapistId: "other-owner" }),
      expect.objectContaining({ idNumber: alpha.idNumber, phone: "555-0102" }),
    ])));
    expect(result.current.patients.map(p => p.idNumber)).toEqual([alpha.idNumber, beta.idNumber]);
  });

  it("blocks cloud merge and cache writes after a journal read failure", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    idbGet.mockImplementation(async key => {
      if (key === "patients_v1") return [alpha, beta];
      throw new Error("Synthetic journal read failure");
    });
    const { result } = renderHook(usePatients);
    await waitFor(() => expect(result.current.localStorageStatus).toBe("error"));
    expect(result.current.patients).toHaveLength(2);
    expect(loadPatientsFromSupabase).not.toHaveBeenCalled();
    expect(idbSet).not.toHaveBeenCalled();
    await act(async () => { await result.current.handleUpdatePatientInline(alpha.idNumber, { phone: "555-0102" }); });
    expect(idbSet).not.toHaveBeenCalled();
    expect(result.current.localStorageStatus).toBe("error");
  });

  it("reports an unsuccessful save and retains the last committed backup", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { result } = await renderReadyPatients();
    await waitFor(() => expect(safeWriteLocalBackup).toHaveBeenCalled());
    safeWriteLocalBackup.mockClear();
    idbSet.mockRejectedValueOnce(new Error("Synthetic storage quota error"));
    await act(async () => { await result.current.handleUpdatePatientInline(alpha.idNumber, { phone: "555-0102" }); });
    await waitFor(() => expect(result.current.localStorageStatus).toBe("error"));
    expect(result.current.cloudSyncStatusFor(alpha.idNumber)).toBe("local-error");
    expect(result.current.patients.find(p => p.idNumber === alpha.idNumber).phone).toBe("555-0102");
    expect(safeWriteLocalBackup).not.toHaveBeenCalled();
  });

  it("does not bypass a known conflict when the user edits the same record again", async () => {
    const localEdit = { ...alpha, phone: "555-0101" };
    const entries = [{ revision: "test-revision", base: alpha, patient: localEdit }];
    idbGet.mockImplementation(async key => key === "patients_v1" ? [localEdit, beta] : { version: 1, entries });
    loadPatientsFromSupabase.mockResolvedValue([{ ...alpha, phone: "555-0199" }, beta]);
    const { result } = await renderReadyPatients();
    await waitFor(() => expect(result.current.cloudSyncStatusFor(alpha.idNumber)).toBe("error"));
    await act(async () => { await result.current.handleUpdatePatientInline(alpha.idNumber, { email: "synthetic@example.invalid" }); });
    await waitFor(() => expect(result.current.cloudSyncStatusFor(alpha.idNumber)).toBe("error"));
    expect(result.current.patients.find(p => p.idNumber === alpha.idNumber)).toMatchObject({
      phone: "555-0101", email: "synthetic@example.invalid",
    });
    expect(idbSet.mock.lastCall[2][0][1].entries[0].patient.email).toBe("synthetic@example.invalid");
  });
});

describe("daily local recovery checkpoint", () => {
  it("saves a signed-in therapist's committed offline edit and pending journal without other therapists' records", async () => {
    localStorage.setItem("mc_logged_in", "1");
    const hidden = { ...beta, id: "hidden", idNumber: "hidden", therapistId: "other-owner" };
    const records = new Map([["patients_v1", [alpha, hidden]]]);
    idbGet.mockImplementation(async key => records.get(key) ?? null);
    idbSet.mockImplementation(async (key, value, additional = []) => {
      records.set(key, structuredClone(value));
      for (const [k, v] of additional) records.set(k, structuredClone(v));
      return true;
    });
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    const { result } = renderHook(usePatients);
    const key = "patients_daily_backup_v1:patients_pending_v1:test-owner:therapist";
    await waitFor(() => expect(result.current.dailyBackupStatus).toBe("ready"));
    await act(async () => {
      await result.current.handleUpdatePatientInline(alpha.idNumber, { phone: "555-0111" });
    });
    await waitFor(() => {
      const snapshot = records.get(key)?.current;
      expect(snapshot?.patients).toEqual([expect.objectContaining({ idNumber: alpha.idNumber, phone: "555-0111" })]);
      expect(snapshot?.pending.entries).toEqual([expect.objectContaining({ patient: expect.objectContaining({ phone: "555-0111" }) })]);
    });
    expect(loadPatientsFromSupabase).not.toHaveBeenCalled();
    expect(records.get("patients_v1")).toHaveLength(2);
  });
});

describe("local-only recovery integration", () => {
  it("previews without writing, preserves existing records and durably adds missing records offline", async () => {
    localStorage.setItem("mc_logged_in", "1");
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    const records = new Map([["patients_v1", [alpha, beta]]]);
    idbGet.mockImplementation(async key => records.get(key) ?? null);
    idbSet.mockImplementation(async (key, value, additional = []) => {
      records.set(key, structuredClone(value));
      for (const [k, v] of additional) records.set(k, structuredClone(v));
      return true;
    });
    const { result } = renderHook(usePatients);
    await waitFor(() => expect(result.current.dailyBackupStatus).toBe("ready"));
    const missing = { id: "recovered", idNumber: "synthetic-recovered", therapistId: "test-owner", phone: "555-0108" };
    const archive = {
      version: 1, scope: "patients_pending_v1:test-owner:therapist",
      current: { patients: [{ ...alpha, firstName: "Stale" }, missing], pending: { version: 1, entries: [] } },
    };
    expect(await result.current.restoreDailyBackup(archive, true)).toEqual({ added: 1, skipped: 1 });
    expect(result.current.patients).toHaveLength(2);
    await act(async () => { expect(await result.current.restoreDailyBackup(archive, false)).toEqual({ added: 1, skipped: 1 }); });
    expect(result.current.patients.find(p => p.idNumber === alpha.idNumber).firstName).toBe("Alpha");
    expect(records.get("patients_v1")).toEqual(expect.arrayContaining([expect.objectContaining(missing)]));
    expect(records.get("patients_pending_v1:test-owner:therapist").entries).toEqual([
      expect.objectContaining({ recoveryOnly: true, patient: expect.objectContaining(missing) }),
    ]);
    expect(loadPatientsFromSupabase).not.toHaveBeenCalled();
  });
});

describe("demographic form patches", () => {
  it("preserves concurrent clinical data and untouched demographic fields", async () => {
    const { result } = await renderReadyPatients();
    const submit = result.current.handleUpdatePatient;
    medplum.getAccessToken.mockReturnValue(null);
    await act(async () => {
      await result.current.handleSaveReportEntry(alpha.idNumber, { id: "later-report", name: "Synthetic report" });
      await result.current.handleUpdatePatientInline(alpha.idNumber, { phone: "555-0102", videoConsentGiven: true });
      await submit({ _formPatch: true, _originalIdNumber: alpha.idNumber, firstName: "Edited", reports: [{ id: "stale" }], videoConsentGiven: false });
    });
    expect(result.current.patients.find(p => p.idNumber === alpha.idNumber)).toMatchObject({
      firstName: "Edited", phone: "555-0102", videoConsentGiven: true,
      reports: [{ id: "later-report" }], history: [{ id: "later-report" }],
    });
  });
  it("keeps status aliases consistent and honors intentional clearing", async () => {
    const { result } = await renderReadyPatients();
    await act(async () => {
      await result.current.handleUpdatePatientInline(alpha.idNumber, { clinicalStatus: "Stable", email: "test@example.invalid" });
    });
    expect(result.current.patients.find(p => p.idNumber === alpha.idNumber)).toMatchObject({ status: "Stable", clinicalStatus: "Stable" });
    await act(async () => {
      await result.current.handleUpdatePatient({ _formPatch: true, _originalIdNumber: alpha.idNumber, email: "", status: "Disabled" });
    });
    expect(result.current.patients.find(p => p.idNumber === alpha.idNumber)).toMatchObject({ email: "", status: "Disabled", clinicalStatus: "Disabled" });
  });
  it("rejects a form submitted after the original record was removed", async () => {
    const { result } = await renderReadyPatients();
    const submit = result.current.handleUpdatePatient;
    await act(async () => {
      await result.current.handleDeletePatient(alpha.idNumber);
      expect(await submit({ _formPatch: true, _originalIdNumber: alpha.idNumber, firstName: "Late edit" })).toBe(false);
    });
    expect(result.current.patients.map(p => p.idNumber)).toEqual([beta.idNumber]);
  });
});

describe("clinical entry identity and shared sync guard", () => {
  it("confirms report persistence, retains its stable ID on retry and never syncs failed local writes to Medplum", async () => {
    const { result } = await renderReadyPatients();
    medplum.getAccessToken.mockReturnValue("synthetic-token-for-test");
    const entry = { id: "retry-report", title: "Synthetic report", summary: "Synthetic text" };
    vi.spyOn(console, "error").mockImplementation(() => {});
    idbSet.mockRejectedValueOnce(new Error("synthetic storage failure"));
    await act(async () => {
      expect(await result.current.handleSaveReportEntry(alpha.idNumber, entry)).toBe(false);
    });
    expect(ensureMedplumPatient).not.toHaveBeenCalled();
    medplum.getAccessToken.mockReturnValue(null);
    await act(async () => {
      expect(await result.current.handleSaveReportEntry(alpha.idNumber, entry)).toBe(true);
    });
    const patient = result.current.patients.find(p => p.idNumber === alpha.idNumber);
    expect(patient.reports.filter(r => r.id === entry.id)).toHaveLength(1);
    expect(patient.history.filter(h => h.id === entry.id)).toHaveLength(1);
  });

  it("updates an existing report and history entry without duplicating them", async () => {
    const { result } = await renderReadyPatients();
    medplum.getAccessToken.mockReturnValue(null);
    await act(async () => {
      await result.current.handleSaveReportEntry(alpha.idNumber, { id: "report-1", name: "First" });
      await result.current.handleSaveReportEntry(alpha.idNumber, { id: "report-1", name: "Updated" });
      await result.current.handleSaveReportEntry(alpha.idNumber, { id: "report-2", name: "Other" });
    });
    const patient = result.current.patients.find(p => p.idNumber === alpha.idNumber);
    expect(patient.reports.map(r => [r.id, r.name])).toEqual([["report-1", "Updated"], ["report-2", "Other"]]);
    expect(patient.history.map(h => [h.id, h.title])).toEqual([["report-1", "Updated"], ["report-2", "Other"]]);
  });

  it("updates a care plan without duplicate history and retains a different entry type with the same ID", async () => {
    const { result } = await renderReadyPatients();
    medplum.getAccessToken.mockReturnValue(null);
    await act(async () => {
      await result.current.handleSaveReportEntry(alpha.idNumber, { id: "same-id", name: "Report" });
      await result.current.handleSaveCarePlanEntry(alpha.idNumber, { id: "same-id", title: "Plan" });
      await result.current.handleSaveCarePlanEntry(alpha.idNumber, { id: "same-id", title: "Updated plan" });
      result.current.handleDeleteReport(alpha.idNumber, "same-id");
    });
    const patient = result.current.patients.find(p => p.idNumber === alpha.idNumber);
    expect(patient.carePlans).toEqual([expect.objectContaining({ id: "same-id", title: "Updated plan" })]);
    expect(patient.history).toEqual([expect.objectContaining({ id: "same-id", type: "careplan", title: "Updated plan" })]);
    expect(patient.reports).toEqual([]);
  });

  it("shares the in-flight guard between single and bulk Medplum sync", async () => {
    const { result } = await renderReadyPatients();
    const pending = deferred();
    const operation = startBulk(result, pending);
    await act(async () => { await result.current.handleSyncPatientToMedplum(alpha.idNumber); });
    expect(ensureMedplumPatient).toHaveBeenCalledTimes(1);
    await act(async () => { pending.resolve("remote-alpha"); await operation; });
    expect(ensureMedplumPatient).toHaveBeenCalledTimes(2);
  });

  it("does not apply a late sync result to a replacement record with the same IDs", async () => {
    const { result } = await renderReadyPatients();
    const pending = deferred();
    ensureMedplumPatient.mockImplementationOnce(() => pending.promise);
    let operation;
    act(() => { operation = result.current.handleSyncPatientToMedplum(alpha.idNumber); });
    await act(async () => {
      await result.current.handleDeletePatient(alpha.idNumber);
      medplum.getAccessToken.mockReturnValue(null);
      await result.current.handleCreatePatient({ ...alpha, firstName: "Replacement" });
      pending.resolve("stale-remote-id");
      await operation;
    });
    const replacement = result.current.patients.find(p => p.idNumber === alpha.idNumber);
    expect(replacement.firstName).toBe("Replacement");
    expect(replacement.medplumId).not.toBe("stale-remote-id");
    expect(replacement.medplumSyncStatus).toBe("local");
  });
});

describe("history edit isolation and stale care plan imports", () => {
  it("merges only the edited history field with newer fields on the same entry", () => {
    const entry = { id: "note-1", type: "note", date: "2026-12-01T12:34:56Z", title: "Original", summary: "Original text" };
    let current = [entry];
    const mutate = vi.fn(fn => { current = fn(current); });
    const { rerender } = render(<PatientHistory history={current} onMutateHistory={mutate} />);
    fireEvent.click(screen.getByRole("button", { name: "editEntry" }));
    fireEvent.change(screen.getByRole("textbox", { name: "labelTitle" }), { target: { value: "Updated title" } });
    current = [{ ...entry, summary: "Newer clinical text", extraMetadata: "new" }];
    rerender(<PatientHistory history={current} onMutateHistory={mutate} />);
    fireEvent.click(screen.getByRole("button", { name: "save" }));
    expect(current).toEqual([{ ...entry, title: "Updated title", summary: "Newer clinical text", extraMetadata: "new" }]);
  });

  it("shows separate visits even when their text and timestamp are identical", () => {
    const entry = { id: "note-a", type: "note", date: "2026-12-01T12:00:00Z", title: "Same note", summary: "Same text" };
    render(<PatientHistory history={[entry, { ...entry, id: "note-b" }]} />);
    expect(screen.getAllByText("Same note")).toHaveLength(2);
  });

  it("preserves a newer draft if reading an import file finishes after an edit", async () => {
    const original = { id: "draft-1", title: "Original plan", goals: [], exercises: [] };
    let current = { ...alpha, carePlanDraft: original };
    const patch = vi.fn(fn => { current = { ...current, ...fn(current) }; });
    const { container, rerender } = render(<CarePlanSection patient={current} onPatchPatient={patch} />);
    const reading = deferred();
    const file = new File(["{}"], "plan.json", { type: "application/json" });
    Object.defineProperty(file, "text", { value: () => reading.promise });
    fireEvent.change(container.querySelector('input[type="file"]'), { target: { files: [file] } });
    current = { ...current, carePlanDraft: { ...original, goals: [{ id: "new-goal" }] } };
    rerender(<CarePlanSection patient={current} onPatchPatient={patch} />);
    await act(async () => { reading.resolve(JSON.stringify({ id: "imported", title: "Imported plan", goals: [], exercises: [] })); });
    expect(current.carePlanDraft).toEqual({ ...original, goals: [{ id: "new-goal" }] });
    expect(window.alert).toHaveBeenCalledWith(expect.stringContaining("changed during import"));
  });

  it("ignores a care plan file read after the editor was unmounted", async () => {
    const patch = vi.fn();
    const { container, unmount } = render(<CarePlanSection patient={alpha} onPatchPatient={patch} />);
    const reading = deferred();
    const file = new File(["{}"], "plan.json", { type: "application/json" });
    Object.defineProperty(file, "text", { value: () => reading.promise });
    fireEvent.change(container.querySelector('input[type="file"]'), { target: { files: [file] } });
    unmount();
    await act(async () => { reading.resolve(JSON.stringify({ id: "imported" })); });
    expect(patch).not.toHaveBeenCalled();
  });
});

describe("patient deletion reliability", () => {
  it("keeps the latest local edit and its pending journal when cloud deletion fails", async () => {
    const { result } = await renderReadyPatients();
    vi.spyOn(console, "error").mockImplementation(() => {});
    deletePatientFromSupabase.mockRejectedValueOnce(new Error("Synthetic deletion failure"));
    await act(async () => {
      await result.current.handleUpdatePatientInline(alpha.idNumber, { phone: "555-0109" });
      await result.current.handleDeletePatient(alpha.idNumber);
    });
    expect(result.current.patients.find(p => p.idNumber === alpha.idNumber).phone).toBe("555-0109");
    expect(idbSet.mock.lastCall[2][0][1].entries).toEqual([
      expect.objectContaining({ patient: expect.objectContaining({ idNumber: alpha.idNumber, phone: "555-0109" }) }),
    ]);
  });

  it("ignores a cloud snapshot requested before a completed deletion", async () => {
    const { result } = await renderReadyPatients();
    const pending = deferred();
    loadPatientsFromSupabase.mockImplementationOnce(() => pending.promise);
    await act(async () => { window.dispatchEvent(new Event("online")); });
    expect(loadPatientsFromSupabase).toHaveBeenCalledTimes(2);
    await act(async () => { await result.current.handleDeletePatient(alpha.idNumber); });
    await act(async () => { pending.resolve([alpha, beta]); });
    expect(result.current.patients.map(p => p.idNumber)).toEqual([beta.idNumber]);
  });
});

describe("reconnect reconciliation gate", () => {
  it("distinguishes an unconfirmed local save from a durable offline edit", async () => {
    const { result } = await renderReadyPatients();
    const save = deferred();
    idbSet.mockImplementationOnce(() => save.promise);
    act(() => window.dispatchEvent(new Event("offline")));
    let operation;
    act(() => { operation = result.current.handleUpdatePatientInline(alpha.idNumber, { phone: "555-0140" }); });
    expect(result.current.cloudSyncStatusFor(alpha.idNumber)).toBe("saving");
    await act(async () => { save.resolve(true); await operation; });
    expect(result.current.cloudSyncStatusFor(alpha.idNumber)).toBe("offline");
    expect(upsertPatientBatch).not.toHaveBeenCalled();
  });

  it("does not report an older cloud acknowledgment as saving the newer offline edit", async () => {
    const { result } = await renderReadyPatients();
    vi.useFakeTimers();
    const remote = deferred();
    upsertPatientBatch.mockImplementationOnce(() => remote.promise);
    await act(async () => {
      await result.current.handleUpdatePatientInline(alpha.idNumber, { phone: "555-0141" });
      await vi.advanceTimersByTimeAsync(900);
    });
    expect(upsertPatientBatch).toHaveBeenCalledTimes(1);
    act(() => window.dispatchEvent(new Event("offline")));
    await act(async () => {
      await result.current.handleUpdatePatientInline(alpha.idNumber, { phone: "555-0142" });
    });
    expect(result.current.cloudSyncStatusFor(alpha.idNumber)).toBe("offline");
    await act(async () => { remote.resolve(); await vi.advanceTimersByTimeAsync(100); });
    expect(result.current.cloudSyncStatusFor(alpha.idNumber)).toBe("offline");
    expect(result.current.patients.find(p => p.idNumber === alpha.idNumber).phone).toBe("555-0142");
    expect(idbSet.mock.lastCall[2][0][1].entries).toEqual([expect.objectContaining({
      patient: expect.objectContaining({ phone: "555-0142" }),
      base: expect.objectContaining({ phone: "555-0141" }),
    })]);
  });

  it("never sends a previously queued edit before checking the newly connected cloud, and retains a conflicting edit", async () => {
    const { result } = await renderReadyPatients();
    vi.useFakeTimers();
    await act(async () => {
      await result.current.handleUpdatePatientInline(alpha.idNumber, { phone: "555-0120" });
    });
    act(() => window.dispatchEvent(new Event("offline")));
    const remote = deferred();
    loadPatientsFromSupabase.mockImplementationOnce(() => remote.promise);
    await act(async () => { window.dispatchEvent(new Event("online")); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1200); });
    expect(upsertPatientBatch).not.toHaveBeenCalled();
    await act(async () => { remote.resolve([{ ...alpha, phone: "555-0199" }, beta]); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1200); });
    expect(upsertPatientBatch).not.toHaveBeenCalled();
    expect(result.current.patients.find(p => p.idNumber === alpha.idNumber).phone).toBe("555-0120");
    expect(result.current.cloudSyncStatusFor(alpha.idNumber)).toBe("error");
    expect(idbSet.mock.lastCall[2][0][1].entries).toEqual([
      expect.objectContaining({ patient: expect.objectContaining({ phone: "555-0120" }) }),
    ]);
  });

  it("sends the durable edit only after reconnect confirms the original cloud version", async () => {
    const { result } = await renderReadyPatients();
    vi.useFakeTimers();
    act(() => window.dispatchEvent(new Event("offline")));
    await act(async () => {
      await result.current.handleUpdatePatientInline(alpha.idNumber, { phone: "555-0121" });
    });
    const remote = deferred();
    loadPatientsFromSupabase.mockImplementationOnce(() => remote.promise);
    await act(async () => { window.dispatchEvent(new Event("online")); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1200); });
    expect(upsertPatientBatch).not.toHaveBeenCalled();
    await act(async () => { remote.resolve([alpha, beta]); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1200); });
    expect(upsertPatientBatch).toHaveBeenCalledTimes(1);
    expect(upsertPatientBatch.mock.calls[0][0]).toEqual([expect.objectContaining({ idNumber: alpha.idNumber, phone: "555-0121" })]);
    expect(idbSet.mock.lastCall[2][0][1].entries).toEqual([]);
  });

  it.each([
    { name: "unchanged cloud", remote: alpha, expectedStatus: "ok", sends: 1 },
    { name: "concurrent cloud edit", remote: { ...alpha, phone: "555-0199" }, expectedStatus: "error", sends: 0 },
  ])("rechecks immediately after repeated reconnect during a stale read ($name)", async ({ remote, expectedStatus, sends }) => {
    const { result } = await renderReadyPatients();
    vi.useFakeTimers();
    const staleRead = deferred();
    const freshRead = deferred();
    loadPatientsFromSupabase
      .mockImplementationOnce(() => staleRead.promise)
      .mockImplementationOnce(() => freshRead.promise);

    await act(async () => { window.dispatchEvent(new Event("online")); });
    expect(loadPatientsFromSupabase).toHaveBeenCalledTimes(2);
    act(() => window.dispatchEvent(new Event("offline")));
    await act(async () => {
      await result.current.handleUpdatePatientInline(alpha.idNumber, { phone: "555-0128" });
    });
    await act(async () => { window.dispatchEvent(new Event("online")); });
    act(() => window.dispatchEvent(new Event("offline")));
    await act(async () => { window.dispatchEvent(new Event("online")); });
    expect(loadPatientsFromSupabase).toHaveBeenCalledTimes(2);

    // The old read would report an unchanged record, but must not authorize
    // replay after the connection generation has changed.
    await act(async () => { staleRead.resolve([alpha, beta]); });
    expect(loadPatientsFromSupabase).toHaveBeenCalledTimes(3);
    await act(async () => { await vi.advanceTimersByTimeAsync(1200); });
    expect(upsertPatientBatch).not.toHaveBeenCalled();

    await act(async () => { freshRead.resolve([remote, beta]); });
    await act(async () => { await vi.advanceTimersByTimeAsync(1200); });
    expect(loadPatientsFromSupabase).toHaveBeenCalledTimes(3);
    expect(upsertPatientBatch).toHaveBeenCalledTimes(sends);
    expect(result.current.patients.find(p => p.idNumber === alpha.idNumber).phone).toBe("555-0128");
    expect(result.current.cloudSyncStatusFor(alpha.idNumber)).toBe(expectedStatus);
    if (sends) {
      expect(idbSet.mock.lastCall[2][0][1].entries).toEqual([]);
    } else {
      expect(idbSet.mock.lastCall[2][0][1].entries).toEqual([
        expect.objectContaining({ patient: expect.objectContaining({ phone: "555-0128" }) }),
      ]);
    }
  });

  it("retains the original patient and does not issue any cloud deletion for an unsupported ID change", async () => {
    const { result } = await renderReadyPatients();
    await act(async () => {
      expect(await result.current.handleUpdatePatient({
        _formPatch: true, _originalIdNumber: alpha.idNumber, idNumber: "replacement-id",
      })).toBe(false);
    });
    expect(result.current.patients.map(p => p.idNumber)).toEqual([alpha.idNumber, beta.idNumber]);
    expect(deletePatientFromSupabase).not.toHaveBeenCalled();
    expect(upsertPatientBatch).not.toHaveBeenCalled();
  });
});

it("confirms local transcription persistence and retries without duplicating a history record", async () => {
  const { result } = await renderReadyPatients();
  await act(async () => { await Promise.resolve(); });
  let fail = true;
  idbSet.mockImplementation(async (_key, records) => {
    if (fail && Array.isArray(records) && records.some(p => p.history?.some(h => h.id === "retry-visit"))) {
      fail = false;
      throw new Error("Synthetic local storage failure");
    }
    return true;
  });
  await act(async () => {
    expect(await result.current.handleSaveTranscription(alpha.idNumber, "First draft", null, "retry-visit")).toBe(false);
  });
  await act(async () => {
    expect(await result.current.handleSaveTranscription(alpha.idNumber, "Revised draft", null, "retry-visit")).toBe(true);
  });
  const entries = result.current.patients.find(p => p.idNumber === alpha.idNumber).history;
  expect(entries.filter(h => h.id === "retry-visit")).toEqual([expect.objectContaining({ summary: "Revised draft" })]);
});

describe("cross-device absence safeguards (synthetic data only)", () => {
  const journalKey = "patients_pending_v1:test-owner:therapist";

  function durableCache(entries = [], patients = [alpha, beta]) {
    const records = new Map([["patients_v1", patients], [journalKey, { version: 1, entries }]]);
    idbGet.mockImplementation(async key => records.get(key) ?? null);
    idbSet.mockImplementation(async (key, value, additional = []) => {
      records.set(key, structuredClone(value));
      for (const [k, v] of additional) records.set(k, structuredClone(v));
      return true;
    });
    return records;
  }

  it("holds a clean missing record outside the active list, preserves it in the recovery checkpoint and across reload", async () => {
    localStorage.setItem("mc_logged_in", "1");
    const records = durableCache();
    loadPatientsFromSupabase.mockResolvedValue([beta]);
    let hook = renderHook(usePatients);
    await waitFor(() => {
      expect(hook.result.current.patients.map(p => p.idNumber)).toEqual([beta.idNumber]);
      expect(hook.result.current.quarantinedCount).toBe(1);
      expect(records.get(journalKey).entries[0]).toMatchObject({ cloudMissing: true, recoveryOnly: true, patient: expect.objectContaining(alpha) });
      expect(records.get("patients_v1").map(p => p.idNumber)).toEqual([beta.idNumber]);
    });
    await waitFor(() => expect(records.get("patients_daily_backup_v1:" + journalKey)?.current.patients)
      .toEqual(expect.arrayContaining([expect.objectContaining(alpha)])));
    await act(async () => { await hook.result.current.handleCreatePatient(alpha); });
    expect(hook.result.current.patients.map(p => p.idNumber)).toEqual([beta.idNumber]);
    hook.unmount();
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    hook = renderHook(usePatients);
    await waitFor(() => expect(hook.result.current.localStorageStatus).toBe("ready"));
    expect(hook.result.current.patients.map(p => p.idNumber)).toEqual([beta.idNumber]);
    expect(hook.result.current.quarantinedCount).toBe(1);
    expect(upsertPatientBatch).not.toHaveBeenCalled();
  });

  it("preserves an unsynced edit to a now-missing cloud record without replaying it", async () => {
    const edited = { ...alpha, phone: "555-0190" };
    const records = durableCache([{ revision: "offline-edit", base: alpha, patient: edited }], [edited, beta]);
    loadPatientsFromSupabase.mockResolvedValue([beta]);
    const { result } = renderHook(usePatients);
    await waitFor(() => expect(result.current.quarantinedCount).toBe(1));
    expect(result.current.patients.map(p => p.idNumber)).toEqual([beta.idNumber]);
    expect(records.get(journalKey).entries[0]).toMatchObject({ cloudMissing: true, patient: edited, base: alpha });
    expect(result.current.cloudSyncStatusFor(alpha.idNumber)).toBe("error");
    expect(upsertPatientBatch).not.toHaveBeenCalled();
  });

  it("keeps a truly new offline patient active and sends it as an insert", async () => {
    const fresh = { ...alpha, idNumber: "synthetic-new", id: "new" };
    const records = durableCache([{ revision: "offline-create", base: null, patient: fresh }], [fresh, beta]);
    let intentWasDurable = false;
    upsertPatientBatch.mockImplementationOnce(async () => {
      intentWasDurable = records.get(journalKey).entries[0].insertAttempted === true;
    });
    loadPatientsFromSupabase.mockResolvedValue([beta]);
    const { result } = renderHook(usePatients);
    await waitFor(() => expect(upsertPatientBatch).toHaveBeenCalled(), { timeout: 2500 });
    expect(result.current.quarantinedCount).toBe(0);
    expect(result.current.patients.map(p => p.idNumber)).toContain(fresh.idNumber);
    expect(upsertPatientBatch.mock.calls[0][1].get(fresh.idNumber)).toBeNull();
    expect(intentWasDurable).toBe(true);
  });

  it("holds a previously attempted insert with no cloud row instead of recreating it after a lost response", async () => {
    const records = durableCache([{ revision: "lost-response", base: null, patient: alpha, insertAttempted: true }]);
    loadPatientsFromSupabase.mockResolvedValue([beta]);
    const { result } = renderHook(usePatients);
    await waitFor(() => expect(result.current.quarantinedCount).toBe(1));
    expect(records.get(journalKey).entries[0]).toMatchObject({ cloudMissing: true, insertAttempted: true, patient: alpha });
    expect(result.current.patients.map(p => p.idNumber)).toEqual([beta.idNumber]);
    expect(upsertPatientBatch).not.toHaveBeenCalled();
  });

  it("never treats a failed cloud read as disappearance", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const records = durableCache();
    loadPatientsFromSupabase.mockRejectedValue(new Error("Synthetic interrupted request"));
    const { result } = renderHook(usePatients);
    await waitFor(() => expect(loadPatientsFromSupabase).toHaveBeenCalled());
    expect(result.current.patients.map(p => p.idNumber)).toEqual([alpha.idNumber, beta.idNumber]);
    expect(result.current.quarantinedCount).toBe(0);
    expect(records.get(journalKey).entries).toEqual([]);
    expect(upsertPatientBatch).not.toHaveBeenCalled();
  });

  it("returns an identical authorized cloud record to the active list without sending a write", async () => {
    const records = durableCache([{ revision: "held", base: alpha, patient: alpha, cloudMissing: true, recoveryOnly: true }], [beta]);
    const { result } = renderHook(usePatients);
    await waitFor(() => expect(result.current.patients.map(p => p.idNumber)).toContain(alpha.idNumber));
    expect(result.current.quarantinedCount).toBe(0);
    await waitFor(() => expect(records.get(journalKey).entries).toEqual([]));
    expect(upsertPatientBatch).not.toHaveBeenCalled();
  });

  it("reconciles when the therapist returns to an open app", async () => {
    durableCache();
    const { result } = await renderReadyPatients();
    loadPatientsFromSupabase.mockResolvedValue([beta]);
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await waitFor(() => expect(result.current.quarantinedCount).toBe(1));
    expect(result.current.patients.map(p => p.idNumber)).toEqual([beta.idNumber]);
  });

  it("does not send a patient history after reconciliation removes the patient during external sync", async () => {
    const shared = {...alpha,therapistId:"other-owner",allowedTherapists:["test-owner"],
      history:[{id:"synthetic-visit",summary:"Synthetic history"}]};
    durableCache([], [shared,beta]);
    loadPatientsFromSupabase.mockResolvedValue([shared,beta]);
    const { result } = await renderReadyPatients();
    const pending = deferred();
    ensureMedplumPatient.mockImplementationOnce(()=>pending.promise);
    let sync;
    act(()=>{sync=result.current.handleSyncPatientToMedplum(shared.idNumber);});
    expect(ensureMedplumPatient).toHaveBeenCalledTimes(1);
    loadPatientsFromSupabase.mockResolvedValue([beta]);
    await act(async()=>{window.dispatchEvent(new Event("focus"));});
    await waitFor(()=>expect(result.current.patients.map(p=>p.idNumber)).toEqual([beta.idNumber]));
    await act(async()=>{pending.resolve("synthetic-remote");await sync;});
    expect(createIfMissing).not.toHaveBeenCalled();
    expect(result.current.quarantinedCount).toBe(1);
  });
  it("keeps a differing remote copy quarantined, rather than replacing the recovery copy", async () => {
    const records = durableCache([{ revision: "held", base: alpha, patient: alpha, cloudMissing: true, recoveryOnly: true }], [beta]);
    loadPatientsFromSupabase.mockResolvedValue([{ ...alpha, phone: "555-0199" }, beta]);
    const { result } = renderHook(usePatients);
    await waitFor(() => expect(idbSet).toHaveBeenCalled());
    expect(result.current.patients.map(p => p.idNumber)).toEqual([beta.idNumber]);
    expect(records.get(journalKey).entries[0].patient).toEqual(alpha);
    expect(result.current.quarantinedCount).toBe(1);
  });
});

it("protects an already-saved visit from a different recovered checkpoint while allowing an identical retry", async () => {
  const { result } = await renderReadyPatients();
  await act(async () => {
    expect(await result.current.handleSaveTranscription(alpha.idNumber, "Original synthetic visit", null, "checkpoint-visit")).toBe(true);
  });
  const before = result.current.patients.find(p => p.idNumber === alpha.idNumber).history.find(h => h.id === "checkpoint-visit");
  await act(async () => {
    expect(await result.current.handleSaveTranscription(alpha.idNumber, "Stale synthetic visit", null, "checkpoint-visit", true)).toBe(false);
    expect(await result.current.handleSaveTranscription(alpha.idNumber, "Original synthetic visit", null, "checkpoint-visit", true)).toBe(true);
  });
  expect(result.current.patients.find(p => p.idNumber === alpha.idNumber).history.filter(h => h.id === "checkpoint-visit")).toEqual([before]);
});
