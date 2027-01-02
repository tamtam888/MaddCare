import { describe, expect, it, vi } from "vitest";
vi.mock("./patientLocalStorage.js", () => ({ idbGet: vi.fn(), idbSet: vi.fn() }));
import { buildDailyCheckpoint, localBackupDay, saveDailyCheckpoint } from "./patientDailyBackup.js";
import { idbGet, idbSet } from "./patientLocalStorage.js";

const snapshot = phone => ({
  patients: [{ idNumber: "synthetic-001", phone }],
  pending: { version: 1, entries: [{ revision: "synthetic-revision", patient: { idNumber: "synthetic-001", phone } }] },
});
const day1 = new Date(2026, 11, 4, 18);
const day2 = new Date(2026, 11, 5, 9);

describe("daily patient checkpoints", () => {
  it("uses the local calendar date", () => {
    expect(localBackupDay(day1)).toBe("2026-12-04");
  });

  it("updates today's checkpoint while retaining the previous completed day", () => {
    const first = buildDailyCheckpoint(null, snapshot("old"), day1);
    const second = buildDailyCheckpoint(first, snapshot("new"), day2);
    const latest = buildDailyCheckpoint(second, snapshot("latest"), new Date(2026, 11, 5, 22));
    expect(latest.previous).toEqual(first.current);
    expect(latest.current.patients[0].phone).toBe("latest");
    expect(latest.current.pending.entries[0].patient.phone).toBe("latest");
    expect(first.current.patients[0].phone).toBe("old");
  });

  it("keeps intentional empty snapshots instead of restoring stale patients", () => {
    const first = buildDailyCheckpoint(null, snapshot("old"), day1);
    const empty = buildDailyCheckpoint(first, { patients: [], pending: { version: 1, entries: [] } }, day2);
    expect(empty.current.patients).toEqual([]);
    expect(empty.previous.patients).toHaveLength(1);
  });

  it("refuses to overwrite a corrupt checkpoint or a checkpoint from a later day", () => {
    expect(() => buildDailyCheckpoint({ version: 99 }, snapshot("test"), day1)).toThrow();
    const later = buildDailyCheckpoint(null, snapshot("new"), day2);
    expect(() => buildDailyCheckpoint(later, snapshot("old"), day1)).toThrow();
  });

  it("writes to a scoped recovery key and propagates storage errors", async () => {
    idbGet.mockResolvedValue(null);
    idbSet.mockResolvedValue(true);
    expect(await saveDailyCheckpoint("synthetic-scope", snapshot("test"), day1)).toBe("2026-12-04");
    expect(idbSet).toHaveBeenCalledWith("patients_daily_backup_v1:synthetic-scope", expect.objectContaining({ version: 1 }));
    idbSet.mockRejectedValueOnce(new Error("Synthetic quota error"));
    await expect(saveDailyCheckpoint("synthetic-scope", snapshot("test"), day1)).rejects.toThrow("Synthetic quota error");
  });
});
