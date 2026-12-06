// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import PatientBackupPanel from "./PatientBackupPanel";
vi.mock("../i18n/LanguageContext", () => ({ useLanguage: () => ({ lang: "en" }) }));
vi.mock("../utils/encryptedPatientBackup.js", () => ({
  encryptPatientBackup: vi.fn(),
  decryptPatientBackup: vi.fn(async () => ({ current: { patients: [] } })),
  downloadEncryptedPatientBackup: vi.fn(),
}));
afterEach(() => { cleanup(); vi.restoreAllMocks(); });
it("retains the committed recovery confirmation across prop updates", async () => {
  vi.spyOn(window, "confirm").mockReturnValue(true);
  const restore = vi.fn(async () => ({ added: 1, skipped: 2 }));
  const { rerender } = render(<PatientBackupPanel restoreDailyBackup={restore} status="ready" />);
  fireEvent.change(screen.getByLabelText("Backup passphrase (at least 16 characters)"), { target: { value: "synthetic-passphrase" } });
  const file = new File(["{}"], "synthetic.json", { type: "application/json" });
  Object.defineProperty(file, "text", { value: async () => "{}" });
  fireEvent.change(screen.getByLabelText("Select archive to verify recovery"), { target: { files: [file] } });
  fireEvent.click(screen.getByRole("button", { name: "Recover missing records only" }));
  const message = "Local recovery complete: 1 added, 2 unchanged. No data sent to the cloud.";
  expect(await screen.findByText(message)).toBeTruthy();
  expect(restore).toHaveBeenCalledTimes(2);
  rerender(<PatientBackupPanel restoreDailyBackup={restore} status="ready" />);
  expect(screen.getByText(message)).toBeTruthy();
});