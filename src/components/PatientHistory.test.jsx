// @vitest-environment jsdom
import { useState } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { LanguageProvider } from "../i18n/LanguageContext.js";
import PatientHistory from "./PatientHistory.jsx";
vi.mock("../utils/audioStorage", () => ({ loadAudioBlob: vi.fn() }));
vi.mock("../utils/sharedPatientMediaAccess", () => ({ requirePatientMediaAccess: vi.fn() }));
vi.mock("../utils/localMediaScope", () => ({ captureLocalMediaScope: vi.fn() }));
afterEach(() => { cleanup(); localStorage.clear(); vi.restoreAllMocks(); });
const records = [
  { id: "legacy-plan", title: "Synthetic plan", type: "care plan", date: "2026-12-02" },
  { id: "note", title: "Synthetic note", type: "note", date: "2026-12-01" },
  { title: "Legacy without ID A", type: "note", date: "2026-12-03" },
  { title: "Legacy without ID B", type: "note", date: "2026-12-04" },
];
function Harness() {
  const [entries, setEntries] = useState(records);
  return <PatientHistory patient={{ idNumber: "synthetic-record" }} history={entries}
    onMutateHistory={mutate => setEntries(mutate)} />;
}
for (const [lang, labels] of [
  ["en", { search:"Search in history", clear:"Clear filters", filter:"Type", add:"Add entry", title:"Title", edit:"Edit entry", remove:"Delete entry", save:"Save" }],
  ["he", { search:"חפש בהיסטוריה", clear:"נקה סינון", filter:"סוג", add:"הוסף רשומה", title:"כותרת", edit:"ערוך רשומה", remove:"מחק רשומה", save:"שמור" }],
]) {
  it("filters legacy plans, clears misses and opens add editor from a filtered result (" + lang + ")", () => {
    localStorage.setItem("mc_ui_lang", lang);
    render(<LanguageProvider><Harness /></LanguageProvider>);
    fireEvent.change(screen.getByRole("combobox", { name: labels.filter }), { target: { value: "careplan" } });
    expect(screen.getByText("Synthetic plan")).toBeTruthy();
    expect(screen.queryByText("Synthetic note")).toBeNull();
    fireEvent.change(screen.getByRole("textbox", { name: labels.search }), { target: { value: "missing" } });
    expect(screen.getByRole("status")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: labels.clear }));
    expect(screen.getByText("Synthetic note")).toBeTruthy();
    fireEvent.change(screen.getByRole("textbox", { name: labels.search }), { target: { value: "missing" } });
    fireEvent.click(screen.getByRole("button", { name: labels.add }));
    expect(screen.getByRole("textbox", { name: labels.title }).value).toBe("");
    expect(screen.getByRole("textbox", { name: labels.search }).disabled).toBe(true);
    fireEvent.change(screen.getByRole("textbox", { name: labels.title }), { target: { value: "Synthetic added" } });
    fireEvent.click(screen.getByRole("button", { name: labels.save }));
    expect(screen.getByText("Synthetic added")).toBeTruthy();
  });
  it("requires confirmation and never mutates unidentified rows (" + lang + ")", () => {
    localStorage.setItem("mc_ui_lang", lang);
    render(<LanguageProvider><Harness /></LanguageProvider>);
    const legacy = screen.getByText("Legacy without ID A").closest("li");
    expect(within(legacy).getByRole("checkbox").disabled).toBe(true);
    expect(within(legacy).getByRole("button", { name: labels.remove }).disabled).toBe(true);
    const note = screen.getByText("Synthetic note").closest("li");
    const remove = within(note).getByRole("button", { name: labels.remove });
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    fireEvent.click(remove);
    expect(screen.getByText("Synthetic note")).toBeTruthy();
    fireEvent.click(remove);
    expect(confirm.mock.calls[0][0]).toContain("Synthetic note");
    expect(screen.queryByText("Synthetic note")).toBeNull();
    expect(screen.getByText("Legacy without ID A")).toBeTruthy();
    expect(screen.getByText("Legacy without ID B")).toBeTruthy();
  });
}
