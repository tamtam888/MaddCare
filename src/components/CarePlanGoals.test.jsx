// @vitest-environment jsdom
import { useState } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { LanguageProvider } from "../i18n/LanguageContext.js";
import CarePlanGoals from "./CarePlanGoals.jsx";

afterEach(() => { cleanup(); localStorage.clear(); vi.restoreAllMocks(); });
const fixture = [
  { id: "goal-a", title: "Synthetic mobility", status: "In progress", notes: "Fixture note" },
  { title: "Legacy A", status: "Planned" },
  { title: "Legacy B", status: "Achieved" },
  { id: "duplicate", title: "Duplicate A" },
  { id: "duplicate", title: "Duplicate B" },
];
function Harness() {
  const [goals, setGoals] = useState(fixture);
  return <><CarePlanGoals value={goals} onChange={setGoals} /><output data-testid="stored">{JSON.stringify(goals)}</output></>;
}
for (const [lang, labels] of [
  ["en", { edit: "Edit", remove: "Delete", status: "In progress", title: "Title", save: "Save changes", error: "Goal title is required." }],
  ["he", { edit: "ערוך", remove: "מחק", status: "בתהליך", title: "כותרת", save: "שמור שינויים", error: "יש להזין כותרת ליעד." }],
]) {
  it("translates status without changing storage and preserves goal identity (" + lang + ")", () => {
    localStorage.setItem("mc_ui_lang", lang);
    render(<LanguageProvider><Harness /></LanguageProvider>);
    const row = screen.getByText("Synthetic mobility").closest(".careplan-goal-item");
    expect(within(row).getByText(labels.status)).toBeTruthy();
    fireEvent.click(within(row).getByRole("button", { name: labels.edit }));
    const dialog = screen.getByRole("dialog");
    const input = within(dialog).getByRole("textbox", { name: new RegExp(labels.title) });
    fireEvent.change(input, { target: { value: "" } });
    fireEvent.click(within(dialog).getByRole("button", { name: labels.save }));
    expect(within(dialog).getByRole("alert").textContent).toBe(labels.error);
    fireEvent.change(input, { target: { value: "Synthetic updated" } });
    fireEvent.click(within(dialog).getByRole("button", { name: labels.save }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(JSON.parse(screen.getByTestId("stored").textContent)[0]).toMatchObject({ id: "goal-a", title: "Synthetic updated", status: "In progress", notes: "Fixture note" });
  });
  it("requires confirmation and disables ambiguous goal mutations (" + lang + ")", () => {
    localStorage.setItem("mc_ui_lang", lang);
    render(<LanguageProvider><Harness /></LanguageProvider>);
    for (const title of ["Legacy A", "Legacy B", "Duplicate A", "Duplicate B"]) {
      const row = screen.getByText(title).closest(".careplan-goal-item");
      expect(within(row).getByRole("button", { name: labels.edit }).disabled).toBe(true);
      expect(within(row).getByRole("button", { name: labels.remove }).disabled).toBe(true);
    }
    const remove = within(screen.getByText("Synthetic mobility").closest(".careplan-goal-item")).getByRole("button", { name: labels.remove });
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    fireEvent.click(remove);
    expect(screen.getByText("Synthetic mobility")).toBeTruthy();
    fireEvent.click(remove);
    expect(confirm.mock.calls[0][0]).toContain("Synthetic mobility");
    expect(screen.queryByText("Synthetic mobility")).toBeNull();
    expect(JSON.parse(screen.getByTestId("stored").textContent)).toEqual(fixture.slice(1));
  });
}
