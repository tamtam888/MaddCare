// @vitest-environment jsdom
import { render, screen, fireEvent, waitFor, cleanup, act } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import RecordAudio from "./RecordAudio";
import { captureAudioWriter, loadAudioBlob } from "../utils/audioStorage";
import { createVisitDraftCache } from "../utils/visitDraftCache.js";

vi.mock("../i18n/LanguageContext", () => ({ useLanguage: () => ({ t: (key) => key, lang: "en" }) }));
vi.mock("../utils/audioStorage", () => ({ captureAudioWriter: vi.fn(() => ({ save: vi.fn(), isCurrent: () => true })), deleteAudioBlob: vi.fn(), loadAudioBlob: vi.fn() }));

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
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
    fireEvent.click(screen.getByRole("button", { name: "aiSendReviewed" }));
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
    fireEvent.click(screen.getByRole("button", { name: "aiSendReviewed" }));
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

it("sends only a reviewed redacted note and keeps the original local", async () => {
  vi.stubEnv("VITE_AI_SERVER_URL", "https://example.invalid");
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ text: "Clinical draft." }) });
  vi.stubGlobal("fetch", fetchMock);
  render(<RecordAudio selectedPatient={{ idNumber:"987654321", firstName:"דנה", lastName:"דוגמה" }} onSaveTranscription={vi.fn()} />);
  const source = screen.getByLabelText("visitSourceText");
  const original = "לדנה דוגמה כאב 5/10. 987654321";
  fireEvent.change(source, { target:{value:original} });
  fireEvent.click(screen.getByRole("button", { name:"visitImproveAi" }));
  const preview = screen.getByLabelText("aiOutgoingPreview");
  expect(preview.value).not.toMatch(/דנה|דוגמה|987654321/);
  expect(preview.value).toContain("5/10");
  expect(fetchMock).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name:"aiCancelSend" }));
  expect(fetchMock).not.toHaveBeenCalled();
  expect(source.value).toBe(original);
  fireEvent.click(screen.getByRole("button", { name:"visitImproveAi" }));
  fireEvent.click(screen.getByRole("button", { name:"aiSendReviewed" }));
  await screen.findByLabelText("visitAiDraft");
  const outgoing=JSON.parse(fetchMock.mock.calls[0][1].body).text;
  expect(outgoing).not.toMatch(/דנה|דוגמה|987654321/);
  expect(source.value).toBe(original);
});

it("locks visit saving from microphone permission until the recording is durably stored", async () => {
  let grantMic;
  let finishWrite;
  const saveAudio = vi.fn(() => new Promise(resolve => { finishWrite = resolve; }));
  captureAudioWriter.mockReturnValueOnce({ save: saveAudio, isCurrent: () => true });
  const track = { stop: vi.fn() };
  const stream = { getTracks: () => [track] };
  const getUserMedia = vi.fn(() => new Promise(resolve => { grantMic = resolve; }));
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
  class SyntheticRecorder {
    static isTypeSupported() { return true; }
    constructor(mediaStream) { this.stream = mediaStream; this.mimeType = "audio/webm"; }
    start() {}
    stop() {
      this.ondataavailable({ data: new Blob(["x".repeat(2048)]) });
      this.onstop();
    }
  }
  vi.stubGlobal("MediaRecorder", SyntheticRecorder);
  vi.stubGlobal("URL", { createObjectURL: () => "blob:synthetic", revokeObjectURL: vi.fn() });
  const save = vi.fn().mockResolvedValue(true);
  render(<RecordAudio selectedPatient={{ idNumber: "synthetic" }} onSaveTranscription={save} />);
  fireEvent.change(screen.getByLabelText("visitSourceText"), { target: { value: "Synthetic note with recording." } });
  const saveButton = screen.getByRole("button", { name: "visitSaveNote" });
  fireEvent.click(screen.getByRole("button", { name: "recordStart" }));
  expect(saveButton.disabled).toBe(true);
  expect(screen.getByRole("button", { name: "recordRequestingMic" }).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "recordRequestingMic" }));
  expect(getUserMedia).toHaveBeenCalledTimes(1);
  await act(async () => grantMic(stream));
  fireEvent.click(screen.getByRole("button", { name: "recordStop" }));
  expect(saveAudio).toHaveBeenCalledTimes(1);
  expect(track.stop).toHaveBeenCalled();
  expect(saveButton.disabled).toBe(true);
  expect(screen.getByRole("button", { name: "recordSavingAudio" }).disabled).toBe(true);
  expect(screen.getByRole("button", { name: "visitImproveAi" }).disabled).toBe(true);
  expect(save).not.toHaveBeenCalled();
  await act(async () => finishWrite());
  expect(screen.getByRole("status").textContent).toBe("recordStored");
  expect(saveButton.disabled).toBe(false);
  fireEvent.click(saveButton);
  await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({
    audioId: saveAudio.mock.calls[0][0], text: "Synthetic note with recording.",
  })));
});

it("recovers from microphone permission rejection without losing the typed note", async () => {
  const getUserMedia = vi.fn().mockRejectedValue(new Error("Permission denied"));
  vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
  const save = vi.fn().mockResolvedValue(true);
  render(<RecordAudio selectedPatient={{ idNumber: "synthetic" }} onSaveTranscription={save} />);
  const source = screen.getByLabelText("visitSourceText");
  fireEvent.change(source, { target: { value: "Synthetic draft." } });
  fireEvent.click(screen.getByRole("button", { name: "recordStart" }));
  await waitFor(() => expect(screen.getByRole("status").textContent).toBe("recordMicFailed"));
  expect(source.value).toBe("Synthetic draft.");
  expect(screen.getByRole("button", { name: "recordStart" }).disabled).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "visitSaveNote" }));
  await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ text: "Synthetic draft.", audioId: null })));
});

it("warns on browser unload only while an unsaved draft exists, including a failed save", async () => {
  const save = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  const dirty = vi.fn();
  render(<RecordAudio selectedPatient={{ idNumber: "synthetic" }} onSaveTranscription={save} onDraftStateChange={dirty} />);
  const unload = () => {
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    return event.defaultPrevented;
  };
  expect(unload()).toBe(false);
  fireEvent.change(screen.getByLabelText("visitSourceText"), { target: { value: "Unsaved synthetic note" } });
  expect(dirty).toHaveBeenLastCalledWith(true);
  expect(unload()).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "visitSaveNote" }));
  await screen.findByText("visitSaveFailed");
  expect(unload()).toBe(true);
  expect(dirty).toHaveBeenLastCalledWith(true);
  fireEvent.click(screen.getByRole("button", { name: "visitSaveNote" }));
  await screen.findByText("visitSavedLocally");
  expect(dirty).toHaveBeenLastCalledWith(false);
  expect(unload()).toBe(false);
});

it("recovers a reviewed draft after navigation for the same patient, requires approval again, and clears after save", async () => {
  vi.stubEnv("VITE_AI_SERVER_URL", "https://example.invalid");
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ text: "Synthetic review." }) }));
  const cache = createVisitDraftCache(() => "fixture-account");
  const save = vi.fn().mockResolvedValue(true);
  const props = { selectedPatient: { idNumber: "synthetic-a" }, onSaveTranscription: save, draftCache: cache };
  const first = render(<RecordAudio {...props} />);
  fireEvent.change(screen.getByLabelText("visitSourceText"), { target: { value: "Synthetic source A." } });
  fireEvent.click(screen.getByRole("button", { name: "visitImproveAi" }));
  fireEvent.click(screen.getByRole("button", { name: "aiSendReviewed" }));
  await screen.findByLabelText("visitAiDraft");
  fireEvent.click(screen.getByRole("checkbox"));
  first.unmount();
  const other = render(<RecordAudio {...props} selectedPatient={{ idNumber: "synthetic-b" }} />);
  expect(screen.getByLabelText("visitSourceText").value).toBe("");
  other.unmount();
  const second = render(<RecordAudio {...props} />);
  expect(screen.getByLabelText("visitSourceText").value).toBe("Synthetic source A.");
  expect(screen.getByLabelText("visitAiDraft").value).toBe("Synthetic review.");
  expect(screen.getByRole("checkbox").checked).toBe(false);
  expect(screen.getByRole("button", { name: "visitSaveNote" }).disabled).toBe(true);
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "visitSaveNote" }));
  await screen.findByText("visitSavedLocally");
  second.unmount();
  render(<RecordAudio {...props} />);
  expect(screen.getByLabelText("visitSourceText").value).toBe("");
});

it("restores an already stored recording only after checking patient-scoped audio", async () => {
  const cache = createVisitDraftCache(() => "fixture-account");
  cache.claim(JSON.stringify(["synthetic-a", "synthetic-a"])).write({
    source: "Fixture", audioId: "fixture-audio", entryId: "fixture-entry", reviewDraft: null,
  });
  let resolve;
  loadAudioBlob.mockReturnValueOnce(new Promise(r => { resolve = r; }));
  vi.stubGlobal("URL", { createObjectURL: () => "blob:synthetic", revokeObjectURL: vi.fn() });
  const save = vi.fn().mockResolvedValue(true);
  render(<RecordAudio selectedPatient={{ idNumber: "synthetic-a" }} draftCache={cache} onSaveTranscription={save} />);
  expect(loadAudioBlob).toHaveBeenCalledWith("fixture-audio", "synthetic-a");
  const button = screen.getByRole("button", { name: "visitSaveNote" });
  expect(button.disabled).toBe(true);
  await act(async () => resolve(new Blob(["synthetic"])));
  expect(button.disabled).toBe(false);
  fireEvent.click(button);
  await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ audioId: "fixture-audio", entryId: "fixture-entry" })));
});

it("does not attach missing recovered audio and preserves the recovered text", async () => {
  const cache = createVisitDraftCache(() => "fixture-account");
  cache.claim(JSON.stringify(["synthetic-a", "synthetic-a"])).write({
    source: "Fixture text", audioId: "missing-audio", entryId: "fixture-entry", reviewDraft: null,
  });
  loadAudioBlob.mockResolvedValueOnce(null);
  const save = vi.fn().mockResolvedValue(true);
  render(<RecordAudio selectedPatient={{ idNumber: "synthetic-a" }} draftCache={cache} onSaveTranscription={save} />);
  await screen.findByText("visitDraftAudioMissing");
  expect(screen.getByLabelText("visitSourceText").value).toBe("Fixture text");
  fireEvent.click(screen.getByRole("button", { name: "visitSaveNote" }));
  await waitFor(() => expect(save).toHaveBeenCalledWith(expect.objectContaining({ audioId: null, entryId: "fixture-entry" })));
});

it("does not start browser speech recognition until explicitly confirmed and rejects late callbacks after stopping", () => {
  const instances = [];
  class SyntheticRecognition {
    constructor() {
      this.start = vi.fn();
      this.stop = vi.fn();
      this.abort = vi.fn();
      instances.push(this);
    }
  }
  vi.stubGlobal("SpeechRecognition", SyntheticRecognition);
  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValue(true);
  const view = render(<RecordAudio selectedPatient={{ idNumber: "synthetic-speech-a" }} onSaveTranscription={vi.fn()} />);
  const source = screen.getByLabelText("visitSourceText");
  fireEvent.change(source, { target: { value: "Typed synthetic note" } });
  fireEvent.click(screen.getByRole("button", { name: "dictationStart" }));
  expect(confirm).toHaveBeenCalledWith("dictationStartConsent");
  expect(instances).toHaveLength(0);
  expect(source.value).toBe("Typed synthetic note");

  fireEvent.click(screen.getByRole("button", { name: "dictationStart" }));
  const first = instances[0];
  expect(first.start).toHaveBeenCalledTimes(1);
  const lateResult = first.onresult;
  const lateEnd = first.onend;
  const event = text => ({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: text } }] });
  act(() => first.onresult(event("confirmed synthetic speech")));
  expect(source.value).toContain("confirmed synthetic speech");
  fireEvent.click(screen.getByRole("button", { name: "dictationStop" }));
  expect(first.stop).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "dictationStart" }));
  const second = instances[1];
  act(() => { lateResult(event("stale synthetic speech")); lateEnd(); });
  expect(source.value).not.toContain("stale synthetic speech");
  expect(first.start).toHaveBeenCalledTimes(1);
  act(() => window.dispatchEvent(new Event("mc-pilot-locked")));
  expect(second.abort).toHaveBeenCalledTimes(1);
  expect(second.onresult).toBeNull();
  expect(screen.getByRole("button", { name: "dictationStart" })).toBeTruthy();
  view.unmount();
});

it("requires confirmation before clearing a draft and keeps the result near the save controls", () => {
  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
  render(<RecordAudio selectedPatient={{ idNumber: "synthetic" }} onSaveTranscription={vi.fn()} />);
  const input = screen.getByLabelText("visitSourceText");
  fireEvent.change(input, { target: { value: "Synthetic unsaved note" } });
  const clear = screen.getByRole("button", { name: "clear", exact: true });
  fireEvent.click(clear);
  expect(input.value).toBe("Synthetic unsaved note");
  fireEvent.click(clear);
  expect(confirm).toHaveBeenCalledWith("visitClearDraftConfirm");
  expect(input.value).toBe("");
  expect(screen.getByRole("status").textContent).toBe("recordCleared");
  expect(screen.getByRole("status").closest(".transcription-block")).toBeTruthy();
});

it("aborts background browser dictation and requires fresh confirmation when returning", () => {
  const instances = [];
  class SyntheticRecognition {
    constructor() {
      this.start = vi.fn();
      this.stop = vi.fn();
      this.abort = vi.fn();
      instances.push(this);
    }
  }
  vi.stubGlobal("SpeechRecognition", SyntheticRecognition);
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("visible");
  render(<RecordAudio selectedPatient={{ idNumber: "synthetic-background" }} onSaveTranscription={vi.fn()} />);
  const source = screen.getByLabelText("visitSourceText");
  fireEvent.change(source, { target: { value: "Synthetic note already typed" } });
  fireEvent.click(screen.getByRole("button", { name: "dictationStart" }));
  const first = instances[0];
  const lateEnd = first.onend;
  const lateResult = first.onresult;
  visibility.mockReturnValue("hidden");
  act(() => document.dispatchEvent(new Event("visibilitychange")));
  expect(first.abort).toHaveBeenCalledTimes(1);
  expect(first.onresult).toBeNull();
  expect(screen.getByRole("status").textContent).toBe("dictationStopped");
  fireEvent.click(screen.getByRole("button", { name: "dictationStart" }));
  expect(instances).toHaveLength(1);
  expect(confirm).toHaveBeenCalledTimes(1);
  visibility.mockReturnValue("visible");
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
    lateEnd();
    lateResult({ resultIndex: 0, results: [{ isFinal: true, 0: { transcript: "Late synthetic text" } }] });
  });
  expect(first.start).toHaveBeenCalledTimes(1);
  expect(source.value).toBe("Synthetic note already typed");
  expect(instances).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "dictationStart" }));
  expect(confirm).toHaveBeenCalledTimes(2);
  expect(instances).toHaveLength(2);
  act(() => window.dispatchEvent(new Event("pagehide")));
  expect(instances[1].abort).toHaveBeenCalledTimes(1);
  expect(source.value).toBe("Synthetic note already typed");
});

it("does not log rejected AI error details or endpoint configuration and keeps local fallback", async () => {
  const marker = "SYNTHETIC_PRIVATE_DIAGNOSTIC";
  vi.stubEnv("VITE_AI_SERVER_URL", "https://example.invalid/" + marker);
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error(marker)));
  const spies = ["log", "warn", "error"].map(level => vi.spyOn(console, level).mockImplementation(() => {}));
  render(<RecordAudio selectedPatient={{ idNumber: "synthetic-log" }} onSaveTranscription={vi.fn()} />);
  const source = screen.getByLabelText("visitSourceText");
  fireEvent.change(source, { target: { value: "Synthetic source note" } });
  fireEvent.click(screen.getByRole("button", { name: "visitImproveAi" }));
  fireEvent.click(screen.getByRole("button", { name: "aiSendReviewed" }));
  const draft = await screen.findByLabelText("visitLocalDraft");
  expect(draft.value).toBe("Synthetic source note.");
  expect(screen.queryByLabelText("visitAiDraft")).toBeNull();
  expect(screen.getByRole("status").textContent).toBe("recordAiLocalFallback");
  expect(source.value).toBe("Synthetic source note");
  expect(spies[2]).toHaveBeenCalledWith("[AI] Request failed");
  expect(spies.flatMap(spy => spy.mock.calls.flat()).some(value => String(value).includes(marker))).toBe(false);
});
