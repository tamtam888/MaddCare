import React, { useMemo, useState } from "react";
import "./CarePlanExercises.css";
import { formatDateDMY, fromISODateInput, toISODateInput } from "../utils/dateFormat";
import { useLanguage } from "../i18n/LanguageContext";

function toNumberOrUndefined(v) {
  const s = String(v ?? "").trim();
  if (!s) return undefined;
  const n = Number(s);
  return Number.isFinite(n) ? n : undefined;
}

function createId(prefix) {
  const id = globalThis.crypto?.randomUUID?.();
  return id ? `${prefix}_${id}` : `${prefix}_${Date.now()}`;
}

const emptyDraft = {
  name: "",
  instructions: "",
  frequency: "",
  sets: "",
  reps: "",
  durationMin: "",
  startDate: "",
  endDate: "",
};

export default function CarePlanExercises({ value = [], onChange }) {
  const { t, lang } = useLanguage();
  const he = lang === "he";
  const [error, setError] = useState("");
  const [original, setOriginal] = useState(null);
  const [isOpen, setIsOpen] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [draft, setDraft] = useState(emptyDraft);

  const isEditing = editingId !== null;
  const hasUniqueId = id => (typeof id === "string" && id.trim() !== "" || typeof id === "number" && Number.isFinite(id)) && (value || []).filter(x => x?.id === id).length === 1;
  const dateInput = value => formatDateDMY(value) ? toISODateInput(value) : "";

  const sorted = useMemo(() => {
    const arr = Array.isArray(value) ? value.filter(Boolean) : [];
    return [...arr].sort((a, b) => {
      const as = String(a?.startDate || "");
      const bs = String(b?.startDate || "");
      return as.localeCompare(bs);
    });
  }, [value]);

  function openAdd() {
    setError("");
    setOriginal(null);
    setEditingId(null);
    setDraft(emptyDraft);
    setIsOpen(true);
  }

  function openEdit(ex) {
    if (!hasUniqueId(ex.id)) return;
    setError("");
    setOriginal({ snapshot: JSON.stringify(ex), record: { ...ex } });
    setEditingId(ex.id);
    setDraft({
      name: ex.name || "",
      instructions: ex.instructions || "",
      frequency: ex.frequency || "",
      sets: ex.sets ?? "",
      reps: ex.reps ?? "",
      durationMin: ex.durationMin ?? "",
      startDate: dateInput(ex.startDate),
      endDate: dateInput(ex.endDate),
    });
    setIsOpen(true);
  }

  function close() {
    setError("");
    setOriginal(null);
    setIsOpen(false);
    setEditingId(null);
    setDraft(emptyDraft);
  }

  function remove(ex) {
    const id = ex.id;
    if (!hasUniqueId(id)) return;
    if (!window.confirm(he ? `למחוק את התרגיל ${ex.name}?` : `Delete exercise ${ex.name}?`)) return;
    const next = (value || []).filter((x) => x?.id !== id);
    onChange(next);
  }

  function validate(d) {
    if (!String(d.name || "").trim()) return he ? "יש להזין שם תרגיל." : "Exercise name is required.";
    if (!String(d.frequency || "").trim()) return he ? "יש להזין תדירות." : "Frequency is required.";
    for (const field of ["sets", "reps", "durationMin"]) {
      const raw = String(d[field] ?? "").trim();
      if (raw && (!Number.isFinite(Number(raw)) || Number(raw) < 0)) {
        return he ? "יש להזין ערכים מספריים שאינם שליליים." : "Enter non-negative numeric values.";
      }
    }
    if (d.startDate && d.endDate && d.endDate < d.startDate) {
      return he ? "תאריך הסיום אינו יכול להיות לפני תאריך ההתחלה." : "End date cannot precede start date.";
    }
    return null;
  }

  function save() {
    const err = validate(draft);
    if (err) {
      setError(err);
      return;
    }

    const savedDate = field => {
      if (original && draft[field] === dateInput(original.record[field])) return original.record[field];
      return draft[field] ? fromISODateInput(draft[field]) : undefined;
    };
    const payload = {
      name: String(draft.name || "").trim(),
      instructions: String(draft.instructions || ""),
      frequency: String(draft.frequency || "").trim(),
      sets: toNumberOrUndefined(draft.sets),
      reps: toNumberOrUndefined(draft.reps),
      durationMin: toNumberOrUndefined(draft.durationMin),
      startDate: savedDate("startDate"),
      endDate: savedDate("endDate"),
    };

    if (isEditing) {
      const current = (value || []).find(x => x?.id === editingId);
      if (!hasUniqueId(editingId) || JSON.stringify(current) !== original?.snapshot) {
        setError(he ? "התרגיל השתנה בזמן העריכה. השינויים לא נשמרו. פתחו אותו מחדש לבדיקה." : "The exercise changed while editing. Your changes were not saved. Reopen it to review.");
        return;
      }
      const next = (value || []).map((x) => (x?.id === editingId ? { ...x, ...payload } : x));
      onChange(next);
      close();
      return;
    }

    const next = [
      ...(value || []),
      {
        id: createId("ex"),
        ...payload,
      },
    ];

    onChange(next);
    close();
  }

  return (
    <div className="careplan-exercises">
      <div className="careplan-exercises-header">
        <div className="careplan-exercises-title">{t('exercises')}</div>
        <button type="button" className="header-chip-btn" onClick={openAdd}>
          {"+ " + t('addExercise')}
        </button>
      </div>

      {sorted.length === 0 ? (
        <div className="careplan-empty">{t('noExercisesYet')}</div>
      ) : (
        <div className="careplan-exercises-list">
          {sorted.map((ex, index) => {
            const start = ex.startDate ? formatDateDMY(ex.startDate) : "";
            const end = ex.endDate ? formatDateDMY(ex.endDate) : "";
            const range = start || end ? `${start || "—"} → ${end || "—"}` : "";

            return (
              <div className="careplan-exercise-item" key={hasUniqueId(ex.id) ? `id:${ex.id}:${typeof ex.id}` : `legacy:${index}`}>
                <div className="careplan-exercise-main">
                  <div className="careplan-exercise-name">{ex.name}</div>

                  <div className="careplan-exercise-meta">
                    <span className="careplan-pill">{ex.frequency}</span>
                    {typeof ex.sets === "number" && <span className="careplan-pill">{t('exerciseSets') + ': ' + ex.sets}</span>}
                    {typeof ex.reps === "number" && <span className="careplan-pill">{t('exerciseReps') + ': ' + ex.reps}</span>}
                    {typeof ex.durationMin === "number" && (
                      <span className="careplan-pill">{t('exerciseDuration') + ': ' + ex.durationMin + (he ? ' דקות' : ' min')}</span>
                    )}
                    {range && (
                      <span className="careplan-pill">
                        <bdi dir="ltr">{range}</bdi>
                      </span>
                    )}
                  </div>

                  {ex.instructions ? <div className="careplan-exercise-instructions">{ex.instructions}</div> : null}
                </div>

                <div className="careplan-exercise-actions">
                  <button type="button" className="careplan-action-btn" disabled={!hasUniqueId(ex.id)} onClick={() => openEdit(ex)}>
                    {t('edit')}
                  </button>
                  <button
                    type="button"
                    className="careplan-action-btn careplan-action-danger"
                    disabled={!hasUniqueId(ex.id)}
                    onClick={() => remove(ex)}
                  >
                    {t('delete')}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {isOpen ? (
        <div className="careplan-modal-overlay" role="dialog" aria-modal="true" aria-label={isEditing ? t("editExercise") : t("addExercise")}>
          <div className="careplan-modal">
            <div className="careplan-modal-header">
              <div className="careplan-modal-title">{isEditing ? t('editExercise') : t('addExercise')}</div>
              <button type="button" className="careplan-modal-close" aria-label={t("close")} onClick={close}>
                ✕
              </button>
            </div>

            <div className="careplan-form">
              <label className="careplan-field">
                <span className="careplan-label">{t('labelName') + ' *'}</span>
                <input
                  className="inline-input"
                  value={draft.name}
                  onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
                  placeholder={t('exerciseNamePlaceholder')}
                  aria-required="true"
                />
              </label>

              <label className="careplan-field">
                <span className="careplan-label">{t('labelFrequency') + ' *'}</span>
                <input
                  className="inline-input"
                  value={draft.frequency}
                  onChange={(e) => setDraft((d) => ({ ...d, frequency: e.target.value }))}
                  placeholder={he ? "לדוגמה, 3 פעמים בשבוע" : "e.g. 3x/week"}
                  aria-required="true"
                />
              </label>

              <label className="careplan-field">
                <span className="careplan-label">{t('labelInstructions')}</span>
                <textarea
                  className="careplan-textarea"
                  value={draft.instructions}
                  onChange={(e) => setDraft((d) => ({ ...d, instructions: e.target.value }))}
                  rows={4}
                  placeholder={t('exerciseInstructionsPlaceholder')}
                />
              </label>

              <div className="careplan-grid-3">
                <label className="careplan-field">
                  <span className="careplan-label">{t('exerciseSets')}</span>
                  <input
                    className="inline-input"
                    inputMode="numeric"
                    value={draft.sets}
                    onChange={(e) => setDraft((d) => ({ ...d, sets: e.target.value }))}
                    placeholder="3"
                    dir="ltr"
                  />
                </label>

                <label className="careplan-field">
                  <span className="careplan-label">{t('exerciseReps')}</span>
                  <input
                    className="inline-input"
                    inputMode="numeric"
                    value={draft.reps}
                    onChange={(e) => setDraft((d) => ({ ...d, reps: e.target.value }))}
                    placeholder="10"
                    dir="ltr"
                  />
                </label>

                <label className="careplan-field">
                  <span className="careplan-label">{t('exerciseDuration') + (he ? ' (דקות)' : ' (minutes)')}</span>
                  <input
                    className="inline-input"
                    inputMode="decimal"
                    value={draft.durationMin}
                    onChange={(e) => setDraft((d) => ({ ...d, durationMin: e.target.value }))}
                    placeholder="20"
                    dir="ltr"
                  />
                </label>
              </div>

              <div className="careplan-grid-2">
                <label className="careplan-field">
                  <span className="careplan-label">{t('exerciseStartDate')}</span>
                  <input
                    className="inline-input"
                    type="date"
                    value={draft.startDate}
                    onChange={(e) => setDraft((d) => ({ ...d, startDate: e.target.value }))}
                  />
                </label>

                <label className="careplan-field">
                  <span className="careplan-label">{t('exerciseEndDate')}</span>
                  <input
                    className="inline-input"
                    type="date"
                    value={draft.endDate}
                    onChange={(e) => setDraft((d) => ({ ...d, endDate: e.target.value }))}
                  />
                </label>
              </div>

              {error && <p role="alert" className="careplan-exercise-error">{error}</p>}
              <div className="careplan-form-actions">
                <button type="button" className="header-chip-btn" onClick={close}>
                  {t('cancel')}
                </button>
                <button type="button" className="header-chip-btn" onClick={save}>
                  {isEditing ? t('saveChanges') : t('add')}
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
