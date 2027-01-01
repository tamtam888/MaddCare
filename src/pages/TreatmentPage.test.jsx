// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MemoryRouter, useNavigate } from "react-router-dom";
import TreatmentPage from "./TreatmentPage.jsx";
vi.mock("../i18n/LanguageContext", () => ({ useLanguage: () => ({ t: key => key }) }));
vi.mock("../components/RecordAudio", async () => {
  const { useEffect, useState } = await import("react");
  return { default: function SyntheticRecorder({ selectedPatient, onSaveTranscription, onSaved, onDraftStateChange }) {
    const [draft, setDraft] = useState("");
    useEffect(() => { onDraftStateChange?.(Boolean(draft)); }, [draft, onDraftStateChange]);
    useEffect(() => () => onDraftStateChange?.(false), [onDraftStateChange]);
    return <><input aria-label="Treatment draft" value={draft} onChange={e => setDraft(e.target.value)} />
      <button onClick={async () => { if (await onSaveTranscription({ patientId: selectedPatient.idNumber, text: draft }) === true) onSaved?.(); }}>Save draft</button>
      <button onClick={() => onSaveTranscription({ patientId: "different-id", text: draft })}>Mismatched save</button></>;
  } };
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });
const patients = [{ idNumber: "synthetic-a", firstName: "Alpha" }, { idNumber: "synthetic-b", firstName: "Beta" }];
function Harness({ save }) {
  const navigate = useNavigate();
  return <><button onClick={() => navigate("/treatment?patientId=synthetic-b")}>Switch patient</button><TreatmentPage patients={patients} onSaveTranscription={save} /></>;
}
it("isolates the treatment draft when the patient changes and rejects mismatched saves", () => {
  const save = vi.fn();
  render(<MemoryRouter initialEntries={["/treatment?patientId=synthetic-a"]}><Harness save={save} /></MemoryRouter>);
  fireEvent.change(screen.getByLabelText("Treatment draft"), { target: { value: "Alpha note" } });
  fireEvent.click(screen.getByText("Switch patient"));
  expect(screen.getByLabelText("Treatment draft").value).toBe("");
  fireEvent.change(screen.getByLabelText("Treatment draft"), { target: { value: "Beta note" } });
  fireEvent.click(screen.getByText("Mismatched save"));
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Save draft"));
  expect(save).toHaveBeenCalledWith({ patientId: "synthetic-b", text: "Beta note" });
});

it("keeps the patient route open until saving is confirmed and ignores late saves after switching", async () => {
  let resolveSave;
  const save = vi.fn(() => new Promise(resolve => { resolveSave = resolve; }));
  render(<MemoryRouter initialEntries={["/treatment?patientId=synthetic-a"]}><Harness save={save} /></MemoryRouter>);
  fireEvent.change(screen.getByLabelText("Treatment draft"), { target: { value: "Alpha note" } });
  fireEvent.click(screen.getByText("Save draft"));
  expect(screen.getByLabelText("Treatment draft").value).toBe("Alpha note");
  await act(async () => resolveSave(false));
  expect(screen.getByLabelText("Treatment draft").value).toBe("Alpha note");
  fireEvent.click(screen.getByText("Save draft"));
  fireEvent.click(screen.getByText("Switch patient"));
  await act(async () => resolveSave(true));
  expect(screen.getByLabelText("Treatment draft").value).toBe("");
});

it("warns before changing patients or returning to the file, and preserves a draft on cancellation", () => {
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  const onDraftStateChange = vi.fn();
  render(<MemoryRouter initialEntries={["/treatment?patientId=synthetic-a"]}>
    <TreatmentPage patients={patients} onSaveTranscription={vi.fn()} onDraftStateChange={onDraftStateChange} />
  </MemoryRouter>);
  fireEvent.change(screen.getByLabelText("Treatment draft"), { target: { value: "Unsaved synthetic note" } });
  expect(onDraftStateChange).toHaveBeenLastCalledWith(true);
  fireEvent.click(screen.getByRole("button", { name: "changePatient" }));
  fireEvent.click(screen.getByRole("button", { name: "backToPatient" }));
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(screen.getByLabelText("Treatment draft").value).toBe("Unsaved synthetic note");
  confirm.mockReturnValue(true);
  fireEvent.click(screen.getByRole("button", { name: "changePatient" }));
  expect(screen.queryByLabelText("Treatment draft")).toBeNull();
  expect(onDraftStateChange).toHaveBeenLastCalledWith(false);
});

it("does not show a warning when leaving an empty treatment", () => {
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  render(<MemoryRouter initialEntries={["/treatment?patientId=synthetic-a"]}>
    <TreatmentPage patients={patients} onSaveTranscription={vi.fn()} />
  </MemoryRouter>);
  fireEvent.click(screen.getByRole("button", { name: "changePatient" }));
  expect(confirm).not.toHaveBeenCalled();
  expect(screen.queryByLabelText("Treatment draft")).toBeNull();
});

it("keeps full patient identity available, labels search and blocks an entry without an ID", () => {
  render(<MemoryRouter initialEntries={["/treatment"]}><TreatmentPage patients={[
    { idNumber: "synthetic-a", firstName: "Synthetic", lastName: "Long patient name" },
    { firstName: "Unidentified" },
  ]} /></MemoryRouter>);
  const search = screen.getByRole("textbox", { name: "treatmentSearchPlaceholder" });
  expect(screen.getByText("Synthetic Long patient name")).toBeTruthy();
  const buttons = screen.getAllByRole("button", { name: "startSession" });
  expect(buttons[0].disabled).toBe(false);
  expect(buttons[1].disabled).toBe(true);
  fireEvent.change(search, { target: { value: "synthetic-a" } });
  expect(screen.getAllByRole("button", { name: "startSession" })).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "startSession" }));
  expect(screen.getByLabelText("Treatment draft")).toBeTruthy();
});
