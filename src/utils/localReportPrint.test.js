// @vitest-environment jsdom
import { afterEach, expect, it } from "vitest";
import { createLocalReportPrintFrame, populatePrintableReport } from "./localReportPrint.js";

afterEach(() => document.querySelectorAll("iframe").forEach(frame => frame.remove()));

for (const lang of ["he", "en"]) {
  it("preserves literal Unicode, direction and text without external resources (" + lang + ")", () => {
    const doc = document.implementation.createHTMLDocument();
    const report = "כאבי כתף שמאל 5/10\nEnglish fixture <img src='https://example.invalid/fixture'>\n\nהמשך בדמה";
    populatePrintableReport(doc, { lang, date: "01/12/2026", report, header: "Synthetic header", metrics: ["Selected records: 1 / 2"] });
    expect(doc.documentElement.dir).toBe(lang === "he" ? "rtl" : "ltr");
    const sections = doc.querySelectorAll("section");
    expect(sections).toHaveLength(3);
    const paragraphs = [...sections[2].querySelectorAll("p")];
    expect(paragraphs.map(p => p.textContent)).toEqual(report.split("\n").map(line => line || "\u00a0"));
    expect(paragraphs.every(p => p.dir === "auto")).toBe(true);
    expect(doc.querySelector("img, script, link")).toBeNull();
    expect(doc.querySelector("meta[http-equiv]").content).toContain("default-src 'none'");
  });
}
it("uses a sandboxed local frame and removes it when disposed", () => {
  const frame = createLocalReportPrintFrame(document, { lang: "he", report: "דוח דמה" });
  const element = document.querySelector("iframe");
  expect(element.getAttribute("sandbox")).toBe("allow-same-origin allow-modals");
  expect(element.contentDocument.body.textContent).toContain("דוח דמה");
  frame.dispose();
  expect(document.querySelector("iframe")).toBeNull();
});
