// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import AppointmentDrawer from "./AppointmentDrawer";
import { LanguageProvider } from "../i18n/LanguageContext";
import { t } from "../i18n/translations";

const patient = { idNumber: "100000001", firstName: "Synthetic", lastName: "Patient" };
const initialValues = {
  id: "synthetic-appointment",
  patientId: patient.idNumber,
  therapistId: "100000002",
  start: "2026-12-30T10:00:00.000Z",
  end: "2026-12-30T11:00:00.000Z",
  status: "scheduled",
  notes: "",
};
const props = () => ({
  open: true, mode: "edit", initialValues, currentTherapistId: initialValues.therapistId,
  onClose: vi.fn(), onSave: vi.fn(), onDelete: vi.fn(),
  onOpenPatient: vi.fn(), onStartTreatment: vi.fn(),
});
const drawer = (p, patients) => <LanguageProvider><AppointmentDrawer {...p} patients={patients} /></LanguageProvider>;
const videoButtons = lang => [
  screen.getByRole("button", { name: t(lang, "intakeVideo") }),
  screen.getByRole("button", { name: new RegExp(t(lang, "progress")) }),
];

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("calendar video consent", () => {
  it.each([false, undefined, null, "true", "false"])("blocks both video actions without explicit consent (%s)", consent => {
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    render(drawer(props(), [{ ...patient, videoConsentGiven: consent }]));
    for (const button of videoButtons("en")) {
      expect(button.disabled).toBe(true);
      fireEvent.click(button);
    }
    expect(screen.getByRole("status").textContent).toBe(t("en", "videoConsentRequired"));
    expect(open).not.toHaveBeenCalled();
  });

  it.each(["en", "he"])("preserves both video workflows when consent is given (%s)", lang => {
    localStorage.setItem("mc_ui_lang", lang);
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    render(drawer(props(), [{ ...patient, videoConsentGiven: true }]));
    expect(screen.queryByRole("status")).toBeNull();
    expect(document.documentElement.dir).toBe(lang === "he" ? "rtl" : "ltr");
    for (const button of videoButtons(lang)) {
      expect(button.disabled).toBe(false);
      fireEvent.click(button);
    }
    const urls = open.mock.calls.map(([url]) => new URL(url));
    expect(urls.map(url => url.searchParams.get("mode"))).toEqual(["intake", "progress"]);
    expect(urls.every(url => url.searchParams.get("patientId") === patient.idNumber)).toBe(true);
    expect(urls.every(url => url.searchParams.get("lang") === lang)).toBe(true);
  });

  it("immediately disables video after consent is revoked and on switching patients", () => {
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    const p = props();
    const granted = { ...patient, videoConsentGiven: true };
    const other = { idNumber: "100000003", firstName: "Other", lastName: "Synthetic", videoConsentGiven: false };
    const { rerender } = render(drawer(p, [granted, other]));
    expect(videoButtons("en").every(button => !button.disabled)).toBe(true);
    rerender(drawer(p, [{ ...granted, videoConsentGiven: false }, other]));
    expect(videoButtons("en").every(button => button.disabled)).toBe(true);
    rerender(drawer(p, [granted, other]));
    fireEvent.change(screen.getByPlaceholderText(t("en", "typeNameOrId")), { target: { value: other.idNumber } });
    for (const button of videoButtons("en")) {
      expect(button.disabled).toBe(true);
      fireEvent.click(button);
    }
    expect(open).not.toHaveBeenCalled();
  });

  it("does not block editing or saving the appointment or starting treatment", async () => {
    const p = props();
    vi.spyOn(window, "confirm").mockReturnValue(true);
    render(drawer(p, [{ ...patient, videoConsentGiven: false }]));
    fireEvent.click(screen.getByRole("button", { name: t("en", "startSession") }));
    expect(p.onStartTreatment).toHaveBeenCalledWith(patient.idNumber);
    fireEvent.click(screen.getByRole("button", { name: t("en", "saveChanges") }));
    await waitFor(() => expect(p.onSave).toHaveBeenCalledWith(expect.objectContaining({
      patientId: patient.idNumber, therapistId: initialValues.therapistId,
    })));
  });

  it("shows the existing Hebrew consent explanation in RTL", () => {
    localStorage.setItem("mc_ui_lang", "he");
    render(drawer(props(), [{ ...patient, videoConsentGiven: false }]));
    expect(screen.getByRole("status").textContent).toBe(t("he", "videoConsentRequired"));
    expect(document.documentElement.dir).toBe("rtl");
  });
});
