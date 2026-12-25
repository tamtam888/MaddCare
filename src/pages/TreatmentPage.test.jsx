// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MemoryRouter, useNavigate } from "react-router-dom";
import TreatmentPage from "./TreatmentPage.jsx";
vi.mock("../i18n/LanguageContext", () => ({ useLanguage: () => ({ t: key => key }) }));
vi.mock("../components/RecordAudio", async () => {
  const { useState } = await import("react");
  return { default: function SyntheticRecorder({ selectedPatient, onSaveTranscription }) {
    const [draft, setDraft] = useState("");
    return <><input aria-label="Treatment draft" value={draft} onChange={e => setDraft(e.target.value)} />
      <button onClick={() => onSaveTranscription({ patientId: selectedPatient.idNumber, text: draft })}>Save draft</button>
      <button onClick={() => onSaveTranscription({ patientId: "different-id", text: draft })}>Mismatched save</button></>;
  } };
});
afterEach(cleanup);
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
