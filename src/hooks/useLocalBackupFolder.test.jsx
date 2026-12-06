// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useLocalBackupFolder } from "./useLocalBackupFolder.js";
import { encryptPatientBackup } from "../utils/encryptedPatientBackup.js";

vi.mock("../utils/encryptedPatientBackup.js", () => ({
  encryptPatientBackup: vi.fn(async backup => ({
    format: "maddcare-encrypted-backup", ciphertext: "synthetic-" + backup.current.savedAt,
  })),
  decryptPatientBackup: vi.fn(async () => ({})),
}));

const scope = "patients_pending_v1:test-owner:therapist";
const snapshot = (day, savedAt = day + "T10:00:00Z") => ({
  scope, version: 1,
  current: { day, savedAt, patients: [], pending: { version: 1, entries: [] } },
  previous: null,
});
function directoryFixture() {
  const files = new Map();
  const write = vi.fn();
  const queryPermission = vi.fn(async () => "granted");
  const getFileHandle = vi.fn(async (name, options) => {
    if (!files.has(name) && !options?.create) {
      throw new DOMException("Synthetic missing file", "NotFoundError");
    }
    return {
      createWritable: async () => {
        let staged;
        return {
          write: async value => { write(value); staged = value; },
          close: async () => { files.set(name, staged); },
          abort: async () => {},
        };
      },
      getFile: async () => ({ text: async () => files.get(name) }),
    };
  });
  return { files, write, directory: { queryPermission, getFileHandle } };
}

describe("automatic folder backup session", () => {
  let fixture;
  let readDailyBackup;
  let originalPicker;

  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    localStorage.setItem("mc_logged_in", "1");
    localStorage.setItem("mc_therapistId", "test-owner");
    localStorage.setItem("mc_role", "therapist");
    fixture = directoryFixture();
    readDailyBackup = vi.fn(async () => snapshot("2026-12-05"));
    originalPicker = Object.getOwnPropertyDescriptor(window, "showDirectoryPicker");
    Object.defineProperty(window, "showDirectoryPicker", {
      configurable: true, value: vi.fn(async () => fixture.directory),
    });
  });
  afterEach(() => {
    cleanup();
    if (originalPicker) Object.defineProperty(window, "showDirectoryPicker", originalPicker);
    else delete window.showDirectoryPicker;
    localStorage.clear();
    vi.useRealTimers();
  });

  async function start() {
    const hook = renderHook(() => useLocalBackupFolder({ enabled: true, readDailyBackup }));
    await act(async () => { await hook.result.current.configure("synthetic-passphrase"); });
    expect(hook.result.current.status).toBe("ready");
    return hook;
  }

  it("writes the first file, verifies unchanged files and repairs missing or damaged files", async () => {
    const { result } = await start();
    const name = [...fixture.files.keys()][0];
    expect(fixture.write).toHaveBeenCalledTimes(1);
    await act(async () => { await result.current.refresh(); });
    expect(fixture.write).toHaveBeenCalledTimes(1);
    expect(fixture.directory.getFileHandle).toHaveBeenCalledWith(name, { create: false });
    fixture.files.delete(name);
    await act(async () => { await result.current.refresh(); });
    expect(fixture.write).toHaveBeenCalledTimes(2);
    expect(fixture.files.has(name)).toBe(true);
    fixture.files.set(name, "damaged");
    await act(async () => { await result.current.refresh(); });
    expect(fixture.write).toHaveBeenCalledTimes(3);
    expect(result.current.status).toBe("ready");
    expect(JSON.parse(fixture.files.get(name))).toMatchObject({ format: "maddcare-encrypted-backup" });
  });

  it("updates the same day's file and retains the previous day after midnight", async () => {
    const { result } = await start();
    const firstName = [...fixture.files.keys()][0];
    readDailyBackup.mockResolvedValue(snapshot("2026-12-05", "2026-12-05T22:00:00Z"));
    await act(async () => { await result.current.refresh(); });
    expect(fixture.files.size).toBe(1);
    const completedDay = fixture.files.get(firstName);
    readDailyBackup.mockResolvedValue(snapshot("2026-12-06"));
    await act(async () => { await result.current.refresh(); });
    expect(fixture.files.size).toBe(2);
    expect(fixture.files.get(firstName)).toBe(completedDay);
    expect([...fixture.files.keys()].some(name => name.startsWith("MaddCare-backup-2026-12-06-"))).toBe(true);
  });

  it("reports lost permission and retries successfully without falsely claiming a new backup", async () => {
    const { result } = await start();
    const lastSavedAt = result.current.lastSavedAt;
    fixture.directory.queryPermission.mockResolvedValue("denied");
    await act(async () => { await result.current.refresh(); });
    expect(result.current.status).toBe("error");
    expect(result.current.lastSavedAt).toBe(lastSavedAt);
    expect(fixture.write).toHaveBeenCalledTimes(1);
    fixture.directory.queryPermission.mockResolvedValue("granted");
    await act(async () => { await result.current.refresh(); });
    expect(result.current.status).toBe("ready");
    expect(fixture.write).toHaveBeenCalledTimes(2);
  });

  it("updates on the timer while open, then stops writing when the session changes", async () => {
    vi.useFakeTimers();
    const { result } = await start();
    readDailyBackup.mockResolvedValue(snapshot("2026-12-05", "2026-12-05T22:00:00Z"));
    await act(async () => { await vi.advanceTimersByTimeAsync(15000); });
    expect(fixture.write).toHaveBeenCalledTimes(2);
    localStorage.setItem("mc_therapistId", "another-owner");
    await act(async () => { await vi.advanceTimersByTimeAsync(15000); });
    expect(result.current.active).toBe(false);
    expect(fixture.write).toHaveBeenCalledTimes(2);
    expect(encryptPatientBackup).toHaveBeenCalledTimes(2);
  });
});
