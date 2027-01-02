// @vitest-environment jsdom
import { useState } from "react";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { LanguageProvider } from "../../i18n/LanguageContext.js";
import PatientSectionShortcuts from "./PatientSectionShortcuts";
import CollapsibleBlock from "./CollapsibleBlock";
afterEach(() => { cleanup(); localStorage.clear(); });

function Harness() {
  const [open, setOpen] = useState({});
  const change = (key, value) => setOpen(old => ({ ...old, [key]: value }));
  return <>
    <PatientSectionShortcuts onOpenSection={key => change(key, true)} />
    {["history", "carePlan", "reports"].map(key =>
      <CollapsibleBlock key={key} title={key} open={Boolean(open[key])}
        onOpenChange={value => change(key, value)}>
        <input aria-label={key + " draft"} defaultValue="" />
      </CollapsibleBlock>
    )}
    <CollapsibleBlock title="uncontrolled">other</CollapsibleBlock>
  </>;
}
for (const [lang, names] of [["en", ["History", "Care plan", "Reports"]], ["he", ["היסטוריה", "תוכנית טיפול", "דוחות"]]]) {
  it("opens independent sections without losing an existing draft (" + lang + ")", () => {
    localStorage.setItem("mc_ui_lang", lang);
    render(<LanguageProvider><Harness /></LanguageProvider>);
    const nav = within(screen.getByRole("navigation"));
    const header = key => screen.getByRole("button", { name: key, exact: true });
    fireEvent.click(nav.getByRole("button", { name: names[0], exact: true }));
    expect(header("history").getAttribute("aria-expanded")).toBe("true");
    const input = screen.getByRole("textbox", { name: "history draft" });
    fireEvent.change(input, { target: { value: "synthetic unsaved draft" } });
    fireEvent.click(nav.getByRole("button", { name: names[1], exact: true }));
    fireEvent.click(nav.getByRole("button", { name: names[2], exact: true }));
    for (const key of ["history", "carePlan", "reports"]) expect(header(key).getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(header("history"));
    expect(header("history").getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(nav.getByRole("button", { name: names[0], exact: true }));
    expect(screen.getByRole("textbox", { name: "history draft" }).value).toBe("synthetic unsaved draft");
    fireEvent.click(header("uncontrolled"));
    expect(header("uncontrolled").getAttribute("aria-expanded")).toBe("true");
  });
}
