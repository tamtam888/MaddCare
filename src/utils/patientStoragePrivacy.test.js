// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { loadPatientsFromStorage, savePatientsToStorage } from "./patientStorage.js";
afterEach(() => { vi.restoreAllMocks(); window.localStorage.clear(); });

it("never logs malformed cache contents or raw write errors", () => {
  const marker = "SYNTHETIC_PRIVATE_STORAGE_MARKER";
  const spies = ["log", "warn", "error"].map(level => vi.spyOn(console, level).mockImplementation(() => {}));
  window.localStorage.setItem("patients", JSON.stringify({ clinicalData: marker }));
  expect(loadPatientsFromStorage()).toEqual([]);
  window.localStorage.setItem("patients", marker);
  expect(loadPatientsFromStorage()).toEqual([]);
  savePatientsToStorage({ clinicalData: marker });
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error(marker); });
  savePatientsToStorage([{ idNumber: "synthetic", clinicalData: marker }]);
  expect(spies[2]).toHaveBeenCalledWith("[patientStorage] Failed to save patients");
  expect(spies.flatMap(spy => spy.mock.calls.flat()).some(value => String(value).includes(marker) || String(JSON.stringify(value)).includes(marker))).toBe(false);
});
