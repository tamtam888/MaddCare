// src/pages/TreatmentPage.jsx
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLanguage } from "../i18n/LanguageContext";
import { useNavigate, useSearchParams } from "react-router-dom";
import RecordAudio from "../components/RecordAudio";
import "./TreatmentPage.css";

function getPatientKey(p) {
  return String(p?.idNumber || p?.id || "").trim();
}

function getPatientName(p) {
  const name = `${p?.firstName || ""} ${p?.lastName || ""}`.trim();
  return name || p?.fullName || "Unknown patient";
}

function getInitials(p) {
  const first = String(p?.firstName || "").trim();
  const last = String(p?.lastName || "").trim();
  const a = (first[0] || "?").toUpperCase();
  const b = (last[0] || "").toUpperCase();
  return `${a}${b}`.trim() || "?";
}

function getGenderClass(p) {
  const g = String(p?.gender || "").trim().toLowerCase();
  if (g === "female" || g === "f") return "female";
  if (g === "male" || g === "m") return "male";
  return "other";
}

export default function TreatmentPage({ patients = [], onSaveTranscription, onDraftStateChange, draftCache }) {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const { t } = useLanguage();
  const [search, setSearch] = useState("");
  const [hasUnsavedDraft, setHasUnsavedDraft] = useState(false);
  const handleDraftState = useCallback((dirty) => {
    setHasUnsavedDraft(dirty);
    onDraftStateChange?.(dirty);
  }, [onDraftStateChange]);

  const confirmLeave = () => !hasUnsavedDraft || window.confirm(t("visitUnsavedConfirm"));

  const patientId = String(params.get("patientId") || "").trim();
  const activePatient = useRef(null);
  useEffect(() => {
    activePatient.current = patientId;
    return () => { activePatient.current = null; };
  }, [patientId]);

  const selectedPatient = useMemo(() => {
    if (!patientId) return null;
    return (patients || []).find((p) => getPatientKey(p) === patientId) || null;
  }, [patients, patientId]);

  const filtered = useMemo(() => {
    const term = String(search || "").trim().toLowerCase();
    if (!term) return patients || [];
    return (patients || []).filter((p) => {
      const id = getPatientKey(p).toLowerCase();
      const name = getPatientName(p).toLowerCase();
      return id.includes(term) || name.includes(term);
    });
  }, [patients, search]);

  const openPatient = (p) => {
    const id = getPatientKey(p);
    if (!id) return;
    setParams({ patientId: id });
  };

  const clearPatient = () => {
    if (!confirmLeave()) return;
    setParams({});
  };

  const handleSave = async (payload) => {
    if (!patientId || String(payload?.patientId || "").trim() !== patientId ||
        typeof onSaveTranscription !== "function") return false;
    const saved = await onSaveTranscription(payload);
    if (saved !== true) return false;
    return true;
  };

  const handleSaved = () => {
    if (activePatient.current === patientId) navigate(`/patients/${encodeURIComponent(patientId)}`);
  };

  // ── No patient selected — show search list ────────────────────────────────
  if (!selectedPatient) {
    return (
      <div className="treatment-page">
        <div className="treatment-header-row">
          <div className="treatment-header-text">
            <h1 className="treatment-title">{t('treatmentSession')}</h1>
            <p className="treatment-subtitle">
              {t('treatmentSelectPatient')}
            </p>
          </div>
        </div>

        <div className="treatment-search-wrapper">
          <div className="treatment-search-icon" aria-hidden="true">🔍</div>
          <input
            className="treatment-search-input"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label={t('treatmentSearchPlaceholder')}
            placeholder={t('treatmentSearchPlaceholder')}
          />
        </div>

        <div className="treatment-list">
          {(filtered || []).map((p, index) => {
            const id = getPatientKey(p);
            const name = getPatientName(p);
            const initials = getInitials(p);
            const genderClass = getGenderClass(p);

            return (
              <div key={id || `${name}_${index}`} className="treatment-item">
                <div className="treatment-item-left">
                  <div className={`treatment-avatar treatment-avatar-${genderClass}`}>{initials}</div>

                  <div className="treatment-item-text">
                    <div className="treatment-item-name">{name}</div>
                    <div className="treatment-item-meta">{id ? <>{t('labelId')}: <bdi>{id}</bdi></> : t('noId')}</div>
                  </div>
                </div>

                <div className="treatment-item-right">
                  <button type="button" className="treatment-start-btn" disabled={!id} onClick={() => openPatient(p)}>
                    {t('startSession')}
                  </button>
                </div>
              </div>
            );
          })}

          {!filtered?.length ? (
            <div className="treatment-empty">
              {search
                ? t('noPatientMatch')
                : t('noPatientsYet')}
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  // ── Patient selected — show recording panel ───────────────────────────────
  const name = getPatientName(selectedPatient);

  return (
    <div className="treatment-page">
      <div className="treatment-header-row">
        <div className="treatment-header-text">
          <h1 className="treatment-title">{t('treatmentSession')}</h1>
          <p className="treatment-subtitle">
            {name}{patientId && <> · {t('labelId')}: <bdi>{patientId}</bdi></>}
          </p>
          <p className="treatment-hint">
            {t('treatmentHint')}
          </p>
        </div>

        <div className="treatment-header-actions">
          <button type="button" className="patients-toolbar-button" onClick={clearPatient}>
            {t('changePatient')}
          </button>

          <button
            type="button"
            className="patients-toolbar-button"
            onClick={() => { if (confirmLeave()) navigate(`/patients/${encodeURIComponent(patientId)}`); }}
          >
            {t('backToPatient')}
          </button>
        </div>
      </div>

      <RecordAudio key={JSON.stringify([patientId, selectedPatient.id ?? patientId])} selectedPatient={selectedPatient} onSaveTranscription={handleSave} onSaved={handleSaved} onDraftStateChange={handleDraftState} draftCache={draftCache} />
    </div>
  );
}
