// Local printable HTML only: clinical values are inserted as text, never markup.
const PRINT_CSS = `
@page { size: A4; margin: 15mm; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: #fff; color: #182230; }
body { font-family: Arial, "Noto Sans Hebrew", "DejaVu Sans", sans-serif; font-size: 11pt; line-height: 1.55; }
main { max-width: 180mm; margin: auto; }
h1 { font-size: 21pt; line-height: 1.25; margin: 0 0 3mm; }
h2 { font-size: 13pt; margin: 6mm 0 2mm; border-bottom: 1px solid #cbd5e1; padding-bottom: 1.5mm; break-after: avoid; }
p { margin: 0 0 2mm; white-space: pre-wrap; overflow-wrap: anywhere; text-align: start; unicode-bidi: plaintext; orphans: 2; widows: 2; }
.report-date { font-size: 9pt; color: #475467; }
@media screen { main { padding: 15mm; } }
`;

export function populatePrintableReport(doc, { lang, date, header, metrics = [], report }) {
  const he = lang === "he";
  const labels = he
    ? { title: "דוח טיפול", date: "תאריך הפקה", patient: "פרטי מטופל", metrics: "מדדים", report: "דוח קליני" }
    : { title: "Treatment report", date: "Generated", patient: "Patient details", metrics: "Metrics", report: "Clinical report" };
  doc.documentElement.lang = he ? "he" : "en";
  doc.documentElement.dir = he ? "rtl" : "ltr";
  const title = doc.createElement("title");
  title.textContent = labels.title;
  const charset = doc.createElement("meta");
  charset.setAttribute("charset", "utf-8");
  const policy = doc.createElement("meta");
  policy.httpEquiv = "Content-Security-Policy";
  policy.content = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";
  const style = doc.createElement("style");
  style.textContent = PRINT_CSS;
  doc.head.replaceChildren(charset, policy, title, style);
  doc.body.replaceChildren();
  const main = doc.createElement("main");
  doc.body.append(main);
  const add = (parent, tag, text, className) => {
    const element = doc.createElement(tag);
    if (className) element.className = className;
    if (tag === "p") element.dir = "auto";
    element.textContent = String(text ?? "");
    parent.append(element);
    return element;
  };
  const section = (label, text) => {
    const block = doc.createElement("section");
    add(block, "h2", label);
    // Preserve mixed-language direction on each paragraph and line breaks.
    for (const line of String(text ?? "").split(/\r?\n/)) {
      const paragraph = add(block, "p", line || "\u00a0");
      if (!line) paragraph.setAttribute("aria-hidden", "true");
    }
    main.append(block);
  };
  add(main, "h1", labels.title);
  add(main, "p", labels.date + ": " + String(date ?? ""), "report-date");
  if (String(header ?? "").trim()) section(labels.patient, header);
  if (metrics.length) section(labels.metrics, metrics.join("\n"));
  section(labels.report, report);
  return main;
}

export function createLocalReportPrintFrame(ownerDocument, data) {
  const frame = ownerDocument.createElement("iframe");
  frame.title = data.lang === "he" ? "הדפסת דוח טיפול" : "Print treatment report";
  frame.setAttribute("sandbox", "allow-same-origin allow-modals");
  frame.setAttribute("aria-hidden", "true");
  frame.tabIndex = -1;
  // Do not hide with display:none, which can prevent the print layout.
  Object.assign(frame.style, { position: "fixed", top: "0", left: "-10000px", width: "794px", height: "1123px", border: "0", pointerEvents: "none" });
  ownerDocument.body.append(frame);
  const dispose = () => frame.remove();
  try {
    if (!frame.contentDocument || !frame.contentWindow || typeof frame.contentWindow.print !== "function") {
      throw new Error("Print unavailable");
    }
    populatePrintableReport(frame.contentDocument, data);
    frame.contentWindow.addEventListener("afterprint", dispose, { once: true });
    return {
      dispose,
      print() {
        if (!frame.isConnected) throw new Error("Print frame no longer active");
        frame.contentWindow.focus();
        frame.contentWindow.print();
      },
    };
  } catch (error) {
    dispose();
    throw error;
  }
}
