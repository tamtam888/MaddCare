import { useCallback, useEffect, useRef, useState } from "react";
import { isPilotLoggedIn } from "../lib/pilotSession.js";
import { getCurrentIdentity } from "../utils/patientIdentity.js";
import { encryptPatientBackup, decryptPatientBackup } from "../utils/encryptedPatientBackup.js";
import { backupFolderFilename, verifyExistingBackupFile, writeVerifiedBackupFile } from "../utils/patientBackupFolder.js";

function currentScope() {
  if (!isPilotLoggedIn()) return null;
  const { therapistId, isAdmin } = getCurrentIdentity();
  if (!therapistId || therapistId === "local-therapist") return null;
  return "patients_pending_v1:" + encodeURIComponent(therapistId) + ":" + (isAdmin ? "admin" : "therapist");
}

export function useLocalBackupFolder({ enabled, readDailyBackup }) {
  // The directory and passphrase are held only for this open app session.
  const configRef = useRef(null);
  const runningRef = useRef(false);
  const [state, setState] = useState({ active: false, status: "idle", lastSavedAt: null });
  const supported = typeof window.showDirectoryPicker === "function";

  const stop = useCallback(() => {
    configRef.current = null;
    setState({ active: false, status: "idle", lastSavedAt: null });
  }, []);

  const refresh = useCallback(async () => {
    const config = configRef.current;
    if (!enabled || !config || runningRef.current) return;
    const allowed = () => configRef.current === config && currentScope() === config.scope;
    if (!allowed()) {
      stop();
      return;
    }
    runningRef.current = true;
    try {
      const backup = await readDailyBackup();
      if (!allowed() || backup.scope !== config.scope) throw new Error("Backup session changed");
      // Compare the actual snapshot, not only its timestamp.
      const revision = JSON.stringify(backup);
      const filename = backupFolderFilename(backup.current.day, config.sessionId);
      if (config.lastRevision === revision && config.lastEnvelope) {
        const intact = await verifyExistingBackupFile(config.directory, filename, config.lastEnvelope, allowed);
        if (intact) {
          if (allowed()) setState(prev => prev.status === "ready" ? prev : { ...prev, status: "ready" });
          return;
        }
      }
      setState(prev => ({ ...prev, status: "saving" }));
      const encrypted = await encryptPatientBackup(backup, config.passphrase);
      await decryptPatientBackup(encrypted, config.passphrase);
      await writeVerifiedBackupFile(config.directory, filename, encrypted, allowed);
      if (allowed()) {
        config.lastRevision = revision;
        config.lastEnvelope = encrypted;
        setState({ active: true, status: "ready", lastSavedAt: new Date().toISOString() });
      }
    } catch {
      if (allowed()) {
        config.lastRevision = null;
        config.lastEnvelope = null;
        setState(prev => ({ ...prev, status: "error" }));
      }
    } finally {
      runningRef.current = false;
    }
  }, [enabled, readDailyBackup, stop]);

  const configure = useCallback(async (passphrase) => {
    const scope = currentScope();
    if (!enabled || !supported || !scope || typeof passphrase !== "string" || passphrase.length < 16) {
      throw new Error("Folder backup unavailable");
    }
    // Picker must be invoked directly from a user gesture.
    const directory = await window.showDirectoryPicker({ mode: "readwrite", id: "maddcare-backup" });
    if (currentScope() !== scope) throw new Error("Backup session changed");
    configRef.current = {
      directory, passphrase, scope, sessionId: globalThis.crypto.randomUUID(), lastRevision: null, lastEnvelope: null,
    };
    setState({ active: true, status: "saving", lastSavedAt: null });
    await refresh();
  }, [enabled, supported, refresh]);

  useEffect(() => {
    if (!enabled) return;
    const timer = setInterval(refresh, 15000);
    const onVisibilityChange = () => { void refresh(); };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [enabled, refresh]);

  useEffect(() => () => { configRef.current = null; }, [enabled]);

  return { ...state, supported, configure, refresh, stop };
}
