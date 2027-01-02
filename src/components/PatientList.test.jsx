// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { LanguageProvider } from "../i18n/LanguageContext.js";
import PatientList from "./PatientList.jsx";

afterEach(() => { cleanup(); localStorage.clear(); vi.restoreAllMocks(); });
const patient = { idNumber: "synthetic-list", firstName: "Synthetic", lastName: "Patient", status: "Active" };
for (const [lang, labels] of [
  ["en", { edit: "Edit", remove: "Delete", history: "View History", active: "Active" }],
  ["he", { edit: "ערוך", remove: "מחק", history: "צפה בהיסטוריה", active: "פעיל" }],
]) {
  it("uses independent native and localized actions in " + lang, () => {
    localStorage.setItem("mc_ui_lang", lang);
    const view = vi.fn(), edit = vi.fn(), remove = vi.fn();
    const { container } = render(<LanguageProvider><PatientList patients={[patient]}
      onViewPatient={view} onEditPatient={edit} onDeletePatient={remove} /></LanguageProvider>);
    const row = container.querySelector(".patient-row");
    expect(row.getAttribute("role")).toBeNull();
    const primary = within(row).getByRole("button", { name: /Synthetic Patient/ });
    expect(primary.tagName).toBe("BUTTON");
    fireEvent.click(primary);
    fireEvent.click(screen.getByRole("button", { name: labels.history, exact: true }));
    fireEvent.click(screen.getByRole("button", { name: labels.edit, exact: true }));
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    const deleteButton = screen.getByRole("button", { name: labels.remove, exact: true });
    fireEvent.click(deleteButton);
    expect(remove).not.toHaveBeenCalled();
    fireEvent.click(deleteButton);
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(confirm.mock.calls[0][0]).toContain("synthetic-list");
    expect(view.mock.calls).toEqual([[patient], [patient]]);
    expect(edit.mock.calls).toEqual([[patient]]);
    expect(remove.mock.calls).toEqual([[patient]]);
    expect(screen.getByText(labels.active, { exact: true })).toBeTruthy();
  });
}
