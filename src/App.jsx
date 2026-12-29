import { lazy, Suspense, useState, useEffect, useCallback } from "react";
import { Routes, Route, Navigate, useLocation } from "react-router-dom";
import { get, set } from "idb-keyval";
import { usePatients } from "./hooks/usePatients";
import { useLocalBackupFolder } from "./hooks/useLocalBackupFolder.js";
import { LanguageProvider, useLanguage } from "./i18n/LanguageContext";

import PrivacyGate from "./components/PrivacyGate";
import InviteAcceptancePage from "./pages/InviteAcceptancePage";
import { isInvitePath, isInviteProofPath, isRoleSignoutPath, inviteAcceptanceEnabled, inviteProofEnabled, roleSignoutEnabled } from "./lib/pilotInviteAcceptance";
import PilotAccessGate from "./components/PilotAccessGate";
import { isPilotLoggedIn, currentPilotIdentity, currentPilotIdentityEpoch, syntheticAuth, signOutPilot } from "./lib/pilotSession";

import { medplum } from "./medplumClient";
import Sidebar from "./components/Sidebar";
import { createVisitDraftCache } from "./utils/visitDraftCache.js";
import { getCurrentIdentity, patientJournalKey } from "./utils/patientIdentity.js";
import { useTrialStatus } from "./hooks/useTrialStatus";
import TrialExpired from "./components/TrialExpired";
import "./App.css";

// Load route modules only when needed, retaining all existing routes and props.
const DashboardPage = lazy(() => import("./pages/DashboardPage"));
const PatientsPage = lazy(() => import("./pages/PatientsPage"));
const PatientDetailsPage = lazy(() => import("./pages/PatientDetailsPage"));
const CarePlansPage = lazy(() => import("./pages/CarePlansPage"));
const CalendarTreatmentsPage = lazy(() => import("./pages/CalendarTreatmentsPage"));
const LoginPage = lazy(() => import("./pages/LoginPage"));
const UsersPage = lazy(() => import("./pages/UsersPage"));
const TreatmentPage = lazy(() => import("./pages/TreatmentPage"));
const MediaPage = lazy(() => import("./pages/MediaPage"));
const SettingsPage = lazy(() => import("./pages/SettingsPage"));

const THERAPISTS_KEY = "mc_therapists_v1";
const PRIVACY_KEY = "mc_privacy_confidentiality_accepted_v1";

function isPrivacyAccepted() {
  try {
    return localStorage.getItem(PRIVACY_KEY) === "1";
  } catch {
    return false;
  }
}

const isLoggedIn = isPilotLoggedIn;

function normalizeString(v) {
  return String(v ?? "").trim();
}

function digitsOnly(v) {
  return normalizeString(v).replace(/\D/g, "");
}

function pickTherapistName(t) {
  const fullName = normalizeString(t?.fullName);
  if (fullName) return fullName;
  const name = normalizeString(t?.name);
  if (name) return name;
  const first = normalizeString(t?.firstName);
  const last = normalizeString(t?.lastName);
  return `${first} ${last}`.trim();
}

function buildPractitioner(t) {
  const idNumber = digitsOnly(t?.idNumber || t?.id);
  const nameText = pickTherapistName(t);

  const telecom = [];
  const phone = normalizeString(t?.phone);
  const email = normalizeString(t?.email);
  if (phone) telecom.push({ system: "phone", value: phone, use: "work" });
  if (email) telecom.push({ system: "email", value: email, use: "work" });

  return {
    resourceType: "Practitioner",
    active: Boolean(t?.active ?? true),
    identifier: idNumber ? [{ system: "urn:medicalcare:therapist-id-number", value: idNumber }] : [],
    name: nameText ? [{ text: nameText }] : undefined,
    telecom: telecom.length ? telecom : undefined,
  };
}

async function findPractitionerIdByIdentifier(idNumber) {
  const idDigits = digitsOnly(idNumber);
  if (!idDigits) return "";
  const res = await medplum.search("Practitioner", {
    identifier: `urn:medicalcare:therapist-id-number|${idDigits}`,
    _count: "1",
  });
  return normalizeString(res?.entry?.[0]?.resource?.id);
}

async function readTherapistsIdb() {
  const raw = await get(THERAPISTS_KEY);
  return Array.isArray(raw) ? raw.filter(Boolean) : [];
}

async function writeTherapistsIdb(items) {
  await set(THERAPISTS_KEY, Array.isArray(items) ? items.filter(Boolean) : []);
}

function SimplePage({ title, text }) {
  return (
    <div className="page-placeholder">
      <h1 className="page-placeholder-title">{title}</h1>
      <p className="page-placeholder-text">{text}</p>
    </div>
  );
}

function PatientStorageNotice({ status, backupStatus, quarantinedCount = 0 }) {
  const { lang } = useLanguage();
  if (status !== "error" && backupStatus !== "error" && quarantinedCount === 0) return null;
  return (
    <div role="alert" className="trial-warning-banner">
      {status === "error"
        ? (lang === "he"
          ? "לא ניתן לאמת שמירה מקומית. השינויים האחרונים עלולים שלא להישמר לאחר סגירה. יש לייצא גיבוי לפני יציאה."
          : "Local saving could not be verified. Recent changes may be lost on closing. Export a backup before leaving.")
        : backupStatus === "error"
          ? (lang === "he"
            ? "הגיבוי היומי לא הושלם. אין להסתמך עליו עד שהשמירה תאומת."
            : "Daily backup did not complete. Do not rely on it until saving is verified.")
          : (lang === "he"
            ? `${quarantinedCount} רשומות לא אומתו בענן. הן הופרדו מהרשימה הפעילה ונשמרו לשחזור מקומי בלבד. יש לבדוק לפני המשך טיפול.`
            : `${quarantinedCount} records could not be verified in the cloud. They are held for local recovery, outside the active list. Review before continuing care.`)}
    </div>
  );
}

function SecureScopeNotice() {
  const { lang, t, setLang } = useLanguage();
  return <div className="app-loading" role="status">
    <p>{lang === "he" ? "ממתינים לאימות הגישה לרשומות בענן. מידע מקומי לא יוצג לפני אימות." : "Waiting to verify cloud record access. Local records will not be displayed before verification."}</p>
    <button type="button" onClick={() => setLang(lang === "he" ? "en" : "he")}>{lang === "he" ? "English" : "עברית"}</button>
    <button type="button" onClick={() => { void signOutPilot().catch(() => {}).finally(() => window.location.replace("/login")); }}>{t("signOut")}</button>
  </div>;
}

// Stable route wrapper: saving a record must not remount the settings page.
function RequireAuth({ element, storageStatus }) {
  if (!isLoggedIn()) return <Navigate to="/login" replace />;
  if (storageStatus === "loading") {
    return <div className="app-loading" role="status">Loading saved patients...</div>;
  }
  return element;
}

function ClinicalApp() {
  const location = useLocation();
  const loggedIn = isLoggedIn();
  const [privacyAccepted, setPrivacyAccepted] = useState(() => isPrivacyAccepted());
  const [hasUnsavedTreatment, setHasUnsavedTreatment] = useState(false);
  // The recovery cache belongs to this mounted clinical app and verified session.
  const [visitDraftCache] = useState(() => createVisitDraftCache(() => {
    const scope = isPilotLoggedIn() && patientJournalKey(getCurrentIdentity());
    return scope ? JSON.stringify([scope, currentPilotIdentityEpoch()]) : null;
  }));
  useEffect(() => {
    if (!loggedIn) visitDraftCache.clear();
  }, [loggedIn, visitDraftCache]);

  const patientsState = usePatients();
  const { patients } = patientsState;

  const [medplumProfile, setMedplumProfile] = useState(null);
  const [authReady, setAuthReady] = useState(false);
  const folderBackup = useLocalBackupFolder({
    enabled: loggedIn && authReady && patientsState.cloudAccessReady,
    readDailyBackup: patientsState.readDailyBackup,
  });

  const { isExpired: trialExpired, daysLeft: trialDaysLeft } = useTrialStatus();

  useEffect(() => {
    let cancelled = false;

    async function initAuth() {
      try {
        const params = new URLSearchParams(window.location.search);
        const code = params.get("code");

        if (code) {
          await medplum.processCode(code);
          const cleanUrl = window.location.origin + window.location.pathname;
          window.history.replaceState({}, "", cleanUrl);
        }

        if (!medplum.isAuthenticated()) {
          if (!cancelled) setMedplumProfile(null);
          return;
        }

        try {
          const profile = medplum.getProfile();
          if (!cancelled) setMedplumProfile(profile || { ok: true });
        } catch {
          if (!cancelled) setMedplumProfile({ ok: true });
        }
      } catch (error) {
        if (import.meta.env.DEV) console.error("Medplum auth init failed:", error);
        if (!cancelled) setMedplumProfile(null);
      } finally {
        if (!cancelled) setAuthReady(true);
      }
    }

    initAuth();

    return () => {
      cancelled = true;
    };
  }, []);

  const handleConnectMedplum = async () => {
    if (!syntheticAuth && !currentPilotIdentity()?.medplumBinding) {
      alert(document.documentElement.lang === "he"
        ? "טרם אומת שיוך החשבון ל-Medplum. השמירה המקומית זמינה. יש לפנות למנהל המערכת."
        : "The Medplum account link has not been verified. Local saving remains available. Contact your administrator.");
      return;
    }
    try {
      if (medplum.isAuthenticated()) {
        const confirmDisconnect = window.confirm("Are you sure you want to disconnect from Medplum?");
        if (confirmDisconnect) {
          await medplum.signOut();
          setMedplumProfile(null);
        }
      } else {
        await medplum.signInWithRedirect();
      }
    } catch (error) {
      if (import.meta.env.DEV) console.error("Connect/disconnect failed:", error);
      alert("Failed to connect to Medplum. Please try again.");
    }
  };

  const handleSyncAllTherapistsToMedplum = useCallback(async (maybeItems) => {
    if (!medplum.isAuthenticated()) {
      throw new Error("Not connected to Medplum.");
    }

    const list = Array.isArray(maybeItems) && maybeItems.length ? maybeItems : await readTherapistsIdb();
    if (!list.length) return;

    const next = list.map((x) => ({ ...x }));

    for (let i = 0; i < next.length; i++) {
      const t = next[i];
      const idNumber = digitsOnly(t?.idNumber || t?.id);
      if (!idNumber) continue;

      const resource = buildPractitioner({ ...t, idNumber });
      const existingId = normalizeString(t?.remoteId) || (await findPractitionerIdByIdentifier(idNumber));

      const saved = existingId
        ? await medplum.updateResource({ ...resource, id: existingId })
        : await medplum.createResource(resource);

      next[i] = { ...t, remoteId: saved?.id || existingId || null };
    }

    await writeTherapistsIdb(next);
  }, []);

  const handleSaveTranscriptionFromTreatment = useCallback(
    (payload) => {
      const patientId = String(payload?.patientId || "").trim();
      const text = String(payload?.text || "").trim();
      const audioId = payload?.audioId ?? null;
      if (!patientId) return false;
      return patientsState.handleSaveTranscription(patientId, text, audioId, payload?.entryId, payload?.protectExisting === true);
    },
    [patientsState]
  );

  // Show Medplum UI only when VITE_SHOW_MEDPLUM_UI is explicitly set to "true".
  // Defaults to hidden — pilot/preview deployments are clean without Vercel env config.
  const showMedplumUI = import.meta.env.VITE_SHOW_MEDPLUM_UI === "true";

  if (!authReady) {
    return <div className="app-loading">Loading MedicalCare...</div>;
  }

  const isLoginRoute = location.pathname === "/login";
  if (!syntheticAuth && !patientsState.cloudAccessReady && !isLoginRoute) {
    return <LanguageProvider><SecureScopeNotice /></LanguageProvider>;
  }

  return (
    <LanguageProvider>
    {trialExpired && <TrialExpired />}
    <div className="app-shell">
      {loggedIn && !isLoginRoute ? <Sidebar hasUnsavedTreatment={hasUnsavedTreatment} /> : null}

      <div className="app-main-area">
        {loggedIn && !isLoginRoute && <PatientStorageNotice status={patientsState.localStorageStatus} backupStatus={patientsState.dailyBackupStatus} quarantinedCount={patientsState.quarantinedCount} />}
        {loggedIn && !isLoginRoute && trialDaysLeft !== null && trialDaysLeft <= 7 && !trialExpired ? (
          <div className="trial-warning-banner">
            ⏳ Trial: {trialDaysLeft} day{trialDaysLeft !== 1 ? "s" : ""} left — contact us to continue your subscription.
          </div>
        ) : null}

        {loggedIn && !isLoginRoute ? (
          <header className="app-header">
            <div className="app-header-right">
              <button type="button" className="header-icon-button" title="Settings">
                ⚙️
              </button>

              {showMedplumUI && (
                <button type="button" className="primary-button medplum-header-button" onClick={handleConnectMedplum}>
                  {medplumProfile ? "Medplum: Connected" : "Connect to Medplum"}
                </button>
              )}
            </div>
          </header>
        ) : null}

        <main className="app-main">
          <Suspense fallback={<div className="app-loading" role="status">Loading...</div>}>
          <Routes>
            <Route path="/" element={<Navigate to={loggedIn ? "/dashboard" : "/login"} replace />} />

            <Route
              path="/login"
              element={
                loggedIn
                  ? <Navigate to="/dashboard" replace />
                  : privacyAccepted
                    ? <LoginPage />
                    : <PrivacyGate onAccept={() => setPrivacyAccepted(true)} />
              }
            />

            <Route path="/dashboard" element={<RequireAuth storageStatus={patientsState.localStorageStatus} element={<DashboardPage patients={patients} />} />} />

            <Route
              path="/users"
              element={
                <RequireAuth storageStatus={patientsState.localStorageStatus}
                  element={syntheticAuth || currentPilotIdentity()?.isAdmin
                    ? <UsersPage handleSyncAllTherapistsToMedplum={handleSyncAllTherapistsToMedplum} />
                    : <Navigate to="/dashboard" replace />}
                />
              }
            />

            <Route
              path="/patients"
              element={
                <RequireAuth storageStatus={patientsState.localStorageStatus}
                  element={
                    <PatientsPage
                      patients={patientsState.patients}
                      onAddPatient={patientsState.handleAddPatient}
                      onUpdatePatient={patientsState.handleUpdatePatient}
                      onDeletePatient={patientsState.handleDeletePatient}
                      onImportPatients={patientsState.handleImportPatients}
                      onExportPatients={patientsState.handleExportPatients}
                      onSelectPatient={patientsState.handleSelectPatient}
                      handleSyncAllToMedplum={patientsState.handleSyncAllToMedplum}
                    />
                  }
                />
              }
            />

            <Route
              path="/patients/:idNumber"
              element={
                <RequireAuth storageStatus={patientsState.localStorageStatus}
                  element={
                    <PatientDetailsPage
                      patients={patientsState.patients}
                      selectedPatient={patientsState.selectedPatient}
                      selectedPatientFullName={patientsState.selectedPatientFullName}
                      handleSelectPatient={patientsState.handleSelectPatient}
                      handleAddReport={patientsState.handleAddReport}
                      handleDeleteReport={patientsState.handleDeleteReport}
                      handleSaveTranscription={patientsState.handleSaveTranscription}
                      handleEditPatient={patientsState.handleEditPatient}
                      onUpdatePatient={patientsState.handleUpdatePatientInline}
                      cloudSyncStatusFor={patientsState.cloudSyncStatusFor}
                      handleExportPatients={patientsState.handleExportPatients}
                      handleImportPatients={patientsState.handleImportPatients}
                      handleSaveReportEntry={patientsState.handleSaveReportEntry}
                      handleSyncPatientToMedplum={patientsState.handleSyncPatientToMedplum}
                      handleSaveCarePlanEntry={patientsState.handleSaveCarePlanEntry}
                    />
                  }
                />
              }
            />

            <Route
              path="/treatment"
              element={
                <RequireAuth storageStatus={patientsState.localStorageStatus}
                  element={
                    <TreatmentPage
                      patients={patientsState.patients}
                      onSaveTranscription={handleSaveTranscriptionFromTreatment}
                      onDraftStateChange={setHasUnsavedTreatment}
                      draftCache={visitDraftCache}
                    />
                  }
                />
              }
            />

            <Route
              path="/media"
              element={
                <RequireAuth storageStatus={patientsState.localStorageStatus}
                  element={
                    <MediaPage selectedPatient={patientsState.selectedPatient} patients={patientsState.patients} />
                  }
                />
              }
            />

            <Route
              path="/data/care-plan"
              element={
                <RequireAuth storageStatus={patientsState.localStorageStatus}
                  element={
                    <CarePlansPage
                      patients={patientsState.patients}
                      onUpdatePatient={patientsState.handleUpdatePatientInline}
                    />
                  }
                />
              }
            />

            <Route
              path="/data/appointment"
              element={
                <RequireAuth storageStatus={patientsState.localStorageStatus}
                  element={
                    <CalendarTreatmentsPage
                      medplumProfile={medplumProfile}
                      patients={patientsState.patients}
                    />
                  }
                />
              }
            />

            <Route
              path="/settings"
              element={<RequireAuth storageStatus={patientsState.localStorageStatus} element={<SettingsPage
                readDailyBackup={patientsState.readDailyBackup}
                restoreDailyBackup={patientsState.restoreDailyBackup}
                folderBackup={folderBackup}
                dailyBackupStatus={patientsState.dailyBackupStatus}
              />} />}
            />

            <Route path="*" element={<Navigate to={loggedIn ? "/patients" : "/login"} replace />} />
          </Routes>
          </Suspense>
        </main>

        {loggedIn && !isLoginRoute ? (
          <footer className="app-footer" aria-label="App footer">
            <span className="app-footer-text">© 2026 MedicalCare. All rights reserved.</span>
            <span className="app-footer-sep">•</span>
            <span className="app-footer-text">by TK</span>
          </footer>
        ) : null}
      </div>
    </div>
    </LanguageProvider>
  );
}

// The directory-only role never mounts ClinicalApp (patient hooks, backups,
// clinical routes, Medplum initialization or the clinical sidebar).
function DirectoryHeader() {
  const { lang, setLang, t } = useLanguage();
  return <header className="app-header">
    <div className="app-header-right">
      <button type="button" className="primary-button" onClick={() => setLang(lang === "he" ? "en" : "he")}>{lang === "he" ? "English" : "עברית"}</button>
      <button type="button" className="primary-button" onClick={() => {
        void signOutPilot().catch(() => {}).finally(() => window.location.replace("/login"));
      }}>{t("signOut")}</button>
    </div>
  </header>;
}

function SystemAdminApp() {
  return <LanguageProvider>
    <div className="app-shell">
      <div className="app-main-area">
        <DirectoryHeader />
        <main className="app-main">
          <Suspense fallback={<div className="app-loading" role="status">Loading...</div>}>
            <Routes>
              <Route path="/users" element={<UsersPage />} />
              <Route path="*" element={<Navigate to="/users" replace />} />
            </Routes>
          </Suspense>
        </main>
      </div>
    </div>
  </LanguageProvider>;
}

export default function App() {
  const location = useLocation();
  if (isInvitePath(location.pathname) || isInviteProofPath(location.pathname) || isRoleSignoutPath(location.pathname)) {
    const roleChange=isRoleSignoutPath(location.pathname);
    const proofMode=roleChange||isInviteProofPath(location.pathname);
    const acceptEnabled=inviteAcceptanceEnabled(syntheticAuth);
    const proofEnabled=inviteProofEnabled(syntheticAuth);
    return <LanguageProvider><InviteAcceptancePage key={roleChange?"role-signout":proofMode?"proof":"accept"} proofMode={proofMode} roleChange={roleChange}
      proofEnabled={proofEnabled} enabled={roleChange?roleSignoutEnabled(syntheticAuth):proofMode?proofEnabled:acceptEnabled}/></LanguageProvider>;
  }
  if (syntheticAuth) return <ClinicalApp />;
  return <PilotAccessGate renderApp={identity =>
    identity.role === "system_admin"
      ? <SystemAdminApp key={`${identity.userId}:${identity.therapistId}:${identity.role}`} />
      : <ClinicalApp key={`${identity.userId}:${identity.therapistId}:${identity.role}`} />
  } />;
}