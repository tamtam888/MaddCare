// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { LanguageProvider } from "../i18n/LanguageContext.js";
import CarePlanProgress from "./CarePlanProgress.jsx";
afterEach(() => { cleanup(); localStorage.clear(); });
for (const [lang, labels] of [
  ["en", { heading: "Recorded goal tracking", saved: "Saved plans (1)", changed: "In progress → Achieved", missing: "Unspecified" }],
  ["he", { heading: "מעקב יעדים מתועדים", saved: "תוכניות שמורות (1)", changed: "בתהליך → הושג", missing: "לא צוין" }],
]) {
  it("renders documented statuses and the explicitly saved comparison (" + lang + ")", () => {
    localStorage.setItem("mc_ui_lang", lang);
    const draft = { id: "a", goals: [{ id: "g", title: "Synthetic goal", status: "Achieved" }, { id: "legacy", title: "Legacy fixture" }] };
    const saved = [{ id: "a", title: "Synthetic saved plan", date: "2026-12-01T12:00:00Z", draft: { goals: [{ id: "g", status: "In progress" }] } }];
    render(<LanguageProvider><CarePlanProgress draft={draft} savedPlans={saved} /></LanguageProvider>);
    expect(screen.getByRole("region", { name: labels.heading })).toBeTruthy();
    expect(screen.getByText(labels.changed)).toBeTruthy();
    expect(screen.getByText(labels.missing)).toBeTruthy();
    fireEvent.click(screen.getByText(labels.saved));
    expect(screen.getByText("Synthetic saved plan")).toBeTruthy();
    expect(JSON.stringify(draft)).toContain("Achieved");
  });
}
