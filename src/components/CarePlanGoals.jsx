import React, { useMemo, useState } from "react";
import "./CarePlanGoals.css";
import { formatDateDMY, parseFlexibleDate, autoFormatDMY } from "../utils/dateFormat";
import { useLanguage } from "../i18n/LanguageContext";

function createId(prefix) {
  const id = globalThis.crypto?.randomUUID?.();
  return id ? `${prefix}_${id}` : `${prefix}_${Date.now()}`;
}

const emptyDraft = {
  title: "",
  status: "Planned",
  targetDateText: "",
  notes: "",
};

export default function CarePlanGoals({ value = [], onChange }) {
  const { t, lang } = useLanguage();
  const he = lang === "he";
  const [error, setError] = useState("");
  const [isOpen, setIsOpen] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [draft, setDraft] = useState(emptyDraft);

  const isEditing = editingId !== null;
  const statusLabels = { Planned: t("goalPlanned"), "In progress": t("goalInProgress"), Achieved: t("goalAchieved"), "On hold": t("goalOnHold") };
  const hasUniqueId = id => (typeof id === "string" && id.trim() !== "" || typeof id === "number" && Number.isFinite(id)) && (value || []).filter(x => x?.id === id).length === 1;

  const sorted = useMemo(() => {
    const arr = Array.isArray(value) ? value.filter(Boolean) : [];
    return [...arr].sort((a, b) =>
      String(a?.targetDate || "").localeCompare(String(b?.targetDate || ""))
    );
  }, [value]);

  function openAdd() {
    setError("");
    setEditingId(null);
    setDraft(emptyDraft);
    setIsOpen(true);
  }

  function openEdit(g) {
    if (!hasUniqueId(g.id)) return;
    setError("");
    setEditingId(g.id);
    setDraft({
      title: g.title || "",
      status: g.status || "Planned",
      targetDateText: g.targetDate ? formatDateDMY(g.targetDate) : "",
      notes: g.notes || "",
    });
    setIsOpen(true);
  }

  function close() {
    setError("");
    setIsOpen(false);
    setEditingId(null);
    setDraft(emptyDraft);
  }

  function remove(goal) {
    const id = goal.id;
    if (!hasUniqueId(id)) return;
    if (!window.confirm(he ? `למחוק את היעד ${goal.title}?` : `Delete goal ${goal.title}?`)) return;
    const next = (value || []).filter((x) => x?.id !== id);
    onChange(next);
  }

  function validate(d) {
    if (!String(d.title || "").trim()) return he ? "יש להזין כותרת ליעד." : "Goal title is required.";
    if (String(d.targetDateText || "").trim()) {
      const parsed = parseFlexibleDate(d.targetDateText);
      if (!parsed) return he ? "יש להזין תאריך יעד בתבנית DD/MM/YYYY." : "Target date must be DD/MM/YYYY.";
    }
    return null;
  }

  function save() {
    const err = validate(draft);
    if (err) {
      setError(err);
      return;
    }

    const tdText = String(draft.targetDateText || "").trim();
    const parsedDate = tdText ? parseFlexibleDate(tdText) : null;

    const payload = {
      title: String(draft.title || "").trim(),
      status: String(draft.status || "Planned"),
      targetDate: parsedDate ? parsedDate.toISOString() : undefined,
      notes: String(draft.notes || ""),
    };

    if (isEditing) {
      if (!hasUniqueId(editingId)) {
        setError(he ? "לא ניתן לזהות את היעד לעריכה." : "The goal can no longer be uniquely identified.");
        return;
      }
      const next = (value || []).map((x) =>
        x?.id === editingId ? { ...x, ...payload } : x
      );
      onChange(next);
      close();
      return;
    }

    onChange([
      ...(value || []),
      {
        id: createId("goal"),
        ...payload,
      },
    ]);
    close();
  }

  function handleTargetDateChange(e) {
    const formatted = autoFormatDMY(e.target.value);
    setDraft((d) => ({ ...d, targetDateText: formatted }));
  }

  return (
    <div className="careplan-goals">
      <div className="careplan-goals-header">
        <div className="careplan-goals-title">{t('therapyGoals')}</div>
        <button type="button" className="header-chip-btn" onClick={openAdd}>
          {"+ " + t('addGoal')}
        </button>
      </div>

      {sorted.length === 0 ? (
        <div className="careplan-goals-empty">{t('noGoalsYet')}</div>
      ) : (
        <div className="careplan-goals-list">
          {sorted.map((g, index) => {
            const td = g.targetDate ? formatDateDMY(g.targetDate) : "";
            const status = g.status || "Planned";

            return (
              <div className="careplan-goal-item" key={hasUniqueId(g.id) ? `id:${g.id}:${typeof g.id}` : `legacy:${index}`}>
                <div className="careplan-goal-main">
                  <div className="careplan-goal-title">{g.title}</div>

                  <div className="careplan-goal-meta">
                    <span className="careplan-goal-pill" data-status={status}>
                      {Object.hasOwn(statusLabels, status) ? statusLabels[status] : status}
                    </span>

                    <span className="careplan-goal-pill">
                      <strong>{t('goalTarget')}:</strong>{" "}
                      <bdi dir="ltr">{td || "—"}</bdi>
                    </span>
                  </div>

                  {g.notes ? (
                    <div className="careplan-goal-notes">{g.notes}</div>
                  ) : null}
                </div>

                <div className="careplan-goal-actions">
                  <button
                    type="button"
                    className="careplan-goal-btn"
                    disabled={!hasUniqueId(g.id)}
                    onClick={() => openEdit(g)}
                  >
                    {t('edit')}
                  </button>
                  <button
                    type="button"
                    className="careplan-goal-btn careplan-goal-danger"
                    disabled={!hasUniqueId(g.id)}
                    onClick={() => remove(g)}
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
        <div
          className="careplan-goals-modal-overlay"
          role="dialog"
          aria-modal="true"
          aria-label={isEditing ? t("editGoal") : t("addGoal")}
        >
          <div className="careplan-goals-modal">
            <div className="careplan-goals-modal-header">
              <div className="careplan-goals-modal-title">
                {isEditing ? t('editGoal') : t('addGoal')}
              </div>
              <button
                type="button"
                className="careplan-goals-modal-close"
                aria-label={t("close")}
                onClick={close}
              >
                ✕
              </button>
            </div>

            <div className="careplan-goals-form">
              <label className="careplan-goals-field">
                <span className="careplan-goals-label">{t('labelTitle') + ' *'}</span>
                <input
                  className="inline-input"
                  value={draft.title}
                  onChange={(e) =>
                    setDraft((d) => ({ ...d, title: e.target.value }))
                  }
                  placeholder={he ? "לדוגמה, שיפור סבולת בעלייה במדרגות" : "e.g. Improve stair climbing tolerance"}
                  aria-required="true"
                />
              </label>

              <label className="careplan-goals-field">
                <span className="careplan-goals-label">{t('labelStatus')}</span>
                <select
                  className="inline-input"
                  value={draft.status}
                  onChange={(e) =>
                    setDraft((d) => ({ ...d, status: e.target.value }))
                  }
                >
                  <option value="Planned">{t('goalPlanned')}</option>
                  <option value="In progress">{t('goalInProgress')}</option>
                  <option value="Achieved">{t('goalAchieved')}</option>
                  <option value="On hold">{t('goalOnHold')}</option>
                </select>
              </label>

              <label className="careplan-goals-field">
                <span className="careplan-goals-label">{t('goalTargetDate')}</span>
                <input
                  className="inline-input"
                  type="text"
                  inputMode="numeric"
                  dir="ltr"
                  placeholder="DD/MM/YYYY"
                  value={draft.targetDateText}
                  onChange={handleTargetDateChange}
                />
              </label>

              <label className="careplan-goals-field">
                <span className="careplan-goals-label">{t('goalNotes')}</span>
                <textarea
                  className="careplan-goals-textarea"
                  rows={3}
                  value={draft.notes}
                  onChange={(e) =>
                    setDraft((d) => ({ ...d, notes: e.target.value }))
                  }
                />
              </label>

              {error && <p role="alert" className="careplan-goals-error">{error}</p>}
              <div className="careplan-goals-actions-row">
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
