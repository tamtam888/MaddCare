// src/components/RecordAudio.jsx
import React, { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import "./RecordAudio.css";
import { redactClinicalText } from "../../server/aiPrivacy.js";
import { captureAudioWriter, deleteAudioBlob, loadAudioBlob } from "../utils/audioStorage";
import { useLanguage } from "../i18n/LanguageContext";
import { safeUuid } from "../utils/patientModel.js";

function pickMimeType() {
  const types = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/ogg"];
  return types.find((t) => window.MediaRecorder && MediaRecorder.isTypeSupported(t)) || "";
}

/**
 * Returns the AI server base URL, with full console diagnostics.
 *
 * IMPORTANT — Vite bakes VITE_* vars into the bundle at build time.
 * If VITE_AI_SERVER_URL was not set in Vercel before the build ran,
 * it will be undefined here even if you add it later.
 * Fix: add the env var in Vercel → Settings → Environment Variables,
 * then trigger a new deploy (Redeploy) to rebuild the bundle.
 */
function getAiServerUrl() {
  const envUrl = import.meta.env.VITE_AI_SERVER_URL;

  // Log everything needed to diagnose deployment issues
  console.log("[AI] VITE_AI_SERVER_URL:", envUrl ?? "(not set — was it present at Vercel build time?)");
  console.log("[AI] Build mode — PROD:", import.meta.env.PROD, "| DEV:", import.meta.env.DEV);

  if (envUrl && String(envUrl).trim()) {
    const url = String(envUrl).trim().replace(/\/$/, "");
    console.log("[AI] Using AI server:", url);
    return url;
  }

  if (import.meta.env.DEV) {
    console.log("[AI] Dev mode — falling back to http://localhost:3001");
    return "http://localhost:3001";
  }

  console.warn(
    "[AI] VITE_AI_SERVER_URL is not set in this build.",
    "Set it in Vercel environment variables and redeploy to enable AI features."
  );
  return null;
}

/** Simple local formatter used only when the AI server is truly unavailable. */
function improveTranscriptionLocal(text) {
  if (!text) return "";
  let result = text.trim().replace(/\s+/g, " ");
  if (!/[.!?]$/.test(result)) result += ".";
  return result.charAt(0).toUpperCase() + result.slice(1);
}

/**
 * Calls the AI server to improve a clinical visit note.
 * Throws:
 *   - err.code === "AI_UNAVAILABLE" — env var missing, build-time issue
 *   - AbortError                    — cancelled by caller or timed out
 *   - Error(message)                — server returned an error or empty response
 */
async function improveTranscriptionViaServer(text, { signal } = {}) {
  const baseUrl = getAiServerUrl();
  if (!baseUrl) {
    const err = new Error("AI_UNAVAILABLE");
    err.code = "AI_UNAVAILABLE";
    throw err;
  }

  const endpoint = `${baseUrl}/api/ai/improve-visit`;
  console.log("[AI] POST →", endpoint);

  // 15-second hard timeout so the UI never hangs
  const timeoutController = new AbortController();
  const timeoutId = setTimeout(() => {
    console.warn("[AI] Request timed out after 15s —", endpoint);
    timeoutController.abort();
  }, 15_000);

  // Forward the caller's abort signal to the timeout controller
  if (signal) {
    signal.addEventListener("abort", () => timeoutController.abort(), { once: true });
  }

  try {
    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
      signal: timeoutController.signal,
    });

    console.log("[AI] Response status:", res.status, res.statusText);

    if (!res.ok) {
      throw new Error(`AI server error (${res.status})`);
    }

    const data = await res.json().catch(() => ({}));
    const out = data?.text ?? data?.improvedText ?? data?.result;
    if (typeof out !== "string" || !out.trim()) {
      throw new Error("AI returned an empty response");
    }
    return out.trim();
  } finally {
    clearTimeout(timeoutId);
  }
}

export default function RecordAudio({ selectedPatient, onSaveTranscription, onDraftStateChange, draftCache }) {
  const { t, lang } = useLanguage();
  const patientKey = useMemo(() => {
    if (!selectedPatient) return null;
    return String(selectedPatient.idNumber || selectedPatient.id || "").trim() || null;
  }, [selectedPatient]);
  const draftKey = patientKey ? JSON.stringify([patientKey, selectedPatient?.id ?? patientKey]) : null;
  const [recoveredDraft] = useState(() => draftCache?.read(draftKey) ?? null);
  const draftLease = useRef(null);
  const [audioRestoring, setAudioRestoring] = useState(Boolean(recoveredDraft?.audioId));

  const [recordingPhase, setRecordingPhase] = useState("idle");
  const recordingPhaseRef = useRef("idle");
  const isRecording = recordingPhase !== "idle" || audioRestoring;
  const [isDictating, setIsDictating] = useState(false);
  const [isImproving, setIsImproving] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const saveInProgressRef = useRef(false);
  const entryIdRef = useRef(recoveredDraft?.entryId ?? null);

  const [audioId, setAudioId] = useState(recoveredDraft?.audioId ?? null);
  const [audioURL, setAudioURL] = useState("");
  const [transcription, setTranscription] = useState(recoveredDraft?.source ?? "");
  const [reviewDraft, setReviewDraft] = useState(recoveredDraft?.reviewDraft ?? null);
  const [aiPreview, setAiPreview] = useState(null);
  const [statusMessage, setStatusMessage] = useState(() => recoveredDraft ? t("visitDraftRecovered") : "");
  const [dictationLang, setDictationLang] = useState(() => lang === "he" ? "he-IL" : "en-US");

  // Navigation controls receive only a boolean, never draft contents.
  const hasUnsavedDraft = Boolean(transcription.trim() || audioId || reviewDraft ||
    aiPreview !== null || isRecording || isDictating || isImproving || isSaving);
  useEffect(() => {
    onDraftStateChange?.(hasUnsavedDraft);
  }, [hasUnsavedDraft, onDraftStateChange]);
  useEffect(() => () => onDraftStateChange?.(false), [onDraftStateChange]);
  useEffect(() => {
    if (!hasUnsavedDraft) return;
    const warnBeforeUnload = (event) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warnBeforeUnload);
    return () => window.removeEventListener("beforeunload", warnBeforeUnload);
  }, [hasUnsavedDraft]);


  const mediaRecorderRef = useRef(null);
  const mountedRef = useRef(false);
  const recognitionRef = useRef(null);
  const audioPreviewUrlRef = useRef("");
  const dictationWantedRef = useRef(false);
  const improveAbortRef = useRef(null);

  const canUseSpeechRecognition =
    typeof window !== "undefined" && (window.SpeechRecognition || window.webkitSpeechRecognition);



  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      try { mediaRecorderRef.current?.stop(); } catch { /* ignore */ }
      try { mediaRecorderRef.current?.stream?.getTracks?.().forEach((t) => t.stop()); } catch { /* ignore */ }
      try {
        dictationWantedRef.current = false;
        recognitionRef.current?.stop();
      } catch { /* ignore */ }
      if (audioPreviewUrlRef.current) {
        try { URL.revokeObjectURL(audioPreviewUrlRef.current); } catch { /* ignore */ }
        audioPreviewUrlRef.current = "";
      }
      try { improveAbortRef.current?.abort?.(); } catch { /* ignore */ }
    };
  }, []);

  useLayoutEffect(() => {
    draftLease.current = draftCache?.claim(draftKey) ?? null;
  }, [draftCache, draftKey]);

  useLayoutEffect(() => {
    if (audioRestoring) return;
    draftLease.current?.write({
      source: transcription, reviewDraft, audioId, entryId: entryIdRef.current,
    });
  }, [transcription, reviewDraft, audioId, audioRestoring, isSaving, draftCache, draftKey]);

  const notifyAudioMissing = useEffectEvent(() => setStatusMessage(t("visitDraftAudioMissing")));
  useEffect(() => {
    if (!recoveredDraft?.audioId) return;
    let active = true;
    // Audio was already written to the existing patient-scoped media store.
    // Restore a preview only if the current account can read those exact bytes.
    async function restoreAudio() {
      try {
        const blob = await loadAudioBlob(recoveredDraft.audioId, patientKey);
        if (!active) return;
        if (!blob) throw new Error("Missing recovered audio");
        const url = URL.createObjectURL(blob);
        audioPreviewUrlRef.current = url;
        setAudioURL(url);
      } catch {
        if (!active) return;
        setAudioId(null);
        notifyAudioMissing();
      } finally {
        if (active) setAudioRestoring(false);
      }
    }
    void restoreAudio();
    return () => { active = false; };
  }, [recoveredDraft, patientKey]);

  const resetDraftUIOnly = () => {
    draftLease.current?.clear();
    if (audioPreviewUrlRef.current) {
      try { URL.revokeObjectURL(audioPreviewUrlRef.current); } catch { /* ignore */ }
      audioPreviewUrlRef.current = "";
    }
    setAudioURL("");
    setAudioId(null);
    setTranscription("");
    setReviewDraft(null);
    setAiPreview(null);
    entryIdRef.current = null;
    setSaveFailed(false);
    setStatusMessage("");
  };

  const stopDictationIfRunning = () => {
    if (!isDictating) return;
    dictationWantedRef.current = false;
    try { recognitionRef.current?.stop(); } catch { /* ignore */ }
    setIsDictating(false);
  };

  const updateRecordingPhase = (phase) => {
    recordingPhaseRef.current = phase;
    if (mountedRef.current) setRecordingPhase(phase);
  };

  const handleStartRecording = async () => {
    if (!selectedPatient || audioRestoring || recordingPhaseRef.current !== "idle") return;

    updateRecordingPhase("requesting");
    setStatusMessage(t("recordRequestingMic"));
    stopDictationIfRunning();
    let stream;

    try {
      const writer = captureAudioWriter(patientKey);
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (!mountedRef.current || !writer.isCurrent()) {
        stream.getTracks().forEach(track => track.stop());
        updateRecordingPhase("idle");
        return;
      }
      const audioChunks = [];
      const mimeType = pickMimeType();
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined);

      recorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) audioChunks.push(e.data);
      };

      recorder.onstop = async () => {
        updateRecordingPhase("saving");
        if (mountedRef.current && writer.isCurrent()) setStatusMessage(t("recordSavingAudio"));
        // Release the microphone immediately, but keep the save controls
        // locked until the original patient-scoped IndexedDB write completes.
        recorder.stream.getTracks().forEach(track => track.stop());
        try {
          const blob = new Blob(audioChunks, {
            type: recorder.mimeType || "audio/webm",
          });
          audioChunks.length = 0;
          if (blob.size < 1024) {
            if (mountedRef.current && writer.isCurrent()) setStatusMessage(t("recordEmpty"));
            return;
          }

          const id = safeUuid();
          await writer.save(id, blob);
          if (!mountedRef.current || !writer.isCurrent()) return;

          if (audioPreviewUrlRef.current) {
            try { URL.revokeObjectURL(audioPreviewUrlRef.current); } catch { /* ignore */ }
          }
          const url = URL.createObjectURL(blob);
          audioPreviewUrlRef.current = url;
          setAudioId(id);
          setAudioURL(url);
          setStatusMessage(t("recordStored"));
        } catch {
          if (mountedRef.current && writer.isCurrent()) setStatusMessage(t("audioSaveFailed"));
        } finally {
          if (mediaRecorderRef.current === recorder) {
            mediaRecorderRef.current = null;
            updateRecordingPhase("idle");
          }
        }
      };

      mediaRecorderRef.current = recorder;
      recorder.start();
      updateRecordingPhase("recording");
      setStatusMessage(t("recordInProgress"));
    } catch {
      stream?.getTracks().forEach(track => track.stop());
      mediaRecorderRef.current = null;
      updateRecordingPhase("idle");
      if (mountedRef.current) setStatusMessage(t("recordMicFailed"));
    }
  };

  const handleStopRecording = () => {
    const rec = mediaRecorderRef.current;
    if (!rec || recordingPhaseRef.current !== "recording") return;
    updateRecordingPhase("saving");
    setStatusMessage(t("recordSavingAudio"));
    try { rec.stop(); }
    catch {
      rec.stream.getTracks().forEach(track => track.stop());
      mediaRecorderRef.current = null;
      updateRecordingPhase("idle");
      if (mountedRef.current) setStatusMessage(t("audioSaveFailed"));
    }
  };

  const handleToggleDictation = () => {
    if (!canUseSpeechRecognition || !selectedPatient || audioRestoring || recordingPhaseRef.current !== "idle") return;

    if (isDictating) {
      dictationWantedRef.current = false;
      try { recognitionRef.current?.stop(); } catch { /* ignore */ }
      setIsDictating(false);
      setStatusMessage(t("dictationStopped"));
      return;
    }

    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    const recognition = new SpeechRecognition();

    recognition.lang = dictationLang;
    recognition.interimResults = true;
    recognition.continuous = true;

    recognition.onresult = (event) => {
      let chunk = "";
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const r = event.results[i];
        if (r.isFinal) chunk += ` ${r[0].transcript}`;
      }
      if (chunk.trim()) {
        setTranscription((prev) => `${(prev || "").trim()} ${chunk.trim()}`.trim());
      }
    };

    recognition.onerror = (event) => {
      console.error("SpeechRecognition error:", event?.error);
      dictationWantedRef.current = false;
      setIsDictating(false);
      setStatusMessage(t("dictationFailed"));
    };

    recognition.onend = () => {
      if (dictationWantedRef.current) {
        try {
          recognition.start();
          return;
        } catch (e) {
          console.error("SpeechRecognition restart failed:", e);
          dictationWantedRef.current = false;
        }
      }
      setIsDictating(false);
    };

    recognitionRef.current = recognition;
    dictationWantedRef.current = true;

    try {
      recognition.start();
      setIsDictating(true);
      setStatusMessage(t("dictationInProgress"));
    } catch (e) {
      console.error("SpeechRecognition start failed:", e);
      dictationWantedRef.current = false;
      setIsDictating(false);
      setStatusMessage(t("dictationFailed"));
    }
  };

  const handlePrepareAi = () => {
    const source = (transcription || "").trim();
    if (!source || isImproving || audioRestoring || recordingPhaseRef.current !== "idle" || isDictating || reviewDraft) return;
    setAiPreview(redactClinicalText(source, selectedPatient));
  };

  const handleImprove = async () => {
    const source = (transcription || "").trim();
    const outgoing = redactClinicalText(aiPreview ?? "", selectedPatient).trim();
    if (!source || !outgoing || aiPreview === null || isImproving || isRecording || isDictating || reviewDraft) return;
    setAiPreview(null);

    setIsImproving(true);
    setStatusMessage(t("visitImproving"));

    try {
      // Cancel any in-flight request before starting a new one
      try { improveAbortRef.current?.abort?.(); } catch { /* ignore */ }
      const controller = new AbortController();
      improveAbortRef.current = controller;

      let improvedText = "";
      let kind = "ai";
      try {
        improvedText = await improveTranscriptionViaServer(outgoing, { signal: controller.signal });
        setStatusMessage(t("recordAiReady"));
      } catch (err) {
        // User navigated away or timed out — clear quietly
        if (err.name === "AbortError") {
          setStatusMessage("");
          setIsImproving(false);
          return;
        }

        // VITE_AI_SERVER_URL was not baked into this build
        if (err.code === "AI_UNAVAILABLE") {
          console.warn(
            "[AI] AI_UNAVAILABLE — VITE_AI_SERVER_URL was not set when this build was compiled.",
            "Add the variable in Vercel and redeploy to fix this."
          );
          kind = "local";
          improvedText = improveTranscriptionLocal(source);
          setStatusMessage(t("recordAiLocalFallback"));
        } else {
          // Server URL was found but the request failed (CORS, 5xx, network error, etc.)
          console.error("[AI] Request failed:", err.name, "|", err.message);
          kind = "local";
          improvedText = improveTranscriptionLocal(source);
          setStatusMessage(t("recordAiLocalFallback"));
        }
      }

      if (!controller.signal.aborted) setReviewDraft({ source, text: improvedText, kind, approved: false });
    } catch (error) {
      console.error("[AI] Unexpected error in handleImprove:", error);
      setStatusMessage(t("recordAiFailed"));
    } finally {
      setIsImproving(false);
    }
  };

  const handleClear = async () => {
    if (audioRestoring || recordingPhaseRef.current !== "idle") return;
    if (audioId) {
      try { if (!await deleteAudioBlob(audioId, patientKey)) { setStatusMessage(t("localMediaOperationFailed")); return; } }
      catch { setStatusMessage(t("localMediaOperationFailed")); return; }
    }
    resetDraftUIOnly();
    setStatusMessage(t("recordCleared"));
  };

  const handleSave = async () => {
    if (!selectedPatient || typeof onSaveTranscription !== "function" || aiPreview !== null || isImproving || audioRestoring || recordingPhaseRef.current !== "idle" || isDictating || saveInProgressRef.current) return;
    if (reviewDraft && (!reviewDraft.approved || !reviewDraft.text.trim())) return;

    const text = (reviewDraft ? reviewDraft.text : transcription).trim();
    const hasAudio = Boolean(audioId);

    if (!text && !hasAudio) {
      setStatusMessage(t("recordNothingToSave"));
      return;
    }

    entryIdRef.current ??= safeUuid();
    const payload = {
      entryId: entryIdRef.current,
      text,
      audioId: audioId || null,
      patientId: patientKey,
      createdAt: Date.now(),
    };

    saveInProgressRef.current = true;
    setIsSaving(true);
    try {
      const saved = onSaveTranscription.length <= 1
        ? await onSaveTranscription(payload)
        : await onSaveTranscription(patientKey, text, audioId || null, payload.entryId);
      if (saved !== true) {
        setSaveFailed(true);
        setStatusMessage(t('visitSaveFailed'));
        return;
      }

      resetDraftUIOnly();
      setStatusMessage(t('visitSavedLocally'));
    } catch {
      setSaveFailed(true);
      setStatusMessage(t('visitSaveFailed'));
    } finally {
      saveInProgressRef.current = false;
      setIsSaving(false);
    }
  };

  const patientLabel = selectedPatient
    ? `${selectedPatient.firstName || ""} ${selectedPatient.lastName || ""} (ID ${
        selectedPatient.idNumber || ""
      })`
    : t("recordNoPatient");

  return (
    <div className="record-audio-container">
      <div className="record-header">
        <h3 className="record-title">{t("recordTitle")}</h3>
        <p className="record-subtitle">
          {t("recordFor")}: <span className="record-patient">{patientLabel}</span>
        </p>
      </div>

      <div className="record-controls-row">
        <button
          type="button"
          className={`record-btn record-btn-main ${recordingPhase === "recording" ? "record-btn-active" : ""}`}
          onClick={recordingPhase === "recording" ? handleStopRecording : handleStartRecording}
          disabled={isSaving || !selectedPatient || isImproving || audioRestoring || recordingPhase === "requesting" || recordingPhase === "saving" || (Boolean(reviewDraft) || aiPreview !== null)}
        >
          {t(recordingPhase === "requesting" ? "recordRequestingMic" :
            recordingPhase === "saving" ? "recordSavingAudio" :
            recordingPhase === "recording" ? "recordStop" : "recordStart")}
        </button>

        <button
          type="button"
          className={`record-btn record-btn-secondary ${isDictating ? "record-btn-active" : ""}`}
          onClick={handleToggleDictation}
          disabled={isSaving || !selectedPatient || !canUseSpeechRecognition || isRecording || isImproving || (Boolean(reviewDraft) || aiPreview !== null)}
          title={isRecording ? t("recordStopBeforeDictation") : ""}
        >
          {t(isDictating ? "dictationStop" : "dictationStart")}
        </button>

        <button
          type="button"
          className="record-btn record-btn-secondary"
          onClick={() => setDictationLang((l) => (l === "en-US" ? "he-IL" : "en-US"))}
          disabled={isSaving || isDictating || !canUseSpeechRecognition || isImproving || (Boolean(reviewDraft) || aiPreview !== null)}
          title={t("switchDictLang")}
        >
          {dictationLang === "he-IL" ? "עב → EN" : "EN → עב"}
        </button>
      </div>
      {!canUseSpeechRecognition && <p className="privacy-inline-notice">{t("dictationUnavailable")}</p>}

      <div className="transcription-block">
        <div className="transcription-header">
          <label htmlFor="record-source-text" className="details-label">{t('visitSourceText')}</label>
        </div>

        <textarea
          id="record-source-text"
          className="transcription-textarea"
          readOnly={isSaving || isImproving || (Boolean(reviewDraft) || aiPreview !== null)}
          value={transcription}
          placeholder={t("phTranscription")}
          dir="auto"
          onChange={(e) => setTranscription(e.target.value)}
        />

        {aiPreview !== null && (
          <div className="record-draft-review">
            <label className="details-label" htmlFor="record-ai-privacy-preview">{t('aiOutgoingPreview')}</label>
            <textarea id="record-ai-privacy-preview" dir="auto" className="transcription-textarea"
              value={aiPreview} onChange={(e) => setAiPreview(redactClinicalText(e.target.value, selectedPatient))} />
            <p>{t('aiOutgoingReview')}</p>
            <button type="button" className="record-footer-btn record-ai-btn"
              onClick={handleImprove} disabled={!aiPreview.trim()}>{t('aiSendReviewed')}</button>
            <button type="button" className="record-footer-btn record-clear-btn"
              onClick={() => setAiPreview(null)}>{t('aiCancelSend')}</button>
          </div>
        )}

        {reviewDraft && (
          <div className="record-draft-review">
            <label className="details-label" htmlFor="record-review-draft">
              {t(reviewDraft.kind === "ai" ? 'visitAiDraft' : 'visitLocalDraft')}
            </label>
            <textarea
              id="record-review-draft"
              dir="auto"
              className="transcription-textarea"
              value={reviewDraft.text}
              readOnly={isSaving}
              onChange={(e) => setReviewDraft((prev) => ({ ...prev, text: e.target.value, approved: false }))}
            />
            <p>{t('visitReviewInstruction')}</p>
            <label className="record-review-check">
              <input type="checkbox" checked={reviewDraft.approved}
                disabled={isSaving || !reviewDraft.text.trim()}
                onChange={(e) => setReviewDraft((prev) => ({ ...prev, approved: e.target.checked }))} />
              {t('visitReviewConfirm')}
            </label>
            <button type="button" className="record-footer-btn record-clear-btn"
              disabled={isSaving}
              onClick={() => { setReviewDraft(null); setStatusMessage(""); }}>
              {t('visitDiscardDraft')}
            </button>
          </div>
        )}

        <div className="record-footer-buttons">
          <button type="button" className="record-footer-btn record-save-btn" onClick={handleSave}
            disabled={aiPreview !== null || isSaving || isImproving || isRecording || isDictating || (reviewDraft && (!reviewDraft.approved || !reviewDraft.text.trim()))}>
            {t(isSaving ? 'visitSavingNote' : 'visitSaveNote')}
          </button>

          <button
            type="button"
            className="record-footer-btn record-ai-btn"
            onClick={handlePrepareAi}
            disabled={isSaving || !transcription.trim() || isImproving || isRecording || isDictating || (Boolean(reviewDraft) || aiPreview !== null)}
          >
            {t(isImproving ? "visitImproving" : "visitImproveAi")}
          </button>

          <button
            type="button"
            className="record-footer-btn record-clear-btn"
            onClick={handleClear}
            disabled={isSaving || saveFailed || (!transcription && !audioId) || isImproving || isRecording || isDictating || (Boolean(reviewDraft) || aiPreview !== null)}
          >
            {t('clear')}
          </button>
        </div>
      </div>

      <p className="privacy-inline-notice">{t('aiPrivacyNotice')} {t('dictationPrivacyNotice')}</p>

      {audioURL && (
        <div className="audio-preview">
          <audio controls preload="metadata" src={audioURL} />
        </div>
      )}

      {hasUnsavedDraft && <p className="privacy-inline-notice">{t(draftCache ? "visitSessionDraftNotice" : "visitUnsavedNotice")}</p>}
      <div className="record-status-line" role="status" aria-live="polite">{statusMessage}</div>
    </div>
  );
}
