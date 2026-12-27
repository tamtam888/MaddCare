// @vitest-environment jsdom
import { useState } from "react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { usePatientCloudSync } from "./usePatientCloudSync.js";
import { loadPatientsFromLocalStorage, safeWriteLocalBackup } from "../utils/patientLocalStorage.js";
import { supabase } from "../lib/supabase";
import { deletePatientFromSupabase, loadPatientsFromSupabase, upsertPatientBatch } from "../utils/patientCloudService.js";

vi.mock("../medplumClient", () => ({ medplum: {} }));
vi.mock("../lib/supabase", () => ({ supabase: { from: vi.fn() } }));

const syntheticPatient = {
  idNumber: "synthetic-001",
  firstName: "Synthetic",
  therapistId: "test-owner",
  allowedTherapists: ["test-shared"],
  history: [{ id: "test-history" }],
  reports: [{ id: "test-report" }],
  carePlans: [{ id: "test-plan" }],
};

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
});

describe("local patient storage regression", () => {
  it("returns an empty list when no saved data exists", () => {
    expect(loadPatientsFromLocalStorage()).toEqual([]);
  });

  it("loads the existing primary storage key without dropping clinical collections", () => {
    localStorage.setItem("patients", JSON.stringify([syntheticPatient]));
    expect(loadPatientsFromLocalStorage()[0]).toMatchObject(syntheticPatient);
  });

  it("prefers the last successful backup to the older legacy primary", () => {
    localStorage.setItem("patients", JSON.stringify([{ ...syntheticPatient, firstName: "Old" }]));
    safeWriteLocalBackup([{ ...syntheticPatient, firstName: "Latest" }]);
    expect(loadPatientsFromLocalStorage()[0].firstName).toBe("Latest");
  });

  it("respects an intentionally empty backup rather than reviving legacy records", () => {
    localStorage.setItem("patients", JSON.stringify([syntheticPatient]));
    safeWriteLocalBackup([]);
    expect(loadPatientsFromLocalStorage()).toEqual([]);
  });

  it("uses the original primary if the backup is malformed", () => {
    localStorage.setItem("patients", JSON.stringify([syntheticPatient]));
    localStorage.setItem("patients_backup", "{invalid json");
    expect(loadPatientsFromLocalStorage()[0]).toMatchObject(syntheticPatient);
  });

  it("restores a valid backup when primary JSON is malformed", () => {
    localStorage.setItem("patients", "{invalid json");
    safeWriteLocalBackup([syntheticPatient]);
    expect(loadPatientsFromLocalStorage()[0]).toMatchObject(syntheticPatient);
  });

  it("does not overwrite the legacy primary key when saving the backup", () => {
    const primary = JSON.stringify([{ idNumber: "existing-test" }]);
    localStorage.setItem("patients", primary);
    safeWriteLocalBackup([syntheticPatient]);
    expect(localStorage.getItem("patients")).toBe(primary);
    expect(JSON.parse(localStorage.getItem("patients_backup"))[0]).toMatchObject(syntheticPatient);
  });
});

function useSyncHarness() {
  const [status, setStatus] = useState({});
  const sync = usePatientCloudSync(setStatus);
  return { ...sync, status };
}

describe("cloud queue and service integration (mocked transport)", () => {
  let upsert;

  beforeEach(() => {
    vi.useFakeTimers();
    upsert = vi.fn().mockResolvedValue({ data: [{ id_number: syntheticPatient.idNumber }], error: null });
    supabase.from.mockReset().mockReturnValue({
      update: payload => ({ eq: () => ({ select: () => upsert(payload) }) }),
    });
  });

  async function flush() {
    await act(async () => { await vi.advanceTimersByTimeAsync(900); });
  }

  it("deduplicates queued changes and sends the latest complete record", async () => {
    const { result } = renderHook(useSyncHarness);
    act(() => {
      result.current.enqueueCloudUpsert(syntheticPatient);
      result.current.enqueueCloudUpsert({ ...syntheticPatient, firstName: "Edited" });
    });
    expect(result.current.status[syntheticPatient.idNumber]).toBe("pending");
    await flush();
    expect(supabase.from).toHaveBeenCalledWith("mc_patients");
    expect(upsert).toHaveBeenCalledTimes(1);
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        id_number: syntheticPatient.idNumber,
        therapist_id: "test-owner",
        allowed_therapists: ["test-shared"],
        data: expect.objectContaining({ ...syntheticPatient, firstName: "Edited" }),
        updated_at: expect.any(String),
      })
    );
    expect(result.current.status[syntheticPatient.idNumber]).toBe("ok");
    expect(result.current.cloudQueueRef.current.size).toBe(0);
  });

  it("retains unsent changes offline and flushes them after reconnection", async () => {
    const { result } = renderHook(useSyncHarness);
    act(() => {
      window.dispatchEvent(new Event("offline"));
      result.current.enqueueCloudUpsert(syntheticPatient);
    });
    await flush();
    expect(upsert).not.toHaveBeenCalled();
    expect(result.current.cloudQueueRef.current.size).toBe(1);
    act(() => { window.dispatchEvent(new Event("online")); });
    await flush();
    expect(upsert).toHaveBeenCalledTimes(1);
    expect(result.current.status[syntheticPatient.idNumber]).toBe("ok");
  });

  it("retains a failed batch and retries it on reconnection", async () => {
    const expectedError = new Error("Synthetic network failure");
    const errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
    upsert.mockResolvedValueOnce({ error: expectedError });
    const { result } = renderHook(useSyncHarness);
    act(() => { result.current.enqueueCloudUpsert(syntheticPatient); });
    await flush();
    expect(errorLog).toHaveBeenCalledWith("[patients] cloud sync failed", expectedError);
    expect(result.current.status[syntheticPatient.idNumber]).toBe("error");
    expect(result.current.cloudQueueRef.current.size).toBe(1);
    act(() => { window.dispatchEvent(new Event("online")); });
    await flush();
    expect(upsert).toHaveBeenCalledTimes(2);
    expect(result.current.status[syntheticPatient.idNumber]).toBe("ok");
    expect(result.current.cloudQueueRef.current.size).toBe(0);
  });

  it("does not send another batch while a previous request is in flight", async () => {
    let resolveFirst;
    upsert.mockImplementationOnce(() => new Promise(resolve => { resolveFirst = resolve; }));
    const { result } = renderHook(useSyncHarness);
    act(() => { result.current.enqueueCloudUpsert(syntheticPatient); });
    await flush();
    act(() => {
      result.current.enqueueCloudUpsert({ ...syntheticPatient, firstName: "Newer" });
    });
    await flush();
    expect(upsert).toHaveBeenCalledTimes(1);
    await act(async () => { resolveFirst({ data: [{ id_number: syntheticPatient.idNumber }], error: null }); });
    expect(result.current.status[syntheticPatient.idNumber]).toBe("pending");
    await flush();
    expect(upsert).toHaveBeenCalledTimes(2);
    expect(upsert.mock.calls[1][0].data.firstName).toBe("Newer");
    expect(result.current.status[syntheticPatient.idNumber]).toBe("ok");
  });
});

describe("confirmed patient deletion (mocked transport)", () => {
  it("requires a returned row for the exact requested ID", async () => {
    const select = vi.fn().mockResolvedValue({ data: [{ id_number: syntheticPatient.idNumber }], error: null });
    const ownerFilter = vi.fn().mockReturnValue({ select });
    const idFilter = vi.fn().mockReturnValue({ eq: ownerFilter });
    supabase.from.mockReset().mockReturnValue({ delete: vi.fn().mockReturnValue({ eq: idFilter }) });
    await deletePatientFromSupabase(syntheticPatient.idNumber, "test-owner", false);
    expect(idFilter).toHaveBeenCalledWith("id_number", syntheticPatient.idNumber);
    expect(ownerFilter).toHaveBeenCalledWith("therapist_id", "test-owner");
    expect(select).toHaveBeenCalledWith("id_number");
    select.mockResolvedValueOnce({ data: [], error: null });
    await expect(deletePatientFromSupabase(syntheticPatient.idNumber, "test-owner", false)).rejects.toThrow("not confirmed");
  });
});

describe("serialized patient deletion (mocked transport)", () => {
  let upsert;
  beforeEach(() => {
    vi.useFakeTimers();
    upsert = vi.fn().mockResolvedValue({ data: [{ id_number: syntheticPatient.idNumber }], error: null });
    supabase.from.mockReset().mockReturnValue({
      update: payload => ({ eq: () => ({ select: () => upsert(payload) }) }),
    });
  });

  it("waits for a running upsert and discards queued edits only after successful deletion", async () => {
    let resolveFirst;
    upsert.mockImplementationOnce(() => new Promise(resolve => { resolveFirst = resolve; }));
    const { result } = renderHook(useSyncHarness);
    act(() => result.current.enqueueCloudUpsert(syntheticPatient));
    await act(async () => { await vi.advanceTimersByTimeAsync(900); });
    act(() => result.current.enqueueCloudUpsert({ ...syntheticPatient, firstName: "Later" }));
    const deletion = vi.fn(async () => {});
    let operation;
    act(() => { operation = result.current.runPatientDeletion(syntheticPatient.idNumber, deletion); });
    await act(async () => { await vi.advanceTimersByTimeAsync(900); });
    expect(deletion).not.toHaveBeenCalled();
    await act(async () => { resolveFirst({ data: [{ id_number: syntheticPatient.idNumber }], error: null }); await operation; });
    expect(deletion).toHaveBeenCalledTimes(1);
    expect(result.current.cloudQueueRef.current.has(syntheticPatient.idNumber)).toBe(false);
    await act(async () => { await vi.advanceTimersByTimeAsync(900); });
    expect(upsert).toHaveBeenCalledTimes(1);
  });

  it("preserves queued edits when deletion fails", async () => {
    const { result } = renderHook(useSyncHarness);
    act(() => result.current.enqueueCloudUpsert(syntheticPatient));
    await act(async () => {
      await expect(result.current.runPatientDeletion(syntheticPatient.idNumber, async () => {
        throw new Error("Synthetic deletion failure");
      })).rejects.toThrow("Synthetic deletion failure");
    });
    expect(result.current.cloudQueueRef.current.has(syntheticPatient.idNumber)).toBe(true);
    await act(async () => { await vi.advanceTimersByTimeAsync(900); });
    expect(upsert).toHaveBeenCalledTimes(1);
    expect(result.current.status[syntheticPatient.idNumber]).toBe("ok");
  });

  it("prevents duplicate delete requests for the same patient", async () => {
    const { result } = renderHook(useSyncHarness);
    let finish;
    const deletion = vi.fn(() => new Promise(resolve => { finish = resolve; }));
    let first;
    act(() => { first = result.current.runPatientDeletion(syntheticPatient.idNumber, deletion); });
    await act(async () => {
      expect(await result.current.runPatientDeletion(syntheticPatient.idNumber, deletion)).toBe(false);
    });
    expect(deletion).toHaveBeenCalledTimes(1);
    await act(async () => { finish(); await first; });
  });
});

describe("complete cloud snapshot and non-recreating writes", () => {
  it("reads every page even if the server limits page size and uses stable ordering", async () => {
    const second = { ...syntheticPatient, idNumber: "synthetic-002" };
    const range = vi.fn()
      .mockResolvedValueOnce({ count: 2, data: [{ id_number: syntheticPatient.idNumber, data: syntheticPatient }] })
      .mockResolvedValueOnce({ count: 2, data: [{ id_number: second.idNumber, data: second }] });
    const or = vi.fn().mockReturnValue({ range });
    const order = vi.fn().mockReturnValue({ or });
    const select = vi.fn().mockReturnValue({ order });
    supabase.from.mockReset().mockReturnValue({ select });
    expect((await loadPatientsFromSupabase("test-owner", false)).map(p => p.idNumber))
      .toEqual([syntheticPatient.idNumber, second.idNumber]);
    expect(select).toHaveBeenCalledWith("id_number,data,updated_at", { count: "exact" });
    expect(order).toHaveBeenCalledWith("id_number", { ascending: true });
    expect(range.mock.calls).toEqual([[0, 499], [1, 500]]);
  });

  it("rejects an incomplete or inconsistent cloud response", async () => {
    const range = vi.fn()
      .mockResolvedValueOnce({ count: 2, data: [{ id_number: syntheticPatient.idNumber, data: syntheticPatient }] })
      .mockResolvedValueOnce({ count: 2, data: [] });
    supabase.from.mockReset().mockReturnValue({ select: () => ({ order: () => ({ range }) }) });
    await expect(loadPatientsFromSupabase("test-owner", true)).rejects.toThrow("Incomplete");
    range.mockReset().mockResolvedValueOnce({ count: 1, data: [{ id_number: "different-id", data: syntheticPatient }] });
    await expect(loadPatientsFromSupabase("test-owner", true)).rejects.toThrow("Invalid");
  });

  it("updates an existing patient and refuses to recreate a row removed during sync", async () => {
    const select = vi.fn().mockResolvedValue({ data: [], error: null });
    const eq = vi.fn().mockReturnValue({ select });
    const update = vi.fn().mockReturnValue({ eq });
    const insert = vi.fn();
    const upsert = vi.fn();
    supabase.from.mockReset().mockReturnValue({ update, insert, upsert });
    await expect(upsertPatientBatch([syntheticPatient], new Map([[syntheticPatient.idNumber, syntheticPatient]])))
      .rejects.toThrow("not confirmed");
    expect(eq).toHaveBeenCalledWith("id_number", syntheticPatient.idNumber);
    expect(insert).not.toHaveBeenCalled();
    expect(upsert).not.toHaveBeenCalled();
  });

  it("inserts only an explicitly new record and never overwrites an existing ID", async () => {
    const select = vi.fn().mockResolvedValue({ data: [{ id_number: syntheticPatient.idNumber }], error: null });
    const insert = vi.fn().mockReturnValue({ select });
    const update = vi.fn();
    supabase.from.mockReset().mockReturnValue({ insert, update });
    await upsertPatientBatch([syntheticPatient], new Map([[syntheticPatient.idNumber, null]]));
    expect(insert).toHaveBeenCalledWith(expect.objectContaining({ id_number: syntheticPatient.idNumber }));
    expect(update).not.toHaveBeenCalled();
    select.mockResolvedValueOnce({ error: new Error("Duplicate synthetic ID") });
    await expect(upsertPatientBatch([syntheticPatient], new Map([[syntheticPatient.idNumber, null]]))).rejects.toThrow("Duplicate");
    expect(update).not.toHaveBeenCalled();
  });
});
