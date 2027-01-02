import { useEffect, useState } from "react";
import { Navigate, useLocation } from "react-router-dom";
import { supabase, isSupabaseConfigured } from "../lib/supabase";
import { activatePilotIdentity, clearLegacyIdentity, clearPilotIdentity,
  currentPilotIdentity, hasSignedOut, verifyPilotSession } from "../lib/pilotSession";
import { LanguageProvider } from "../i18n/LanguageContext";
import PrivacyGate from "./PrivacyGate";
import LoginPage from "../pages/LoginPage";
import { purgeLegacyCredentialCache } from "../therapists/therapistsStore";

// No clinical hooks or routes are mounted until verification succeeds.
export default function PilotAccessGate({ renderApp }) {
  const location = useLocation();
  const [identity, setIdentity] = useState(null);
  const [ready, setReady] = useState(false);
  const [privacyAccepted, setPrivacyAccepted] = useState(() => {
    try { return localStorage.getItem("mc_privacy_confidentiality_accepted_v1") === "1"; } catch { return false; }
  });

  useEffect(() => {
    let disposed = false;
    let sequence = 0;
    let refreshing = false;
    let queued = false;
    function lock() {
      sequence++;
      clearPilotIdentity();
      clearLegacyIdentity();
      if (!disposed) { setIdentity(null); setReady(true); }
    }
    async function refresh() {
      if (disposed) return;
      if (!isSupabaseConfigured || hasSignedOut()) { lock(); return; }
      if (refreshing) { queued = true; return; }
      refreshing = true;
      const version = ++sequence;
      try {
        const next = await verifyPilotSession();
        if (disposed || version !== sequence) return;
        if (!next || hasSignedOut()) { lock(); return; }
        activatePilotIdentity(next);
        clearLegacyIdentity();
        setIdentity(next);
        setReady(true);
      } catch {
        if (!disposed && version === sequence) lock();
      } finally {
        refreshing = false;
        if (queued && !disposed) { queued = false; void refresh(); }
      }
    }
    // Auth callbacks must not await another Supabase Auth operation directly.
    const { data: subscription } = isSupabaseConfigured
      ? supabase.auth.onAuthStateChange((event, session) => {
          if (event === "SIGNED_OUT") { lock(); return; }
          const previous = currentPilotIdentity();
          if (previous && session?.user?.id !== previous.userId) lock();
          setTimeout(() => { if (!disposed) void refresh(); }, 0);
        }) : { data: null };
    function onReturn() {
      if (hasSignedOut() || !currentPilotIdentity()) lock();
      if (navigator.onLine && document.visibilityState !== "hidden") void refresh();
    }
    function onStorage(event) {
      if (event.key === "mc_pilot_signed_out" && hasSignedOut()) lock();
    }
    const timer = setInterval(onReturn, 30000);
    window.addEventListener("focus", onReturn);
    window.addEventListener("online", onReturn);
    window.addEventListener("storage", onStorage);
    window.addEventListener("mc-pilot-locked", lock);
    void purgeLegacyCredentialCache();
    document.addEventListener("visibilitychange", onReturn);
    void refresh();
    return () => {
      disposed = true; sequence++;
      clearInterval(timer);
      subscription?.subscription?.unsubscribe();
      window.removeEventListener("focus", onReturn);
      window.removeEventListener("online", onReturn);
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("mc-pilot-locked", lock);
      document.removeEventListener("visibilitychange", onReturn);
      clearPilotIdentity();
    };
  }, []);

  if (!ready) return <div className="app-loading" role="status">Loading MedicalCare...</div>;
  if (identity && currentPilotIdentity() && !hasSignedOut()) {
    return renderApp(identity);
  }
  if (location.pathname !== "/login") return <Navigate to="/login" replace />;
  return <LanguageProvider>
    {privacyAccepted ? <LoginPage /> : <PrivacyGate onAccept={() => setPrivacyAccepted(true)} />}
  </LanguageProvider>;
}
