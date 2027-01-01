import React, { useEffect, useMemo, useState } from "react";
import "./PatientHistory.css";
import { loadAudioBlob } from "../utils/audioStorage";
import { requirePatientMediaAccess } from "../utils/sharedPatientMediaAccess";
import { captureLocalMediaScope } from "../utils/localMediaScope";
import { formatDateDMY, toISODateInput, fromISODateInput } from "../utils/dateFormat";
import { capitalizeSentences } from "../utils/textFormatters";
import { useLanguage } from "../i18n/LanguageContext";

function normalizeEntries(history) {
  return Array.isArray(history) ? history : [];
}

function createEntry() {
  const id = crypto?.randomUUID?.() ?? `h_${Date.now()}_${Math.random().toString(16).slice(2)}`;

  return {
    id,
    type: "note",
    date: new Date().toISOString(),
    title: "",
    summary: "",
    audioUrl: "",
    audioData: null,
    audioId: "",
  };
}

function normalizeType(type) {
  const t = String(type || "").trim();
  if (!t) return "other";
  return t.toLowerCase();
}

function filterTypeKey(type) {
  const key = normalizeType(type);
  return key === "care plan" ? "careplan" : key;
}

function hasEntryId(entry) {
  return Boolean(String(entry?.id || "").trim());
}

function formatType(type) {
  const t = normalizeType(type);
  if (t === "transcription") return "Transcription";
  if (t === "session") return "Session";
  if (t === "note") return "Note";
  if (t === "careplan" || t === "care plan") return "Care plan";
  if (t === "report") return "Report";
  return "Other";
}

function getTypeClass(type) {
  const t = normalizeType(type);
  if (t === "transcription") return "history-type-pill transcription";
  if (t === "session") return "history-type-pill session";
  if (t === "note") return "history-type-pill note";
  if (t === "careplan" || t === "care plan") return "history-type-pill careplan";
  if (t === "report") return "history-type-pill report";
  return "history-type-pill other";
}

function normalizeText(s) {
  return String(s || "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

function timeBucket(dateValue, bucketMs = 2000) {
  const t = new Date(dateValue || 0).getTime();
  if (!Number.isFinite(t)) return 0;
  return Math.floor(t / bucketMs);
}

function entrySignature(entry) {
  const type = normalizeType(entry?.type);
  const title = normalizeText(entry?.title);
  const summary = normalizeText(entry?.summary);
  const audioId = String(entry?.audioId || "");
  const audioUrl = String(entry?.audioUrl || "");
  const audioData = String(entry?.audioData || "");
  const bucket = timeBucket(entry?.date, 2000);
  return `${type}|${bucket}|${title}|${summary}|${audioId}|${audioUrl}|${audioData}`;
}

function dedupeHistory(entries) {
  const arr = normalizeEntries(entries);
  const sorted = [...arr].sort((a, b) => new Date(b?.date || 0) - new Date(a?.date || 0));

  const seenById = new Set();
  const seenBySig = new Set();
  const result = [];

  for (const e of sorted) {
    if (!e) continue;

    const id = String(e.id || "");
    if (id) {
      // Different valid IDs can represent separate visits with identical text.
      if (seenById.has(id)) continue;
      seenById.add(id);
    } else {
      const sig = entrySignature(e);
      if (seenBySig.has(sig)) continue;
      seenBySig.add(sig);
    }

    result.push(e);
  }

  return result;
}

function IconPencil(props) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" {...props}>
      <path
        fill="currentColor"
        d="M3 17.25V21h3.75L17.81 9.94l-3.75-3.75L3 17.25Zm2.92 2.33H5v-.92l9.06-9.06.92.92L5.92 19.58ZM20.71 7.04a1.003 1.003 0 0 0 0-1.42L18.37 3.29a1.003 1.003 0 0 0-1.42 0L15.13 5.1l3.75 3.75 1.83-1.81Z"
      />
    </svg>
  );
}

function IconTrash(props) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden="true" {...props}>
      <path
        fill="currentColor"
        d="M9 3h6l1 2h4v2h-2v14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V7H4V5h4l1-2Zm-1 4v14h8V7H8Zm2 2h2v10h-2V9Zm4 0h2v10h-2V9Z"
      />
    </svg>
  );
}

function isPlayableUrl(value) {
  const s = String(value || "").trim();
  if (!s) return false;
  return s.startsWith("http://") || s.startsWith("https://") || s.startsWith("data:") || s.startsWith("blob:");
}

function asAudioIdMaybe(value) {
  const s = String(value || "").trim();
  if (!s) return "";
  if (isPlayableUrl(s)) return "";
  return s;
}

function PatientAudio({ audioId, patientKey, therapistId, directUrl }) {
  const [src, setSrc] = useState("");
  const [error, setError] = useState("");
  const { t } = useLanguage();

  useEffect(() => {
    let revokeUrl = "";
    let cancelled = false;

    async function run() {
      setError("");
      setSrc("");
      if (!audioId && !directUrl) return;

      try {
        const scope = captureLocalMediaScope();
        await requirePatientMediaAccess({idNumber:patientKey, therapistId});
        scope.assertCurrent();
        if (cancelled) return;
        if (directUrl) { setSrc(directUrl); return; }
        const blob = await loadAudioBlob(audioId, patientKey);
        scope.assertCurrent();
        if (cancelled) return;
        if (!blob) {
          setError(t('audioFileNotFound'));
          return;
        }
        const url = URL.createObjectURL(blob);
        revokeUrl = url;
        setSrc(url);
      } catch {
        if (!cancelled) setError(t('audioLoadFailed'));
      }
    }

    run();

    return () => {
      cancelled = true;
      if (revokeUrl) URL.revokeObjectURL(revokeUrl);
    };
  }, [audioId, patientKey, therapistId, directUrl, t]);

  if (error) return <div className="history-summary history-summary-audio-only">{error}</div>;
  if (!src) return null;

  return <audio controls preload="metadata" src={src} />;
}

export default function PatientHistory({ patient, history, onChangeHistory, onMutateHistory, selectedIds, onToggleSelected }) {
  const [filterType, setFilterType] = useState("all");
  const [searchText, setSearchText] = useState("");
  const [editingId, setEditingId] = useState(null);
  const [draft, setDraft] = useState(null);
  const [originalDraft, setOriginalDraft] = useState(null);
  const { t } = useLanguage();

  const allEntries = useMemo(() => {
    const source = history ?? patient?.history ?? [];
    return dedupeHistory(source);
  }, [history, patient?.history]);

  // Discard an edit only when its entry no longer exists.
  if (editingId && draft && !allEntries.some((entry) => entry?.id === editingId)) {
    setEditingId(null);
    setDraft(null);
    setOriginalDraft(null);
  }

  const filteredEntries = useMemo(() => {
    let entries = allEntries;

    if (filterType !== "all") {
      entries = entries.filter((entry) => filterTypeKey(entry?.type) === filterTypeKey(filterType));
    }

    const term = searchText.trim().toLowerCase();
    if (term) {
      entries = entries.filter((entry) => {
        const title = String(entry?.title || "").toLowerCase();
        const summary = String(entry?.summary || "").toLowerCase();
        return title.includes(term) || summary.includes(term);
      });
    }

    return [...entries].sort((a, b) => new Date(b?.date || 0) - new Date(a?.date || 0));
  }, [allEntries, filterType, searchText]);

  const emitChange = (mutate) => {
    if (typeof onMutateHistory === "function") {
      onMutateHistory(mutate);
    } else if (typeof onChangeHistory === "function") {
      // The sorted/deduplicated display must never replace raw stored history.
      onChangeHistory(mutate(normalizeEntries(history ?? patient?.history)));
    }
  };

  const handleAdd = () => {
    if (editingId !== null) return;
    // A newly added note must be reachable even when a search/type filter is active.
    setFilterType("all");
    setSearchText("");
    const entry = createEntry();
    emitChange(current => [entry, ...current]);
    setEditingId(entry.id);
    const initial = { ...entry, dateInput: toISODateInput(entry.date) };
    setDraft(initial);
    setOriginalDraft(initial);
  };

  const handleDelete = (entry) => {
    if (!hasEntryId(entry) || editingId !== null) return;
    const id = entry.id;
    if (!window.confirm(`${t('historyDeleteConfirm')}\n${entry.title || t('noTitle')} · ${formatDateDMY(entry.date)}`)) return;
    emitChange(current => current.filter(e => e?.id !== id));
    if (editingId === id) {
      setEditingId(null);
      setDraft(null);
      setOriginalDraft(null);
    }
  };

  const handleEdit = (entry) => {
    if (!hasEntryId(entry) || editingId !== null) return;
    setEditingId(entry.id);
    const initial = { ...entry, dateInput: toISODateInput(entry.date) };
    setDraft(initial);
    setOriginalDraft(initial);
  };

  const handleCancelEdit = () => {
    setEditingId(null);
    setDraft(null);
    setOriginalDraft(null);
  };

  const handleSaveEdit = () => {
    if (!draft || !editingId || !originalDraft) return;

    // Apply only fields actually edited. Keep a newer audio attachment,
    // original timestamp and other clinical metadata on the latest entry.
    const patch = {};
    for (const field of ["type", "dateInput", "title", "summary", "audioUrl", "audioId"]) {
      if (draft[field] === originalDraft[field]) continue;
      if (field === "dateInput") patch.date = fromISODateInput(draft.dateInput);
      else if (field === "type") patch.type = normalizeType(draft.type);
      else if (field === "title" || field === "summary") patch[field] = capitalizeSentences(draft[field] || "");
      else patch[field] = draft[field] || "";
    }
    if (Object.keys(patch).length) {
      emitChange(current => current.map(e => e?.id === editingId ? { ...e, ...patch } : e));
    }

    setEditingId(null);
    setDraft(null);
    setOriginalDraft(null);
  };

  const handleDraftChange = (key, value) => {
    setDraft((prev) => ({ ...(prev || {}), [key]: value }));
  };

  const handleDraftBlurCapitalize = (key) => {
    setDraft((prev) => {
      const next = { ...(prev || {}) };
      next[key] = capitalizeSentences(next[key] || "");
      return next;
    });
  };

  const isSelected = (entryId) => {
    if (!selectedIds || typeof selectedIds.has !== "function") return false;
    return selectedIds.has(String(entryId || ""));
  };

  const toggleSelected = (entryId) => {
    if (typeof onToggleSelected === "function") onToggleSelected(entryId);
  };

  return (
    <div className="patient-history-card">
      <div className="patient-history-header">
        <h3 className="patient-history-title">{t('patientHistoryTitle')}</h3>

        <div className="patient-history-filters">
          <select value={filterType} onChange={(e) => setFilterType(e.target.value)}
            aria-label={t('historyType')} disabled={editingId !== null} className="history-filter-select">
            <option value="all">{t('historyAllTypes')}</option>
            <option value="transcription">{t('historyTranscriptions')}</option>
            <option value="session">{t('historySessions')}</option>
            <option value="note">{t('historyNotes')}</option>
            <option value="careplan">{t('historyCarePlans')}</option>
            <option value="report">{t('historyReports')}</option>
          </select>

          <div className="history-search-wrapper">
            <span className="history-search-icon" aria-hidden="true">⌕</span>
            <input
              type="text"
              className="history-search-input"
              aria-label={t('historySearchPlaceholder')}
              disabled={editingId !== null}
              placeholder={t('historySearchPlaceholder')}
              value={searchText}
              onChange={(e) => setSearchText(e.target.value)}
            />
          </div>

          <button type="button" className="history-add-button" disabled={editingId !== null} onClick={handleAdd}>
            {t('historyAddEntry')}
          </button>
        </div>
      </div>

      {allEntries.length === 0 && (
        <div className="empty-history">
          <p className="history-empty-text">{t('historyEmpty')}</p>
        </div>
      )}

      {allEntries.length > 0 && filteredEntries.length === 0 && (
        <div className="empty-history">
          <p role="status" className="history-empty-text">{t('historyNoMatches')}</p>
          <button type="button" className="history-add-button"
            onClick={() => { setFilterType("all"); setSearchText(""); }}>{t('historyClearFilters')}</button>
        </div>
      )}

      <ul className="history-list">
        {filteredEntries.map((entry) => {
          const validId = hasEntryId(entry);
          const isEditing = validId && editingId === entry.id;

          const audioUrl = entry?.audioUrl || "";
          const audioData = entry?.audioData || "";
          const audioId = entry?.audioId || "";

          const directUrl = isPlayableUrl(audioUrl)
            ? String(audioUrl)
            : isPlayableUrl(audioData)
              ? String(audioData)
              : "";
          const effectiveAudioId = String(audioId || "").trim() || asAudioIdMaybe(audioData);

          const checked = isSelected(entry?.id);

          return (
            <li
              key={validId ? entry.id : entrySignature(entry)}
              className={`history-item ${normalizeType(entry?.type) === "transcription" ? "history-item-transcription" : ""}`}
            >
              <div className="history-item-top">
                <div className="history-meta-row">
                  <label className="history-selection-target">
                    <input
                      type="checkbox"
                      checked={validId && checked}
                      disabled={!validId}
                      onChange={() => { if (validId) toggleSelected(entry.id); }}
                      aria-label={t('selectVisit')}
                      className="history-select-circle"
                    />
                  </label>

                  <span className={getTypeClass(entry?.type)}>{({
                      transcription: t('historyTypeTranscription'),
                      session: t('historyTypeSession'),
                      note: t('historyTypeNote'),
                      careplan: t('historyTypeCarePlan'),
                      'care plan': t('historyTypeCarePlan'),
                      report: t('historyTypeReport'),
                    })[normalizeType(entry?.type)] || formatType(entry?.type)}</span>
                  <span className="history-meta-separator">•</span>
                  <span className="history-meta-date" dir="ltr">
                    {formatDateDMY(entry?.date)}
                  </span>
                </div>

                <div className="history-item-actions">
                  {!isEditing ? (
                    <>
                      <button
                        type="button"
                        className="history-icon-btn"
                        aria-label={t('editEntry')}
                        title={t('edit')}
                        disabled={!validId || editingId !== null}
                        onClick={() => handleEdit(entry)}
                      >
                        <IconPencil className="history-icon" />
                      </button>

                      <button
                        type="button"
                        className="history-icon-btn danger"
                        aria-label={t('deleteEntry')}
                        title={t('delete')}
                        disabled={!validId || editingId !== null}
                        onClick={() => handleDelete(entry)}
                      >
                        <IconTrash className="history-icon" />
                      </button>
                    </>
                  ) : (
                    <>
                      <button type="button" className="history-pill-btn primary" onClick={handleSaveEdit}>
                        {t('save')}
                      </button>
                      <button type="button" className="history-pill-btn" onClick={handleCancelEdit}>
                        {t('cancel')}
                      </button>
                    </>
                  )}
                </div>
              </div>

              {!isEditing ? (
                <>
                  <div className="history-title-line">{entry?.title || t('noTitle')}</div>
                  {!validId && <p className="history-empty-text">{t('historyMissingId')}</p>}

                  {entry?.summary && (
                    <div
                      className={`history-summary ${normalizeType(entry?.type) === "transcription" ? "history-summary-transcription" : ""}`}
                    >
                      {entry.summary}
                    </div>
                  )}

                  {directUrl ? (
                    <div className="history-audio">
                      <PatientAudio key={JSON.stringify([patient?.idNumber || patient?.id, directUrl])} directUrl={directUrl} patientKey={String(patient?.idNumber || patient?.id || "").trim()} therapistId={patient?.therapistId} />
                      {!entry?.summary && (
                        <div className="history-summary history-summary-audio-only">
                          {t('audioOnlyVisit')}
                        </div>
                      )}
                    </div>
                  ) : effectiveAudioId ? (
                    <div className="history-audio">
                      <PatientAudio key={JSON.stringify([patient?.idNumber || patient?.id, effectiveAudioId])} audioId={effectiveAudioId} patientKey={String(patient?.idNumber || patient?.id || "").trim()} therapistId={patient?.therapistId} />
                      {!entry?.summary && (
                        <div className="history-summary history-summary-audio-only">
                          {t('audioOnlyVisit')}
                        </div>
                      )}
                    </div>
                  ) : null}
                </>
              ) : (
                <div className="history-edit-form">
                  <div className="history-edit-row">
                    <label className="history-edit-label">{t('historyType')}</label>
                    <select
                      className="history-edit-input"
                      aria-label={t('historyType')}
                      value={filterTypeKey(draft?.type || "note")}
                      onChange={(e) => handleDraftChange("type", e.target.value)}
                    >
                      <option value="transcription">{t('historyTypeTranscription')}</option>
                      <option value="session">{t('historyTypeSession')}</option>
                      <option value="note">{t('historyTypeNote')}</option>
                      <option value="careplan">{t('historyTypeCarePlan')}</option>
                      <option value="report">{t('historyTypeReport')}</option>
                    </select>
                  </div>

                  <div className="history-edit-row">
                    <label className="history-edit-label">{t('historyDate')}</label>
                    <input
                      className="history-edit-input"
                      type="date"
                      aria-label={t('historyDate')}
                      value={draft?.dateInput || toISODateInput(new Date())}
                      onChange={(e) => handleDraftChange("dateInput", e.target.value)}
                    />
                  </div>

                  <div className="history-edit-row">
                    <label className="history-edit-label">{t('labelTitle')}</label>
                    <input
                      className="history-edit-input"
                      value={draft?.title || ""}
                      onChange={(e) => handleDraftChange("title", e.target.value)}
                      onBlur={() => handleDraftBlurCapitalize("title")}
                      aria-label={t('labelTitle')}
                      placeholder={t('labelTitle')}
                    />
                  </div>

                  <div className="history-edit-row">
                    <label className="history-edit-label">{t('historySummary')}</label>
                    <textarea
                      className="history-edit-textarea"
                      aria-label={t('historySummary')}
                      value={draft?.summary || ""}
                      onChange={(e) => handleDraftChange("summary", e.target.value)}
                      onBlur={() => handleDraftBlurCapitalize("summary")}
                      placeholder={t('historySummaryPlaceholder')}
                      rows={3}
                    />
                  </div>

                  <div className="history-edit-row">
                    <label className="history-edit-label">{t('historyAudioUrl')}</label>
                    <input
                      className="history-edit-input"
                      aria-label={t('historyAudioUrl')}
                      value={draft?.audioUrl || ""}
                      onChange={(e) => handleDraftChange("audioUrl", e.target.value)}
                      placeholder="https://..."
                    />
                  </div>

                  <div className="history-edit-row">
                    <label className="history-edit-label">{t('historyAudioId')}</label>
                    <input
                      className="history-edit-input"
                      aria-label={t('historyAudioId')}
                      value={draft?.audioId || ""}
                      onChange={(e) => handleDraftChange("audioId", e.target.value)}
                      placeholder="IndexedDB audio id"
                    />
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
