// @vitest-environment jsdom
import { render, screen, fireEvent, cleanup, waitFor, act } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import AttachReports from "./AttachReports";
import * as reportEmail from "../utils/reportEmailDraft.js";
vi.mock("../i18n/LanguageContext",()=>({useLanguage:()=>({t:key=>key,lang:"he"})}));
afterEach(()=>{cleanup();vi.unstubAllGlobals();vi.restoreAllMocks()});
it("previews redacted selected clinical content, preserves local header, and sends only after approval",async()=>{
  const fetchMock=vi.fn().mockResolvedValue({ok:true,json:async()=>({reportText:"Clinical report.",kpi:{}})});
  vi.stubGlobal("fetch",fetchMock);
  const patient={firstName:"דנה",lastName:"דוגמה",idNumber:"987654321",email:"fixture@example.invalid",carePlan:{goals:[{title:"דנה goal",notes:"fixture@example.invalid"}],exercises:[{name:"דוגמה exercise",instructions:"3 sets"}]}};
  render(<AttachReports patient={patient} patientId={patient.idNumber} selectedEntries={[{type:"visit",title:"דנה",date:"2026-12-01",summary:"דוגמה כאב 5/10. 987654321"}]} totalHistoryCount={1} />);
  fireEvent.click(screen.getByRole("button",{name:"reportFillPatientDetails"}));
  fireEvent.click(screen.getByRole("button",{name:"reportGenerateWithCount"}));
  const preview=screen.getByLabelText("aiOutgoingPreview");
  expect(preview.value).not.toMatch(/דנה|דוגמה|987654321|fixture@example.invalid|2026-12-01/);
  expect(preview.value).toContain("5/10");
  expect(fetchMock).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button",{name:"aiSendReviewed"}));
  await waitFor(()=>expect(fetchMock).toHaveBeenCalledTimes(1));
  const body=fetchMock.mock.calls[0][1].body;
  expect(body).not.toMatch(/דנה|דוגמה|987654321|fixture@example.invalid|2026-12-01/);
  expect(body).toContain("3 sets");
});

const syntheticPatient = { firstName: "Synthetic", lastName: "Test", idNumber: "900000001" };
const visit = (id, summary) => ({ id, type: "visit", summary });
const generate = () => fireEvent.click(screen.getByRole("button", { name: "reportGenerateWithCount" }));
const send = () => fireEvent.click(screen.getByRole("button", { name: "aiSendReviewed" }));

it("requires fresh approval if the selected visit or its content changes", async () => {
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ reportText: "Reviewed report" }) });
  vi.stubGlobal("fetch", fetchMock);
  const props = { patient: syntheticPatient, patientId: syntheticPatient.idNumber, totalHistoryCount: 2 };
  const { rerender } = render(<AttachReports {...props} selectedEntries={[visit("one", "First visit")]} />);
  generate();
  rerender(<AttachReports {...props} selectedEntries={[visit("two", "First visit")]} />);
  expect(screen.queryByRole("button", { name: "aiSendReviewed" })).toBeNull();
  expect(screen.getByRole("status").textContent).toBe("reportReviewChanged");
  generate();
  rerender(<AttachReports {...props} selectedEntries={[visit("two", "Updated visit")]} />);
  expect(screen.queryByLabelText("aiOutgoingPreview")).toBeNull();
  expect(fetchMock).not.toHaveBeenCalled();
  generate();
  expect(screen.getByLabelText("aiOutgoingPreview").value).toContain("Updated visit");
  send();
  await waitFor(() => expect(screen.getByPlaceholderText("reportPlaceholder").value).toBe("Reviewed report"));
  expect(fetchMock).toHaveBeenCalledTimes(1);
  expect(fetchMock.mock.calls[0][1].body).not.toContain("First visit");
});

it("clears prior patient draft and prevents a late AI response from appearing in another file", async () => {
  let resolveRequest;
  const fetchMock = vi.fn(() => new Promise(resolve => { resolveRequest = resolve; }));
  vi.stubGlobal("fetch", fetchMock);
  const save = vi.fn().mockResolvedValue(true);
  const props = { patient: syntheticPatient, patientId: syntheticPatient.idNumber, totalHistoryCount: 1, onSaveReportEntry: save };
  const { rerender } = render(<AttachReports {...props} selectedEntries={[visit("one", "First visit")]} />);
  fireEvent.click(screen.getByRole("button", { name: "reportFillPatientDetails" }));
  fireEvent.change(screen.getByPlaceholderText("reportPlaceholder"), { target: { value: "Old patient draft" } });
  vi.spyOn(window, "confirm").mockReturnValue(true);
  generate();
  send();
  const signal = fetchMock.mock.calls[0][1].signal;
  rerender(<AttachReports {...props} patient={{ idNumber: "900000002" }} patientId="900000002" selectedEntries={[visit("two", "Second visit")]} />);
  expect(signal.aborted).toBe(true);
  expect(screen.getByPlaceholderText("reportPlaceholder").value).toBe("");
  expect(screen.getAllByRole("textbox").map(el => el.value).join(" ")).not.toContain(syntheticPatient.idNumber);
  await act(async () => resolveRequest({ ok: true, json: async () => ({ reportText: "Late report for first patient" }) }));
  expect(screen.getByPlaceholderText("reportPlaceholder").value).toBe("");
  fireEvent.click(screen.getByRole("button", { name: "reportSaveToPatient" }));
  expect(save).not.toHaveBeenCalled();
});

it("discards an in-flight report when its visit selection changes", async () => {
  let resolveRequest;
  const fetchMock = vi.fn(() => new Promise(resolve => { resolveRequest = resolve; }));
  vi.stubGlobal("fetch", fetchMock);
  const props = { patient: syntheticPatient, patientId: syntheticPatient.idNumber, totalHistoryCount: 2 };
  const { rerender } = render(<AttachReports {...props} selectedEntries={[visit("one", "First visit")]} />);
  generate();
  send();
  rerender(<AttachReports {...props} selectedEntries={[visit("two", "Second visit")]} />);
  expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(true);
  await act(async () => resolveRequest({ ok: true, json: async () => ({ reportText: "Obsolete report" }) }));
  expect(screen.getByPlaceholderText("reportPlaceholder").value).toBe("");
  expect(screen.getByText("reportReviewChanged")).toBeTruthy();
  generate();
  expect(screen.getByLabelText("aiOutgoingPreview").value).toContain("Second visit");
});

it("saves source-derived counts, never unsupported KPI estimates returned by an older AI server", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
    ok: true, json: async () => ({
      reportText: "Documented complaint.",
      kpi: { sessionsSelected: 99, sessionsTotal: 100, functionalProgressScore: 8,
        overallTrend: "Improving", reportingPeriod: "Last year", goals: { achieved: 20 } },
    }),
  }));
  const save = vi.fn().mockResolvedValue(true);
  render(<AttachReports patient={{ ...syntheticPatient, carePlan: { goals: [{ title: "Fixture goal", status: "Planned" }] } }}
    patientId={syntheticPatient.idNumber} selectedEntries={[visit("one", "Documented pain")]}
    totalHistoryCount={2} onSaveReportEntry={save} />);
  generate();
  send();
  await waitFor(() => expect(screen.getByPlaceholderText("reportPlaceholder").value).toBe("Documented complaint."));
  fireEvent.click(screen.getByRole("checkbox", { name: "reportAiApprove" }));
  fireEvent.click(screen.getByRole("button", { name: "reportSaveToPatient" }));
  expect(save).toHaveBeenCalledWith(expect.objectContaining({
    kpi: {
      sessionsSelected: 1, sessionsTotal: 2, reportingPeriod: null, functionalProgressScore: null, overallTrend: null,
      goals: { total: 1, achieved: 0, inProgress: 0, notAchieved: 0, planned: 1, onHold: 0, unspecified: 0 },
    },
  }));
});

const finalActions = () => ["reportSaveToPatient", "reportDownloadPdf", "reportSendEmail"]
  .map(name => screen.getByRole("button", { name }));
const approve = () => fireEvent.click(screen.getByRole("checkbox", { name: "reportAiApprove" }));

it.each([
  { language: "English", source: "Patient reports left shoulder pain 5/10; denies numbness. Diagnosis uncertain.",
    wrong: "Right shoulder pain 8/10 with numbness. Confirmed diagnosis.",
    corrected: "Patient reports left shoulder pain 5/10; denies numbness. Diagnosis remains uncertain." },
  { language: "Hebrew", source: "המטופל מדווח על כאב בכתף שמאל 5/10, ללא נימול. האבחנה אינה ודאית.",
    wrong: "כאב בכתף ימין 8/10 עם נימול. אבחנה ודאית.",
    corrected: "דווח על כאב בכתף שמאל 5/10, ללא נימול. האבחנה אינה ודאית." },
])("requires therapist review of a synthetic $language draft before save or export", async ({ source, wrong, corrected }) => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ reportText: wrong }) }));
  const save = vi.fn().mockResolvedValue(true);
  render(<AttachReports patient={syntheticPatient} patientId={syntheticPatient.idNumber}
    selectedEntries={[visit("one", source)]} totalHistoryCount={1} onSaveReportEntry={save} />);
  generate();
  send();
  await waitFor(() => expect(screen.getByPlaceholderText("reportPlaceholder").value).toBe(wrong));
  expect(JSON.parse(screen.getByLabelText("reportAiSource").value).visits[0].summary).toBe(source);
  expect(finalActions().every(button => button.disabled)).toBe(true);
  fireEvent.click(finalActions()[0]);
  expect(save).not.toHaveBeenCalled();
  const draft = screen.getByLabelText("reportAiDraft");
  fireEvent.change(draft, { target: { value: corrected } });
  expect(finalActions().every(button => button.disabled)).toBe(true);
  approve();
  expect(finalActions().every(button => !button.disabled)).toBe(true);
  fireEvent.change(draft, { target: { value: corrected + " " } });
  expect(screen.getByRole("checkbox", { name: "reportAiApprove" }).checked).toBe(false);
  expect(finalActions().every(button => button.disabled)).toBe(true);
  approve();
  fireEvent.click(finalActions()[0]);
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ summary: corrected }));
});

it("invalidates a previously approved report when the selected source changes, even if it is restored", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ reportText: "Synthetic draft" }) }));
  const props = { patient: syntheticPatient, patientId: syntheticPatient.idNumber, totalHistoryCount: 2 };
  const original = [visit("one", "First visit")];
  const { rerender } = render(<AttachReports {...props} selectedEntries={original} />);
  generate();
  send();
  await waitFor(() => expect(screen.getByPlaceholderText("reportPlaceholder").value).toBe("Synthetic draft"));
  approve();
  expect(finalActions().every(button => !button.disabled)).toBe(true);
  rerender(<AttachReports {...props} selectedEntries={[visit("two", "Second visit")]} />);
  expect(screen.getByText("reportAiSourceStale")).toBeTruthy();
  expect(screen.getByRole("checkbox", { name: "reportAiApprove" }).disabled).toBe(true);
  expect(finalActions().every(button => button.disabled)).toBe(true);
  expect(screen.getByPlaceholderText("reportPlaceholder").value).toBe("Synthetic draft");
  rerender(<AttachReports {...props} selectedEntries={original} />);
  expect(screen.getByRole("checkbox", { name: "reportAiApprove" }).checked).toBe(false);
  expect(finalActions().every(button => button.disabled)).toBe(true);
  approve();
  expect(finalActions().every(button => !button.disabled)).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "reportFillPatientDetails" }));
  expect(finalActions().every(button => button.disabled)).toBe(true);
});

it("keeps the manual report workflow available without an AI approval gate", () => {
  const save = vi.fn().mockResolvedValue(true);
  render(<AttachReports patient={syntheticPatient} patientId={syntheticPatient.idNumber}
    selectedEntries={[]} totalHistoryCount={0} onSaveReportEntry={save} />);
  fireEvent.change(screen.getByPlaceholderText("reportPlaceholder"), { target: { value: "Manually documented synthetic report" } });
  expect(screen.queryByRole("checkbox", { name: "reportAiApprove" })).toBeNull();
  fireEvent.click(finalActions()[0]);
  expect(save).toHaveBeenCalledWith(expect.objectContaining({ summary: "Manually documented synthetic report" }));
});

it("retains an approved report after a failed local save and retries the same entry without duplicates", async () => {
  let finishFirst;
  const save = vi.fn().mockImplementationOnce(() => new Promise(resolve => { finishFirst = resolve; }))
    .mockResolvedValueOnce(true);
  const clear = vi.fn();
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ reportText: "Synthetic report" }) }));
  const props = { patient: syntheticPatient, patientId: syntheticPatient.idNumber,
    selectedEntries: [visit("one", "Synthetic visit")], totalHistoryCount: 1,
    onSaveReportEntry: save, onClearSelected: clear };
  const { rerender } = render(<AttachReports {...props} />);
  generate();
  send();
  await waitFor(() => expect(screen.getByPlaceholderText("reportPlaceholder").value).toBe("Synthetic report"));
  approve();
  fireEvent.click(screen.getByRole("button", { name: "reportSaveToPatient" }));
  expect(screen.getByRole("button", { name: "reportSaving" }).disabled).toBe(true);
  expect(screen.getByPlaceholderText("reportPlaceholder").value).toBe("Synthetic report");
  expect(clear).not.toHaveBeenCalled();
  // The patient history can include the optimistic report before storage succeeds.
  rerender(<AttachReports {...props} totalHistoryCount={2} />);
  await act(async () => finishFirst(false));
  expect(screen.getByText("reportSaveFailed")).toBeTruthy();
  expect(screen.getByPlaceholderText("reportPlaceholder").disabled).toBe(true);
  expect(screen.getByPlaceholderText("reportPlaceholder").value).toBe("Synthetic report");
  fireEvent.click(screen.getByRole("button", { name: "reportRetrySave" }));
  await screen.findByText("reportSavedLocally");
  expect(save).toHaveBeenCalledTimes(2);
  expect(save.mock.calls[1][0]).toEqual(save.mock.calls[0][0]);
  expect(clear).toHaveBeenCalledTimes(1);
  expect(screen.getByPlaceholderText("reportPlaceholder").value).toBe("");
});

it("does not clear a different selection when a pending report save completes", async () => {
  let finish;
  const save = vi.fn(() => new Promise(resolve => { finish = resolve; }));
  const clear = vi.fn();
  const props = { patient: syntheticPatient, patientId: syntheticPatient.idNumber,
    totalHistoryCount: 2, onSaveReportEntry: save, onClearSelected: clear };
  const { rerender } = render(<AttachReports {...props} selectedEntries={[visit("one", "First")]} />);
  fireEvent.change(screen.getByPlaceholderText("reportPlaceholder"), { target: { value: "Synthetic manual report" } });
  fireEvent.click(screen.getByRole("button", { name: "reportSaveToPatient" }));
  rerender(<AttachReports {...props} selectedEntries={[visit("two", "Second")]} />);
  await act(async () => finish(true));
  expect(clear).not.toHaveBeenCalled();
  expect(screen.getByText("reportSavedLocally")).toBeTruthy();
});

it("does not display identifying details or a misleading DOB until explicitly filled", () => {
  render(<AttachReports patient={syntheticPatient} patientId={syntheticPatient.idNumber} selectedEntries={[]} />);
  const header = screen.getByLabelText("reportInsertPatientDetails");
  expect(header.placeholder).not.toContain(syntheticPatient.idNumber);
  expect(header.placeholder).not.toContain("Synthetic Test");
  expect(header.value).toBe("");
  fireEvent.click(screen.getByRole("button", { name: "reportFillPatientDetails" }));
  expect(header.value).toContain(syntheticPatient.idNumber);
});

it("keeps a draft if clear, external email or AI replacement is canceled", () => {
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  const fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  render(<AttachReports patient={syntheticPatient} patientId={syntheticPatient.idNumber}
    selectedEntries={[visit("one", "Fixture visit")]} totalHistoryCount={1} />);
  const draft = screen.getByPlaceholderText("reportPlaceholder");
  fireEvent.change(draft, { target: { value: "Synthetic existing draft" } });
  fireEvent.click(screen.getByRole("button", { name: "clear" }));
  expect(draft.value).toBe("Synthetic existing draft");
  fireEvent.click(screen.getByRole("button", { name: "reportSendEmail" }));
  expect(confirm).toHaveBeenCalledTimes(2);
  generate();
  send();
  expect(confirm).toHaveBeenCalledTimes(3);
  expect(fetchMock).not.toHaveBeenCalled();
  expect(draft.value).toBe("Synthetic existing draft");
  expect(screen.getByLabelText("aiOutgoingPreview")).toBeTruthy();
  confirm.mockReturnValue(true);
  fireEvent.click(screen.getByRole("button", { name: "clear" }));
  expect(draft.value).toBe("");
});

it("reports a PDF font failure without losing draft or exposing raw errors", async () => {
  render(<AttachReports patient={syntheticPatient} patientId={syntheticPatient.idNumber} selectedEntries={[]} />);
  const draft = screen.getByPlaceholderText("reportPlaceholder");
  fireEvent.change(draft, { target: { value: "טיוטת דמה בעברית" } });
  fireEvent.click(screen.getByRole("button", { name: "reportDownloadPdf" }));
  const alert = await screen.findByRole("alert");
  expect(alert.textContent).toContain("PDF");
  expect(alert.textContent).not.toContain("WinAnsi");
  expect(draft.value).toBe("טיוטת דמה בעברית");
});

it("requires approval for printing the AI draft and invalidates it after source changes", async () => {
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ reportText: "Synthetic draft" }) }));
  const props = { patient: syntheticPatient, patientId: syntheticPatient.idNumber, totalHistoryCount: 2 };
  const { rerender } = render(<AttachReports {...props} selectedEntries={[visit("one", "Fixture")]} />);
  generate();
  send();
  await waitFor(() => expect(screen.getByPlaceholderText("reportPlaceholder").value).toBe("Synthetic draft"));
  const print = screen.getByRole("button", { name: "הדפסה / שמירה ל-PDF" });
  expect(print.disabled).toBe(true);
  approve();
  expect(print.disabled).toBe(false);
  rerender(<AttachReports {...props} selectedEntries={[visit("two", "Other fixture")]} />);
  expect(print.disabled).toBe(true);
});


it("opens only an empty external email draft without receiving any patient content", () => {
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
  const open = vi.spyOn(reportEmail, "openReportEmailDraft").mockImplementation(() => {});
  render(<AttachReports patient={syntheticPatient} patientId={syntheticPatient.idNumber}
    selectedEntries={[visit("one", "Synthetic clinical content")]} totalHistoryCount={1} />);
  fireEvent.click(screen.getByRole("button", { name: "reportFillPatientDetails" }));
  const draft = screen.getByPlaceholderText("reportPlaceholder");
  fireEvent.change(draft, { target: { value: "SYNTHETIC_PRIVATE_REPORT" } });
  fireEvent.click(screen.getByRole("button", { name: "reportSendEmail" }));
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(open).toHaveBeenCalledTimes(1);
  expect(open).toHaveBeenCalledWith();
  expect(draft.value).toBe("SYNTHETIC_PRIVATE_REPORT");
  confirm.mockReturnValue(false);
  fireEvent.click(screen.getByRole("button", { name: "reportSendEmail" }));
  expect(open).toHaveBeenCalledTimes(1);
});
