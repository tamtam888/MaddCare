// @vitest-environment jsdom
import { useState } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { LanguageProvider } from "../i18n/LanguageContext.js";
import CarePlanExercises from "./CarePlanExercises.jsx";

afterEach(() => { cleanup(); localStorage.clear(); vi.restoreAllMocks(); });
const fixture = [
  { id: "ex-a", name: "Synthetic exercise", frequency: "3x/week", sets: 2, durationMin: 2.5, startDate: "2026-12-01T12:00:00.000Z", instructions: "Fixture" },
  { name: "Legacy A" }, { name: "Legacy B" },
  { id: "dup", name: "Duplicate A" }, { id: "dup", name: "Duplicate B" },
];
function Harness() {
  const [exercises, setExercises] = useState(fixture);
  return <><CarePlanExercises value={exercises} onChange={setExercises} />
    <output data-testid="stored">{JSON.stringify(exercises)}</output>
    <button onClick={() => setExercises(current => current.map(e => e.id === "ex-a" ? { ...e, instructions: "Concurrent fixture update" } : e))}>Update fixture</button></>;
}
const stored = () => JSON.parse(screen.getByTestId("stored").textContent);
for (const [lang, labels] of [
  ["en", { edit: "Edit", remove: "Delete", name: "Name", sets: "Sets", save: "Save changes", invalid: "Enter non-negative numeric values.", changed: "The exercise changed while editing.", duration: "Duration: 2.5 min", start: "Start date", end: "End date", dateError: "End date cannot precede start date." }],
  ["he", { edit: "ערוך", remove: "מחק", name: "שם", sets: "סטים", save: "שמור שינויים", invalid: "יש להזין ערכים מספריים שאינם שליליים.", changed: "התרגיל השתנה בזמן העריכה.", duration: "משך: 2.5 דקות", start: "תאריך התחלה", end: "תאריך סיום", dateError: "תאריך הסיום אינו יכול להיות לפני תאריך ההתחלה." }],
]) {
  function setup() {
    localStorage.setItem("mc_ui_lang", lang);
    render(<LanguageProvider><Harness /></LanguageProvider>);
    return screen.getByText("Synthetic exercise").closest(".careplan-exercise-item");
  }
  it("preserves clinical values and rejects silently lost invalid numbers or reversed dates (" + lang + ")", () => {
    const row = setup();
    expect(within(row).getByText(labels.duration)).toBeTruthy();
    fireEvent.click(within(row).getByRole("button", { name: labels.edit }));
    const dialog = within(screen.getByRole("dialog"));
    const sets = dialog.getByRole("textbox", { name: labels.sets });
    const save = dialog.getByRole("button", { name: labels.save });
    fireEvent.change(sets, { target: { value: "invalid" } });
    fireEvent.click(save);
    expect(dialog.getByRole("alert").textContent).toBe(labels.invalid);
    expect(stored()).toEqual(fixture);
    fireEvent.change(sets, { target: { value: "2" } });
    fireEvent.change(dialog.getByLabelText(labels.end), { target: { value: "2026-11-30" } });
    fireEvent.click(save);
    expect(dialog.getByRole("alert").textContent).toBe(labels.dateError);
    fireEvent.change(dialog.getByLabelText(labels.end), { target: { value: "" } });
    fireEvent.change(dialog.getByRole("textbox", { name: new RegExp(labels.name) }), { target: { value: "Synthetic revised" } });
    fireEvent.click(save);
    expect(stored()[0]).toEqual({ ...fixture[0], name: "Synthetic revised" });
  });
  it("does not overwrite a concurrently changed exercise (" + lang + ")", () => {
    const row = setup();
    fireEvent.click(within(row).getByRole("button", { name: labels.edit }));
    const dialog = within(screen.getByRole("dialog"));
    fireEvent.change(dialog.getByRole("textbox", { name: new RegExp(labels.name) }), { target: { value: "Unsaved fixture edit" } });
    fireEvent.click(screen.getByRole("button", { name: "Update fixture" }));
    fireEvent.click(dialog.getByRole("button", { name: labels.save }));
    expect(dialog.getByRole("alert").textContent).toContain(labels.changed);
    expect(stored()[0]).toEqual({ ...fixture[0], instructions: "Concurrent fixture update" });
  });
  it("requires confirmation and protects ambiguous identities (" + lang + ")", () => {
    const row = setup();
    for (const title of ["Legacy A", "Legacy B", "Duplicate A", "Duplicate B"]) {
      const legacy = within(screen.getByText(title).closest(".careplan-exercise-item"));
      expect(legacy.getByRole("button", { name: labels.edit }).disabled).toBe(true);
      expect(legacy.getByRole("button", { name: labels.remove }).disabled).toBe(true);
    }
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    const remove = within(row).getByRole("button", { name: labels.remove });
    fireEvent.click(remove);
    expect(stored()).toEqual(fixture);
    fireEvent.click(remove);
    expect(confirm.mock.calls[0][0]).toContain("Synthetic exercise");
    expect(stored()).toEqual(fixture.slice(1));
  });
}
