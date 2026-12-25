// @vitest-environment jsdom
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import RecordAudio from "./RecordAudio";

vi.mock("../i18n/LanguageContext", () => ({ useLanguage: () => ({ t: (key) => key, lang: "en" }) }));
vi.mock("../utils/audioStorage", () => ({ saveAudioBlob: vi.fn(), deleteAudioBlob: vi.fn() }));

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("visit draft review", () => {
  it("keeps the source, blocks unapproved drafts, and requires approval again after edits", async () => {
    vi.stubEnv("VITE_AI_SERVER_URL", "https://example.invalid");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ text: "Synthetic draft." }) }));
    const save = vi.fn().mockResolvedValue(true);
    render(<RecordAudio selectedPatient={{ idNumber: "synthetic" }} onSaveTranscription={save} />);
    const source = screen.getByLabelText("visitSourceText");
    fireEvent.change(source, { target: { value: "Synthetic original." } });
    fireEvent.click(screen.getByRole("button", { name: "visitImproveAi" }));
    const draft = await screen.findByLabelText("visitAiDraft");
    expect(source.value).toBe("Synthetic original.");
    const saveButton = screen.getByRole("button", { name: "visitSaveNote" });
    expect(saveButton.disabled).toBe(true);
    const approve = screen.getByRole("checkbox");
    fireEvent.click(approve);
    expect(saveButton.disabled).toBe(false);
    fireEvent.change(draft, { target: { value: "Corrected synthetic draft." } });
    expect(saveButton.disabled).toBe(true);
    fireEvent.click(approve);
    fireEvent.click(saveButton);
    await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ text: "Corrected synthetic draft." })));
  });
  it("allows discarding the AI draft without changing the original", async () => {
    vi.stubEnv("VITE_AI_SERVER_URL", "https://example.invalid");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ text: "Synthetic draft." }) }));
    render(<RecordAudio selectedPatient={{ idNumber: "synthetic" }} onSaveTranscription={vi.fn()} />);
    const source = screen.getByLabelText("visitSourceText");
    fireEvent.change(source, { target: { value: "Original synthetic note." } });
    fireEvent.click(screen.getByRole("button", { name: "visitImproveAi" }));
    await screen.findByLabelText("visitAiDraft");
    fireEvent.click(screen.getByRole("button", { name: "visitDiscardDraft" }));
    expect(source.value).toBe("Original synthetic note.");
    expect(screen.queryByLabelText("visitAiDraft")).toBeNull();
  });
});

it("keeps the note and retries the same record id when local storage fails", async () => {
  const save = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  render(<RecordAudio selectedPatient={{ idNumber: "synthetic" }} onSaveTranscription={save} />);
  const source = screen.getByLabelText("visitSourceText");
  fireEvent.change(source, { target: { value: "Synthetic local note." } });
  fireEvent.click(screen.getByRole("button", { name: "visitSaveNote" }));
  await screen.findByText("visitSaveFailed");
  expect(source.value).toBe("Synthetic local note.");
  expect(screen.getByRole("button", { name: "clear", exact: true }).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "visitSaveNote" }));
  await screen.findByText("visitSavedLocally");
  expect(save).toHaveBeenCalledTimes(2);
  expect(save.mock.calls[0][0].entryId).toBeTruthy();
  expect(save.mock.calls[1][0].entryId).toBe(save.mock.calls[0][0].entryId);
  expect(source.value).toBe("");
});
