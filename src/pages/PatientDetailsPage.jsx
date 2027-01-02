import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLanguage } from "../i18n/LanguageContext";
import { useNavigate, useParams } from "react-router-dom";
import "./PatientDetailsPage.css";

import CollapsibleBlock from "../components/patient/CollapsibleBlock";
import PatientSectionShortcuts from "../components/patient/PatientSectionShortcuts";
import InlineEditable from "../components/patient/InlineEditable";
import PatientHeader from "../components/patient/PatientHeader";

import AttachReports from "../components/AttachReports";
import CarePlanSection from "../components/CarePlanSection";
import PatientAppointments from "../components/PatientAppointments";
import PatientDocuments from "../components/PatientDocuments";
import PatientHistory from "../components/PatientHistory";

import AppointmentDrawer from "../appointments/AppointmentDrawer";
import { useAppointmentDrawer } from "../appointments/useAppointmentDrawer";
import { useAppointments } from "../appointments/useAppointments";

import { buildFullName, pickMedplumPatientId } from "../utils/patientUtils";
import { getLatestIntakeForPatient, getIntakeById } from "../lib/intakeService";
import { getAllTherapists, getLastTherapistsSyncError } from "../therapists/therapistsStore";
import { useAuthContext } from "../hooks/useAuthContext";
import { formatDateDMY } from '../utils/dateFormat';

const MEDIA_APP_BASE_URL =
  import.meta.env.VITE_MEDIA_APP_BASE_URL || "https://maddvideo.vercel.app";

function buildIntakeUrl(patientId, patientName, therapistId, activeIds = [], lang, discipline = '') {
  if (!patientId) return null;
  const id = String(patientId).trim();
  const params = new URLSearchParams();
  if (patientName) params.set("patientName", String(patientName).trim());
  params.set("mode", "intake");
  params.set("source", "medicalcare");
  if (lang) params.set("lang", lang);
  if (therapistId) params.set("tid", String(therapistId).trim());
  if (activeIds.length > 0) params.set("activePatients", activeIds.join(','));
  if (discipline) params.set("discipline", discipline);
  return `${MEDIA_APP_BASE_URL}/patients/${encodeURIComponent(id)}/intake/new?${params.toString()}`;
}

function buildVideoWorkflowUrl({ patientId, patientName, mode, therapistId, activeIds = [], lang }) {
  const id = String(patientId || "").trim();
  if (!id) return `${MEDIA_APP_BASE_URL}/patients`;
  const params = new URLSearchParams();
  params.set("patientId", id);
  if (patientName) params.set("patientName", String(patientName).trim());
  if (mode) params.set("mode", mode);
  params.set("source", "medicalcare");
  if (lang) params.set("lang", lang);
  if (therapistId) params.set("tid", String(therapistId).trim());
  if (activeIds.length > 0) params.set("activePatients", activeIds.join(','));
  return `${MEDIA_APP_BASE_URL}/patients/${encodeURIComponent(id)}?${params.toString()}`;
}

export default function PatientDetailsPage(props) {
  const { idNumber: idNumberParam = "" } = useParams();
  const { therapistId, isAdmin } = useAuthContext();

  // A route/account change starts a fresh detail session, including intake and history selection.
  return (
    <PatientDetailsSession
      key={JSON.stringify([idNumberParam, therapistId, isAdmin])}
      {...props}
      idNumberParam={idNumberParam}
      therapistId={therapistId}
      isAdmin={isAdmin}
    />
  );
}

function PatientDetailsSession({
  idNumberParam,
  therapistId,
  isAdmin,
  patients = [],
  onUpdatePatient,
  cloudSyncStatusFor,
  handleSelectPatient,
  handleDeleteReport,
  handleExportPatients,
  handleImportPatients,
  handleSaveReportEntry,
  handleSyncPatientToMedplum,
  handleSaveCarePlanEntry,
}) {
  const navigate = useNavigate();
  const { t, lang } = useLanguage();

  const currentPatient = useMemo(() => {
    const key = String(idNumberParam || "").trim();
    if (!key) return null;
    return patients.find((p) => String(p?.idNumber || "").trim() === key) || null;
  }, [patients, idNumberParam]);

  const [selectedHistoryIds, setSelectedHistoryIds] = useState(() => new Set());
  const [quickSectionOpen, setQuickSectionOpen] = useState({ history: false, carePlan: false, reports: false });
  const sectionHeaders = useRef({});
  const changeQuickSection = (section, open) => setQuickSectionOpen(previous => ({ ...previous, [section]: open }));
  const jumpToSection = section => {
    changeQuickSection(section, true);
    const header = sectionHeaders.current[section];
    if (header) {
      header.focus({ preventScroll: true });
      header.scrollIntoView({ block: "start" });
    }
  };
  const [therapists, setTherapists] = useState([]);
  const [therapistsSyncError, setTherapistsSyncError] = useState(null);
  const [latestIntake, setLatestIntake] = useState(null);
  const [intakeDetail, setIntakeDetail] = useState(null);
  const [showIntakeDetail, setShowIntakeDetail] = useState(false);
  const [intakeDetailLoading, setIntakeDetailLoading] = useState(false);

  useEffect(() => {
    getAllTherapists().then((list) => {
      setTherapists(list);
      setTherapistsSyncError(getLastTherapistsSyncError());
    });
  }, []);

  useEffect(() => {
    if (idNumberParam) handleSelectPatient?.(idNumberParam);
  }, [idNumberParam, handleSelectPatient]);

  const toggleHistorySelected = (entryId) => {
    const id = String(entryId || "");
    if (!id) return;
    setSelectedHistoryIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const clearSelectedHistory = () => setSelectedHistoryIds(new Set());

  const historyEntries = Array.isArray(currentPatient?.history) ? currentPatient.history : [];
  const selectedHistoryEntries = selectedHistoryIds.size
    ? historyEntries.filter(e => selectedHistoryIds.has(String(e?.id || "")))
    : [];

  const patchPatient = (patchOrUpdater) => {
    const id = currentPatient?.idNumber;
    if (id) return onUpdatePatient?.(id, patchOrUpdater);
  };

  const updateField = (field, value) => patchPatient({ [field]: value });

  const updateHistory = (mutate) => patchPatient(current => ({
    history: mutate(Array.isArray(current.history) ? current.history : []),
  }));

  const handleStartTreatment = () => {
    const pid = String(currentPatient?.idNumber || "").trim();
    if (!pid) return;
    navigate(`/treatment?patientId=${encodeURIComponent(pid)}`);
  };

  const handleClickSyncPatient = () => {
    const patientId = currentPatient?.idNumber;
    if (!patientId) return;
    if (typeof handleSyncPatientToMedplum === "function") {
      handleSyncPatientToMedplum(patientId);
    }
  };

  const handleExportClick = () => {
    if (typeof handleExportPatients === "function") handleExportPatients();
  };

  const medplumPatientId = useMemo(
    () => (currentPatient ? pickMedplumPatientId(currentPatient) : ""),
    [currentPatient]
  );

  const localPatientId = useMemo(
    () => String(currentPatient?.idNumber || currentPatient?.id || "").trim(),
    [currentPatient]
  );

  useEffect(() => {
    if (!localPatientId || !therapistId) return;
    let cancelled = false;
    getLatestIntakeForPatient(localPatientId, therapistId, isAdmin)
      .then((data) => { if (!cancelled) setLatestIntake(data); })
      .catch(() => { if (!cancelled) setLatestIntake(null); });
    return () => { cancelled = true; };
  }, [localPatientId, therapistId, isAdmin]);

  const handleViewIntake = useCallback(() => {
    if (showIntakeDetail) {
      setShowIntakeDetail(false);
      return;
    }
    if (intakeDetail) {
      setShowIntakeDetail(true);
      return;
    }
    if (!latestIntake?.id) return;
    setIntakeDetailLoading(true);
    getIntakeById(latestIntake.id, localPatientId, therapistId, isAdmin)
      .then((data) => {
        setIntakeDetail(data);
        setShowIntakeDetail(true);
      })
      .catch(() => {})
      .finally(() => setIntakeDetailLoading(false));
  }, [showIntakeDetail, intakeDetail, latestIntake, localPatientId, therapistId, isAdmin]);

  // All patient IDs visible to the current therapist -- sent to MaddVideo
  // so it can filter out patients deleted in MedicalCare.
  const activePatientIds = useMemo(
    () => patients.map((p) => String(p.idNumber || p.id || '')).filter(Boolean),
    [patients]
  );


  const handleStartIntake = () => {
    const discipline = currentPatient?.primaryCareDiscipline || '';
    const intakeUrl = buildIntakeUrl(localPatientId, patientFullName, therapistId, activePatientIds, lang, discipline);
    if (!intakeUrl) return;
    window.open(intakeUrl, "_blank", "noopener,noreferrer");
  };

  const handleOpenMedia = () => {
    if (!localPatientId) return;
    const url = buildVideoWorkflowUrl({
      patientId: localPatientId,
      patientName: patientFullName,
      therapistId,
      activeIds: activePatientIds,
      lang,
    });
    window.open(url, "_blank", "noopener,noreferrer");
  };

  const patientFullName = buildFullName(currentPatient) || "";

  const openVideoWorkflow = useCallback(
    (mode) => {
      const url = buildVideoWorkflowUrl({
        patientId: localPatientId,
        patientName: patientFullName,
        mode,
        therapistId,
        activeIds: activePatientIds,
        lang,
      });
      window.open(url, "_blank", "noopener,noreferrer");
    },
    [localPatientId, patientFullName, therapistId, activePatientIds, lang]
  );

  // ── Video consent ─────────────────────────────────────────────────────────────
  const videoConsentGiven = Boolean(currentPatient?.videoConsentGiven);
  const videoConsentDateFormatted = currentPatient?.videoConsentDate
    ? new Date(currentPatient.videoConsentDate).toLocaleDateString("en-GB")
    : null;
  const patientSyncStatus = cloudSyncStatusFor?.(currentPatient?.idNumber) ?? 'idle';

  const handleMarkVideoConsent = () => {
    patchPatient({
      videoConsentGiven: true,
      videoConsentDate: new Date().toISOString(),
    });
  };

  const handleRevokeVideoConsent = () => {
    if (!window.confirm(t('revokeConsentConfirm'))) return;
    patchPatient({
      videoConsentGiven: false,
      videoConsentDate: null,
    });
  };

  const { addAppointment, updateAppointment, deleteAppointment } = useAppointments();
  const apptDrawer = useAppointmentDrawer(currentPatient?.idNumber, {
    addAppointment,
    updateAppointment,
    deleteAppointment,
  });

  if (!currentPatient) {
    return (
      <div className="patient-details-page">
        <div className="patient-card">
          <h2 className="section-title">{t('patientProfile')}</h2>
          <div className="empty-state">{t('patientNotFound')}</div>
          <button
            type="button"
            className="patients-toolbar-button"
            onClick={() => navigate("/patients")}
          >
            {t('backToPatientsList')}
          </button>
        </div>
      </div>
    );
  }

  const historyCount = Array.isArray(currentPatient.history) ? currentPatient.history.length : 0;
  const selectedCount = selectedHistoryEntries.length;
  const historySubtitle = `${selectedCount} ${t("historySelectedCountLabel")} • ${historyCount} ${t("historyEntriesCountLabel")}`;
  const reportsUploadedCount = Array.isArray(currentPatient.reports) ? currentPatient.reports.length : 0;
  const reportsSubtitle = `${selectedCount} ${t("historySelectedCountLabel")} • ${reportsUploadedCount} ${t("reportsUploadedCountLabel")}`;

  const detailsSubtitleParts = [];
  if (String(currentPatient.phone || "").trim()) detailsSubtitleParts.push(t('labelPhone'));
  if (String(currentPatient.email || "").trim()) detailsSubtitleParts.push(t('labelEmail'));
  if (String(currentPatient.address || "").trim()) detailsSubtitleParts.push(t('labelAddress'));
  const detailsSubtitle = detailsSubtitleParts.length
    ? detailsSubtitleParts.join(" • ")
    : t('editContactDetails');

  const intakeSubtitle = latestIntake
    ? `${formatDateDMY(latestIntake.session_date)} · ${latestIntake.status === 'complete' ? t('intakeStatusComplete') : t('intakeStatusDraft')}`
    : t('noIntakeRecorded');

  return (
    <div className="patient-details-page">
      <PatientHeader
        patient={currentPatient}
        medplumPatientId={medplumPatientId || localPatientId}
        onStartTreatment={handleStartTreatment}
        onStartIntake={handleStartIntake}
        onOpenMedia={handleOpenMedia}
        onSyncPatient={handleClickSyncPatient}
        onExport={handleExportClick}
        onImportPatients={handleImportPatients}
        onClose={() => navigate("/patients")}
      />

      {patientSyncStatus !== 'idle' && (
        <p
          role={['error', 'local-error'].includes(patientSyncStatus) ? 'alert' : 'status'}
          className={`pd-sync-status pd-sync-status--${patientSyncStatus}`}
        >
          {patientSyncStatus === 'saving' && t('syncLocalSaving')}
          {patientSyncStatus === 'offline' && t('syncOffline')}
          {patientSyncStatus === 'local-error' && t('syncLocalFailed')}
          {patientSyncStatus === 'pending' && t('syncPending')}
          {patientSyncStatus === 'ok' && t('syncSaved')}
          {patientSyncStatus === 'error' && t('syncFailed')}
        </p>
      )}

      <PatientSectionShortcuts onOpenSection={jumpToSection} />

      <div className="patient-sections-stack">
        <CollapsibleBlock title={t('patientDetailsSection')} subtitle={detailsSubtitle} defaultOpen={false}>
          <div className="patient-details-top-row">
            <div className="details-row-inline">
              <span className="details-label">{t('labelPhone')}</span>
              <InlineEditable
                value={currentPatient.phone || ""}
                placeholder={t('phAddPhone')}
                inputType="tel"
                onChange={(val) => updateField("phone", val)}
                className="details-value"
              />
            </div>

            <div className="details-row-inline">
              <span className="details-label">{t('labelEmail')}</span>
              <InlineEditable
                value={currentPatient.email || ""}
                placeholder={t('phAddEmail')}
                onChange={(val) => updateField("email", val)}
                className="details-value"
              />
            </div>

            <div className="details-row-inline">
              <span className="details-label">{t('labelAddress')}</span>
              <InlineEditable
                value={currentPatient.address || ""}
                placeholder={t('phStreetCity')}
                onChange={(val) => updateField("address", val)}
                className="details-value"
              />
            </div>
          </div>

          <div className="status-row">
            <span className="details-label">{t('clinicalStatus')}</span>
            <select
              className="inline-input status-select"
              value={["Active", "Stable", "Disabled", "Not Active"].includes(currentPatient.clinicalStatus) ? currentPatient.clinicalStatus : "Not Active"}
              onChange={(e) => updateField("clinicalStatus", e.target.value)}
            >
              <option value="Active">{t('active')}</option>
              <option value="Not Active">{t('notActive')}</option>
              <option value="Stable">{t('stable')}</option>
              <option value="Disabled">{t('disabled')}</option>
            </select>
          </div>

          <div className="status-row">
            <span className="details-label">{t('labelCareDiscipline')}</span>
            <select
              className="inline-input status-select"
              value={currentPatient.primaryCareDiscipline || ""}
              onChange={(e) => updateField("primaryCareDiscipline", e.target.value)}
            >
              <option value="">{t('disciplineNotSet')}</option>
              <option value="physiotherapy">{t('disciplinePhysiotherapy')}</option>
              <option value="hydrotherapy">{t('disciplineHydrotherapy')}</option>
              <option value="combined">{t('disciplineCombined')}</option>
            </select>
          </div>

        </CollapsibleBlock>

        <CollapsibleBlock title={t('intakeSummaryTitle')} subtitle={intakeSubtitle} defaultOpen={false}>
          <div className="status-row">
            {latestIntake ? (
              <span className="intake-summary-meta">
                {formatDateDMY(latestIntake.session_date)}
                {" · "}
                <span className={`intake-status-badge intake-status-${latestIntake.status}`}>
                  {latestIntake.status === 'complete' ? t('intakeStatusComplete') : t('intakeStatusDraft')}
                </span>
                <button
                  type="button"
                  className="intake-view-btn"
                  onClick={handleViewIntake}
                  disabled={intakeDetailLoading}
                >
                  {intakeDetailLoading ? '…' : showIntakeDetail ? t('hideIntake') : t('viewIntake')}
                </button>
              </span>
            ) : (
              <span className="details-value-muted">{t('noIntakeRecorded')}</span>
            )}
          </div>

          {showIntakeDetail && intakeDetail && (
            <div className="intake-detail-panel">
              <div className="intake-detail-grid">
                <span className="intake-detail-label">{t('intakeSummaryTitle')}</span>
                <span className="intake-detail-value">{formatDateDMY(intakeDetail.session_date)}</span>

                <span className="intake-detail-label">{t('intakeDiscipline')}</span>
                <span className="intake-detail-value">
                  {intakeDetail.discipline === 'physiotherapy' ? t('disciplinePhysiotherapy')
                    : intakeDetail.discipline === 'hydrotherapy' ? t('disciplineHydrotherapy')
                    : intakeDetail.discipline === 'combined' ? t('disciplineCombined')
                    : intakeDetail.discipline || t('disciplineNotSet')}
                </span>

                {intakeDetail.therapist_id && (
                  <>
                    <span className="intake-detail-label">{t('intakeTherapist')}</span>
                    <span className="intake-detail-value">{intakeDetail.therapist_id}</span>
                  </>
                )}
              </div>

              {intakeDetail.intake_data?.answers && Object.keys(intakeDetail.intake_data.answers).length > 0 && (
                <div className="intake-detail-section">
                  <div className="intake-detail-section-title">{t('intakeAnswers')}</div>
                  <div className="intake-detail-answers">
                    {Object.entries(intakeDetail.intake_data.answers).map(([key, value]) => {
                      if (value === null || value === undefined || value === '') return null;
                      const displayValue = typeof value === 'boolean'
                        ? (value ? '✓' : '✗')
                        : Array.isArray(value)
                        ? value.join(', ')
                        : String(value);
                      return (
                        <div key={key} className="intake-answer-row">
                          <span className="intake-answer-key">{key.replace(/_/g, ' ')}</span>
                          <span className="intake-answer-value">{displayValue}</span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {intakeDetail.intake_data?.baseline && Object.keys(intakeDetail.intake_data.baseline).length > 0 && (
                <div className="intake-detail-section">
                  <div className="intake-detail-section-title">{t('intakeBaseline')}</div>
                  <div className="intake-detail-answers">
                    {Object.entries(intakeDetail.intake_data.baseline).map(([key, value]) => {
                      if (value === null || value === undefined || value === '') return null;
                      const displayValue = typeof value === 'boolean'
                        ? (value ? '✓' : '✗')
                        : Array.isArray(value)
                        ? value.join(', ')
                        : String(value);
                      return (
                        <div key={key} className="intake-answer-row">
                          <span className="intake-answer-key">{key.replace(/_/g, ' ')}</span>
                          <span className="intake-answer-value">{displayValue}</span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          )}
        </CollapsibleBlock>

        <CollapsibleBlock title={t('appointments')} subtitle={t('upcomingAndPast')} defaultOpen={false}>
          <div className="patients-page-header-actions">
            <button
              type="button"
              className="patients-toolbar-button"
              onClick={apptDrawer.openAdd}
            >
              <span>{t('addAppointment')}</span>
            </button>
          </div>

          {therapistsSyncError && (
            <p className="empty-state">{therapistsSyncError}</p>
          )}

          <PatientAppointments
            patient={currentPatient}
            patientFullName={buildFullName(currentPatient)}
            isAdmin={false}
            onOpenAppointment={apptDrawer.openEdit}
          />
        </CollapsibleBlock>

        <CollapsibleBlock title={t('treatmentSession')} subtitle={t('recordDictateImprove')} defaultOpen={false}>
          <div className="patients-page-header-actions">
            <button
              type="button"
              className="patients-toolbar-button"
              onClick={handleStartTreatment}
            >
              <span>{t('openTreatment')}</span>
            </button>
          </div>
        </CollapsibleBlock>

        <CollapsibleBlock title={t('videoSessions')} subtitle={t('videoSessionsSubtitle')} defaultOpen={false}>

          {/* Consent status */}
          {videoConsentGiven ? (
            <div className="patients-page-header-actions consent-status-row">
              <span className="privacy-inline-notice privacy-inline-notice--neutral">
                📹 {t('videoConsentGivenLabel')} · {videoConsentDateFormatted ?? t('dateNotRecorded')}
              </span>
              <button
                type="button"
                className="patients-toolbar-button"
                onClick={handleRevokeVideoConsent}
              >
                {t('revokeConsent')}
              </button>
            </div>
          ) : (
            <div className="consent-pending-block">
              <p className="privacy-inline-notice">
                {t('videoConsentRequired')}
              </p>
              <div className="patients-page-header-actions">
                <button
                  type="button"
                  className="patients-toolbar-button"
                  onClick={handleMarkVideoConsent}
                >
                  {t('markConsentGiven')}
                </button>
              </div>
            </div>
          )}

          {/* Video workflow buttons */}
          <div className="patients-page-header-actions">
            <button
              type="button"
              className="patients-toolbar-button"
              disabled={!videoConsentGiven}
              title={!videoConsentGiven ? t('videoConsentRequired') : undefined}
              onClick={() => openVideoWorkflow("intake")}
            >
              <span>{t('intakeVideo')}</span>
            </button>
            <button
              type="button"
              className="patients-toolbar-button"
              disabled={!videoConsentGiven}
              title={!videoConsentGiven ? t('videoConsentRequired') : undefined}
              onClick={() => openVideoWorkflow("progress")}
            >
              <span>{t('progressComparison')}</span>
            </button>
            <button
              type="button"
              className="patients-toolbar-button"
              disabled={!videoConsentGiven}
              title={!videoConsentGiven ? t('videoConsentRequired') : undefined}
              onClick={() => openVideoWorkflow("exercise")}
            >
              <span>{t('exerciseReview')}</span>
            </button>
          </div>
        </CollapsibleBlock>

        <CollapsibleBlock title={t('historyTitle')} subtitle={historySubtitle}
          open={quickSectionOpen.history} onOpenChange={open => changeQuickSection("history", open)}
          headerRef={node => { sectionHeaders.current.history = node; }}>
          <PatientHistory
            patient={currentPatient}
            history={currentPatient.history || []}
            onMutateHistory={updateHistory}
            selectedIds={selectedHistoryIds}
            onToggleSelected={toggleHistorySelected}
          />
        </CollapsibleBlock>

        <CollapsibleBlock title={t('carePlanTitle')} subtitle={t('goalsAndExercises')}
          open={quickSectionOpen.carePlan} onOpenChange={open => changeQuickSection("carePlan", open)}
          headerRef={node => { sectionHeaders.current.carePlan = node; }}>
          <CarePlanSection
            patient={currentPatient}
            onPatchPatient={patchPatient}
            onSaveCarePlanEntry={handleSaveCarePlanEntry}
          />
        </CollapsibleBlock>

        <CollapsibleBlock title={t('documentsTitle')} subtitle={t('documentsSubtitle')} defaultOpen={false}>
          <PatientDocuments patientKey={medplumPatientId} />
        </CollapsibleBlock>

        <CollapsibleBlock title={t('reportsTitle')} subtitle={reportsSubtitle}
          open={quickSectionOpen.reports} onOpenChange={open => changeQuickSection("reports", open)}
          headerRef={node => { sectionHeaders.current.reports = node; }}>
          <AttachReports
            patient={currentPatient}
            patientId={currentPatient.idNumber}
            existingReports={currentPatient.reports || []}
            onDeleteReport={handleDeleteReport}
            selectedEntries={selectedHistoryEntries}
            onClearSelected={clearSelectedHistory}
            totalHistoryCount={historyCount}
            medplumPatientId={medplumPatientId}
            onSaveReportEntry={(entry) => {
              const patientId = currentPatient?.idNumber;
              if (!patientId) return false;

              // Propagate the durable-save result to the report editor.
              if (typeof handleSaveReportEntry === "function") {
                return handleSaveReportEntry(patientId, entry);
              }

              return updateHistory(current => {
                const existingIndex = current.findIndex(
                  x => String(x?.id || "") === String(entry?.id || "")
                );
                return existingIndex >= 0
                  ? current.map((x, idx) => idx === existingIndex ? entry : x)
                  : [entry, ...current];
              });
            }}
          />
        </CollapsibleBlock>

      {isAdmin && (
        <CollapsibleBlock title={t('sharedAccess')} subtitle={t('sharedAccessSubtitle')} defaultOpen={false}>
          <div className="details-row-inline">
            <span className="details-label">{t('addTherapist')}</span>
            <select
              className="inline-input"
              defaultValue=""
              onChange={(e) => {
                const id = e.target.value;
                if (!id) return;
                patchPatient(patient => {
                  const current = Array.isArray(patient.allowedTherapists) ? patient.allowedTherapists : [];
                  return current.includes(id) ? {} : { allowedTherapists: [...current, id] };
                });
                e.target.value = "";
              }}
            >
              <option value="">{t('selectTherapist')}</option>
              {therapists
                .filter((therapist) => therapist.idNumber &&
                  therapist.idNumber !== currentPatient.therapistId &&
                  therapist.active !== false &&
                  ["therapist", "admin"].includes(therapist.role) &&
                  !(Array.isArray(currentPatient.allowedTherapists) && currentPatient.allowedTherapists.includes(therapist.idNumber)))
                .map((t) => (
                  <option key={t.idNumber} value={t.idNumber}>
                    {t.fullName} ({t.username})
                  </option>
                ))}
            </select>
          </div>
          <div className="therapist-list">
            {Array.isArray(currentPatient.allowedTherapists) &&
            currentPatient.allowedTherapists.length > 0 ? (
              currentPatient.allowedTherapists.map((tid) => {
                const sharedTherapist = therapists.find((x) => x.idNumber === tid);
                return (
                  <div key={tid} className="details-row-inline therapist-list-item">
                    <span className="details-value">
                      {sharedTherapist ? `${sharedTherapist.fullName} (${sharedTherapist.username})` : tid}
                    </span>
                    <button
                      type="button"
                      className="patients-toolbar-button"
                      onClick={() => {
                        patchPatient(patient => ({
                          allowedTherapists: (patient.allowedTherapists || []).filter(x => x !== tid),
                        }));
                      }}
                    >
                      {t('removeTherapist')}
                    </button>
                  </div>
                );
              })
            ) : (
              <p className="empty-state">{t('noAdditionalTherapists')}</p>
            )}
          </div>
        </CollapsibleBlock>
      )}
      </div>

      <AppointmentDrawer
        open={apptDrawer.open}
        mode={apptDrawer.mode}
        patients={patients}
        therapists={therapists}
        initialValues={apptDrawer.initialValues}
        onClose={apptDrawer.close}
        onSave={apptDrawer.save}
        onDelete={apptDrawer.remove}
        loading={apptDrawer.saving}
        currentTherapistId={therapistId}
      />
    </div>
  );
}

