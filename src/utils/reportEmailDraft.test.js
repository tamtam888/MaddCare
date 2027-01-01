import { expect, it, vi } from "vitest";
import { openReportEmailDraft } from "./reportEmailDraft.js";

it("opens a constant generic subject without recipient, report body, or patient identifiers", () => {
  const navigate = vi.fn();
  openReportEmailDraft(navigate, { patientId: "SYNTHETIC_PRIVATE_ID", reportText: "SYNTHETIC_PRIVATE_REPORT" });
  expect(navigate).toHaveBeenCalledExactlyOnceWith("mailto:?subject=Document");
});
