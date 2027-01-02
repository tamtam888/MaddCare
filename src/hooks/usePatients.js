import { useCallback, useEffect, useRef, useState } from "react";
import {
  ensureArray,
  trimId,
  fromFhirPatient,
  historyItemToObservation,
  reportToDiagnosticReport,
  hasMedplumSession,
} from "../utils/fhirPatient.js";
import { isSupabaseConfigured } from "../lib/supabase";
import { isPilotLoggedIn, syntheticAuth } from "../lib/pilotSession.js";

import { safeUuid, normalizePatientPreserve, mergePatients, cleanUpdate, sameSnapshot } from "../utils/patientModel.js";
import { KV_PATIENTS, loadPatientsFromLocalStorage, safeWriteLocalBackup, idbGet, idbSet } from "../utils/patientLocalStorage.js";

import { APP_IDENTIFIER_SYSTEM, createIfMissing, ensureMedplumPatient, resolveAudioAttachment, carePlanItemToCarePlan, upsertPlayableMedia } from "../utils/patientMedplumService.js";
import { requirePatientMediaAccess } from "../utils/sharedPatientMediaAccess";
import { getCurrentIdentity, filterPatientsByIdentity, patientJournalKey } from "../utils/patientIdentity.js";

import { loadPatientsFromSupabase, deletePatientFromSupabase } from "../utils/patientCloudService.js";

import { usePatientCloudSync } from "./usePatientCloudSync.js";
import { usePatientState } from "./usePatientState.js";
import { localBackupDay, saveDailyCheckpoint } from "../utils/patientDailyBackup.js";
import { planPatientBackupRecovery } from "../utils/patientBackupRecovery.js";

// A repeated save for a stable entry ID updates that entry instead of
// appending another copy. Other entry types and IDs remain untouched.
function upsertClinicalEntry(items, entry, matches = item => item?.id === entry.id) {
  const result = [];
  let replaced = false;
  for (const item of ensureArray(items)) {
    if (!matches(item)) {
      result.push(item);
    } else if (!replaced) {
      result.push({ ...item, ...entry });
      replaced = true;
    }
  }
  if (!replaced) result.push(entry);
  return result;
}

export function usePatients() {
  const {
    patients,
    setPatients,
    getPatients,
    findPatientById,
    selectedPatient,
    setSelectedPatientIdNumber,
    handleSelectPatient,
    editingPatient,
    setEditingPatient,
  } = usePatientState();
  const [cloudSyncStatus, setCloudSyncStatus] = useState({});
  const [isOnline, setIsOnline] = useState(() => typeof navigator === "undefined" || navigator.onLine);
  const [localStorageStatus, setLocalStorageStatus] = useState("loading");
  const [cloudAccessReady, setCloudAccessReady] = useState(syntheticAuth);
  const [dailyBackupStatus, setDailyBackupStatus] = useState("idle");
  const [quarantinedCount, setQuarantinedCount] = useState(0);

  const cachedPatientsRef = useRef([]);
  const deletingPatientIds = useRef(new Set());
  const deletionGeneration = useRef(0);
  const medplumSyncInFlight = useRef(new Set());
  const patientEpochs = useRef(new Map());
  const localCacheReady = useRef(false);
  const conflictedIds = useRef(new Set());
  const persistChainRef = useRef(Promise.resolve());
  const pendingRef = useRef(new Map());
  const journalReady = useRef(false);
  const activeRef = useRef(false);
  const [identity] = useState(getCurrentIdentity);
  const journalKey = patientJournalKey(identity);
  const cacheKey = syntheticAuth ? KV_PATIENTS : `${KV_PATIENTS}:${journalKey}`;
  const backupScope = syntheticAuth ? undefined : journalKey;
  const committedBackupRef = useRef(null);
  const backupDayRef = useRef(null);
  const backupChainRef = useRef(Promise.resolve());
  const reconciliationRequested = useRef(false);
  const requestReconciliation = useCallback(() => { reconciliationRequested.current = true; }, []);
  const getQueuedBaseline = useCallback(id => pendingRef.current.get(id)?.base, []);

  const refreshDailyBackup = useCallback((snapshot) => {
    if (!activeRef.current || !identity.therapistId || identity.therapistId === "local-therapist") return;
    if (patientJournalKey(getCurrentIdentity()) !== journalKey || !isPilotLoggedIn()) return;
    if (snapshot) committedBackupRef.current = snapshot;
    const committed = committedBackupRef.current;
    if (!committed || (!snapshot && backupDayRef.current === localBackupDay())) return;

    // Backup failures are reported independently of the primary committed save.
    backupChainRef.current = backupChainRef.current.then(async () => {
      if (!activeRef.current || patientJournalKey(getCurrentIdentity()) !== journalKey ||
          !isPilotLoggedIn()) return;
      try {
        const day = await saveDailyCheckpoint(journalKey, committed);
        backupDayRef.current = day;
        if (activeRef.current) setDailyBackupStatus("ready");
      } catch {
        backupDayRef.current = null;
        console.error("[patients] daily backup failed");
        if (activeRef.current) setDailyBackupStatus("error");
      }
    }).catch(() => {
      backupDayRef.current = null;
      if (activeRef.current) setDailyBackupStatus("error");
    });
  }, [identity.therapistId, journalKey]);

  useEffect(() => {
    const refresh = () => refreshDailyBackup();
    const timer = setInterval(refresh, 60000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [refreshDailyBackup]);

  // Quarantined copies are not active patients, but must remain available in
  // the account's recovery checkpoint alongside their pending journal.
  const backupSnapshot = useCallback((records, entries) => {
    const scoped = filterPatientsByIdentity(records, identity.therapistId, identity.isAdmin);
    const byId = new Map(scoped.map(p => [trimId(p.idNumber), p]));
    for (const entry of entries) {
      if (entry.cloudMissing && filterPatientsByIdentity([entry.patient], identity.therapistId, identity.isAdmin).length) {
        byId.set(trimId(entry.patient.idNumber), entry.patient);
      }
    }
    return {
      patients: Array.from(byId.values()),
      pending: { version: 1, entries: entries.filter(e => byId.has(trimId(e.patient.idNumber))) },
    };
  }, [identity]);

  const persistPatients = useCallback((nextPatients) => {
    // Never replace the cache if the original cache or journal failed to load.
    if (!journalKey || !localCacheReady.current || !journalReady.current || patientJournalKey(getCurrentIdentity()) !== journalKey) {
      if (activeRef.current) setLocalStorageStatus("error");
      return Promise.resolve(false);
    }
    const visible = Array.isArray(nextPatients) ? nextPatients.map(normalizePatientPreserve) : [];
    const previouslyVisible = new Set(
      filterPatientsByIdentity(cachedPatientsRef.current, identity.therapistId, identity.isAdmin)
        .map(p => trimId(p.idNumber))
    );
    const visibleIds = new Set(visible.map(p => trimId(p.idNumber)));
    const hidden = cachedPatientsRef.current.filter(p => {
      const id = trimId(p.idNumber);
      return !previouslyVisible.has(id) && !visibleIds.has(id);
    });
    const safe = [...hidden, ...visible];
    cachedPatientsRef.current = safe;
    const journal = { version: 1, entries: Array.from(pendingRef.current.values()) };

    const saved = persistChainRef.current.then(async () => {
      try {
        await idbSet(cacheKey, safe, [[journalKey, journal]]);
        // Do not replace the last successful backup with an uncommitted edit.
        safeWriteLocalBackup(safe, backupScope);
        refreshDailyBackup(backupSnapshot(safe, journal.entries));
        if (activeRef.current) setLocalStorageStatus("ready");
        return true;
      } catch {
        console.error("[patients] local persistence failed");
        if (activeRef.current) setLocalStorageStatus("error");
        return false;
      }
    });
    persistChainRef.current = saved.catch(() => false);
    return persistChainRef.current;
  }, [identity, journalKey, cacheKey, backupScope, refreshDailyBackup, backupSnapshot]);

  const acknowledge = useCallback(async (sent) => {
    const confirmed = new Set();
    if (!activeRef.current || patientJournalKey(getCurrentIdentity()) !== journalKey) return confirmed;
    let changed = false;
    for (const { patient, revision } of sent) {
      const id = trimId(patient.idNumber);
      const entry = pendingRef.current.get(id);
      if (!entry || !revision) continue;
      if (entry.revision === revision) {
        confirmed.add(id);
        pendingRef.current.delete(id);
      } else {
        // An older request completed while a newer edit was waiting.
        pendingRef.current.set(id, { ...entry, base: patient });
      }
      changed = true;
    }
    if (changed) await persistPatients(getPatients());
    // Recheck after the asynchronous journal commit: a newer local edit may
    // have appeared while acknowledging this server response.
    if (!activeRef.current || patientJournalKey(getCurrentIdentity()) !== journalKey) return new Set();
    return new Set([...confirmed].filter(id => !pendingRef.current.has(id)));
  }, [getPatients, journalKey, persistPatients]);

  const prepareCloudBatch = useCallback(async (baselines) => {
    if (!activeRef.current || patientJournalKey(getCurrentIdentity()) !== journalKey) return false;
    let changed = false;
    for (const [id, base] of baselines) {
      if (base !== null) continue;
      const entry = pendingRef.current.get(id);
      if (!entry || entry.cloudMissing || entry.recoveryOnly || entry.insertAttempted) return false;
      // Persist the intent before sending an insert. If the response or app
      // is lost, absence on a later read cannot authorize a second insert.
      pendingRef.current.set(id, { ...entry, insertAttempted: true });
      changed = true;
    }
    if (changed && !await persistPatients(getPatients())) return false;
    return activeRef.current && patientJournalKey(getCurrentIdentity()) === journalKey;
  }, [getPatients, journalKey, persistPatients]);

  const {
    cloudQueueRef, onlineRef, enqueueCloudUpsert, runPatientDeletion,
    pauseCloudSync, resumeCloudSync, waitForCloudIdle, clearCloudQueue,
  } = usePatientCloudSync(setCloudSyncStatus, acknowledge, true, getQueuedBaseline, requestReconciliation, prepareCloudBatch);

  const sendAfterSave = useCallback((entries, saved) => {
    saved.then(success => {
      if (!activeRef.current || patientJournalKey(getCurrentIdentity()) !== journalKey) return;
      for (const entry of entries) {
        const id = trimId(entry.patient.idNumber);
        if (pendingRef.current.get(id)?.revision !== entry.revision) continue;
        if (!success) {
          setCloudSyncStatus(prev => ({ ...prev, [id]: "local-error" }));
        } else if (entry.recoveryOnly || conflictedIds.current.has(id)) {
          // A further local edit must not bypass a known conflict.
          setCloudSyncStatus(prev => ({ ...prev, [id]: "error" }));
        } else if (isSupabaseConfigured && onlineRef.current && identity.therapistId && identity.therapistId !== "local-therapist") {
          enqueueCloudUpsert(entry.patient, entry.revision);
        } else {
          setCloudSyncStatus(prev => ({ ...prev, [id]: "pending" }));
        }
      }
    });
  }, [enqueueCloudUpsert, identity.therapistId, journalKey, onlineRef]);

  useEffect(() => {
    let cancelled = false;
    let loaded = false;
    let loadingCloud = false;
    let needsReconciliation = true;
    let connectionGeneration = 0;
    let lastAccessProbe = 0;
    activeRef.current = true;

    function overlayPending(records) {
      const byId = new Map(records.map(p => [trimId(p.idNumber), p]));
      for (const entry of pendingRef.current.values()) {
        const patient = entry.patient;
        if (entry.cloudMissing) {
          byId.delete(trimId(patient.idNumber));
          continue;
        }
        if (filterPatientsByIdentity([patient], identity.therapistId, identity.isAdmin).length) {
          byId.set(trimId(patient.idNumber), patient);
        }
      }
      return Array.from(byId.values());
    }

    async function loadLocal() {
      journalReady.current = false;
      localCacheReady.current = false;
      if (!journalKey || patientJournalKey(getCurrentIdentity()) !== journalKey) {
        setLocalStorageStatus("error");
        return;
      }
      try {
        const journal = await idbGet(journalKey);
        if (cancelled || patientJournalKey(getCurrentIdentity()) !== journalKey) return;
        if (journal !== null && journal !== undefined) {
          if (journal.version !== 1 || !Array.isArray(journal.entries)) throw new Error("Invalid patient sync journal");
          for (const entry of journal.entries) {
            const id = trimId(entry?.patient?.idNumber);
            if (!id || typeof entry.revision !== "string") throw new Error("Invalid pending patient entry");
            if (!pendingRef.current.has(id)) pendingRef.current.set(id, entry);
            if (entry.cloudMissing) conflictedIds.current.add(id);
          }
        }
        journalReady.current = true;
      } catch {
        console.error("[patients] pending changes could not be loaded; cloud merge blocked");
      }
      let local;
      try {
        const fromIdb = await idbGet(cacheKey);
        if (cancelled || patientJournalKey(getCurrentIdentity()) !== journalKey) return;
        if (Array.isArray(fromIdb)) {
          // An intentionally empty cache is a valid saved state.
          local = fromIdb;
        } else if (fromIdb == null) {
          local = loadPatientsFromLocalStorage(backupScope);
          if (local.length > 0 && journalReady.current) {
            await idbSet(cacheKey, local.map(normalizePatientPreserve));
            safeWriteLocalBackup(local, backupScope);
          }
        } else {
          throw new Error("Invalid patient cache");
        }
        if (!cancelled) localCacheReady.current = true;
      } catch {
        console.error("[patients] patient cache could not be read");
        local = loadPatientsFromLocalStorage(backupScope);
      }
      if (cancelled || patientJournalKey(getCurrentIdentity()) !== journalKey) return;
      cachedPatientsRef.current = local.map(normalizePatientPreserve);
      const visible = filterPatientsByIdentity(cachedPatientsRef.current, identity.therapistId, identity.isAdmin);
      setPatients(overlayPending(visible));
      if (pendingRef.current.size) {
        setCloudSyncStatus(prev => ({
          ...prev,
          ...Object.fromEntries(Array.from(pendingRef.current, ([id, entry]) => [id, entry.cloudMissing ? "error" : "pending"])),
        }));
      }
      loaded = true;
      setQuarantinedCount(Array.from(pendingRef.current.values()).filter(e => e.cloudMissing).length);
      if (localCacheReady.current && journalReady.current) {
        refreshDailyBackup(backupSnapshot(overlayPending(visible), Array.from(pendingRef.current.values())));
      }
      setLocalStorageStatus(localCacheReady.current && journalReady.current ? "ready" : "error");
    }

    async function loadFromCloudAndMerge() {
      if (cancelled || !loaded || loadingCloud || !localCacheReady.current || !journalReady.current || !isSupabaseConfigured || !onlineRef.current) return;
      if (!identity.therapistId || identity.therapistId === "local-therapist" || patientJournalKey(getCurrentIdentity()) !== journalKey) return;
      loadingCloud = true;
      lastAccessProbe = Date.now();
      needsReconciliation = true;
      pauseCloudSync();
      const connectionVersion = connectionGeneration;
      try {
        // A reconnect is not a signal to replay blindly. Finish the existing
        // request first, then compare the durable outbox against a fresh read.
        await waitForCloudIdle();
        if (cancelled || !onlineRef.current || connectionVersion !== connectionGeneration) return;
        const pendingAtRequest = new Set(pendingRef.current.keys());
        const deletionVersion = deletionGeneration.current;
        const cloudPatients = filterPatientsByIdentity(
          await loadPatientsFromSupabase(identity.therapistId, identity.isAdmin),
          identity.therapistId, identity.isAdmin
        );
        if (cancelled || !onlineRef.current || patientJournalKey(getCurrentIdentity()) !== journalKey ||
            deletionGeneration.current !== deletionVersion || connectionVersion !== connectionGeneration) return;
        // The journal, not an old RAM queue, is authoritative after a reconnect.
        clearCloudQueue();
        const cloudById = new Map(cloudPatients.map(p => [trimId(p.idNumber), p]));
        const retry = [];
        const conflicts = [];
        const releasedIds = new Set();
        for (const entry of pendingRef.current.values()) {
          const id = trimId(entry.patient.idNumber);
          if (!filterPatientsByIdentity([entry.patient], identity.therapistId, identity.isAdmin).length) continue;
          const remote = cloudById.get(id) || null;
          if (entry.cloudMissing) {
            // Only an identical authorized cloud copy clears quarantine. A
            // different copy requires review; never replay a missing record.
            if (remote && sameSnapshot(remote, entry.patient)) {
              pendingRef.current.delete(id);
              conflictedIds.current.delete(id);
              releasedIds.add(id);
              setCloudSyncStatus(prev => ({ ...prev, [id]: "ok" }));
            } else {
              conflicts.push(id);
              conflictedIds.current.add(id);
            }
          } else if (entry.recoveryOnly) {
            // A recovery archive may contain a record deleted on another device.
            // Never replay a restored copy without a separate review.
            conflicts.push(id);
            conflictedIds.current.add(id);
            cloudQueueRef.current.delete(id);
          } else if (!remote && (entry.base || entry.insertAttempted)) {
            // A previously existing record disappeared. Absence is not proof
            // of deletion (permissions can change). Preserve the draft only
            // in the durable recovery journal; never recreate it automatically.
            pendingRef.current.set(id, { ...entry, cloudMissing: true, recoveryOnly: true });
            conflictedIds.current.add(id);
            conflicts.push(id);
          } else if (sameSnapshot(remote, entry.patient)) {
            pendingRef.current.delete(id);
            conflictedIds.current.delete(id);
            cloudQueueRef.current.delete(id);
            setCloudSyncStatus(prev => ({ ...prev, [id]: "ok" }));
          } else if (sameSnapshot(remote, entry.base)) {
            conflictedIds.current.delete(id);
            retry.push(entry);
          } else {
            // Keep the edit durable, but do not overwrite a different cloud version.
            conflicts.push(id);
            conflictedIds.current.add(id);
            cloudQueueRef.current.delete(id);
          }
        }

        const protectedIds = new Set([...pendingAtRequest, ...pendingRef.current.keys()]);
        let reconciliationSaved;
        setPatients(prev => {
          const visible = filterPatientsByIdentity(prev, identity.therapistId, identity.isAdmin);
          for (const patient of visible) {
            const id = trimId(patient.idNumber);
            if (!id || cloudById.has(id) || protectedIds.has(id) || pendingRef.current.has(id)) continue;
            // Includes legacy local-only records: retain the full copy because
            // a missing cloud row cannot establish why it is absent.
            pendingRef.current.set(id, { revision: safeUuid(), base: patient, patient, recoveryOnly: true, cloudMissing: true });
            conflictedIds.current.add(id);
            conflicts.push(id);
          }
          const merged = mergePatients(visible, cloudPatients);
          const byId = new Map(merged.map(p => [trimId(p.idNumber), p]));
          const current = new Map(visible.map(p => [trimId(p.idNumber), p]));
          for (const id of protectedIds) {
            if (releasedIds.has(id)) continue;
            if (current.has(id)) byId.set(id, current.get(id));
            else byId.delete(id);
          }
          const safe = overlayPending(Array.from(byId.values()));
          setQuarantinedCount(Array.from(pendingRef.current.values()).filter(e => e.cloudMissing).length);
          reconciliationSaved = persistPatients(safe);
          sendAfterSave(retry, reconciliationSaved);
          return safe;
        });

        if (conflicts.length) {
          setCloudSyncStatus(prev => ({ ...prev, ...Object.fromEntries(conflicts.map(id => [id, "error"])) }));
        }
        if (await reconciliationSaved && !cancelled && onlineRef.current &&
            connectionGeneration === connectionVersion && deletionGeneration.current === deletionVersion &&
            patientJournalKey(getCurrentIdentity()) === journalKey) {
          setCloudAccessReady(true);
          needsReconciliation = false;
          reconciliationRequested.current = false;
          resumeCloudSync();
        }
      } catch {
        console.error("[patients] cloud load failed");
      } finally {
        loadingCloud = false;
        // A fresh online event may have arrived while the previous generation
        // was still reading. Its handler could not start a concurrent read.
        // Reconcile immediately now that the stale request has settled, rather
        // than leaving the durable queue paused until the interval fires.
        // Same-generation failures still use the existing bounded retry timer.
        if (!cancelled && onlineRef.current && connectionVersion !== connectionGeneration) {
          loadFromCloudAndMerge();
        }
      }
    }

    loadLocal().then(() => { if (!cancelled) loadFromCloudAndMerge(); });
    const onOnline = () => {
      setIsOnline(true);
      connectionGeneration++;
      needsReconciliation = true;
      loadFromCloudAndMerge();
    };
    const onOffline = () => {
      setIsOnline(false);
      connectionGeneration++;
      needsReconciliation = true;
      pauseCloudSync();
    };
    const retryTimer = setInterval(() => {
      // Recheck shared rows even when no edit is pending; a revoked share
      // removes the patient from the active view using existing quarantine.
      const sharedDue = !identity.isAdmin && Date.now() - lastAccessProbe >= 60000 &&
        document.visibilityState !== "hidden" &&
        getPatients().some(p => p.therapistId !== identity.therapistId &&
          Array.isArray(p.allowedTherapists) && p.allowedTherapists.includes(identity.therapistId));
      if ((needsReconciliation || reconciliationRequested.current || sharedDue) && onlineRef.current) loadFromCloudAndMerge();
    }, 15000);
    const onFocus = () => {
      if (document.visibilityState !== "hidden" && onlineRef.current) {
        needsReconciliation = true;
        loadFromCloudAndMerge();
      }
    };
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    return () => {
      cancelled = true;
      activeRef.current = false;
      clearInterval(retryTimer);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
    };
  }, [clearCloudQueue, cloudQueueRef, identity, journalKey, cacheKey, backupScope, onlineRef, pauseCloudSync,
    persistPatients, refreshDailyBackup, resumeCloudSync, sendAfterSave, setPatients, getPatients, waitForCloudIdle, backupSnapshot]);

  const selectedPatientFullName = selectedPatient
    ? [selectedPatient.firstName, selectedPatient.lastName].filter(Boolean).join(" ")
    : "";

  const updatePatientsWithSave = (updater, syncIds = []) => {
    if (syncIds.some(id => pendingRef.current.get(trimId(id))?.cloudMissing)) {
      alert(document.documentElement.lang === "he"
        ? "רשומה ממתינה לבדיקה ושחזור. לא ניתן לייבא או לערוך אותה לפני הבדיקה."
        : "A patient is held for recovery. Review the stored copy before importing or editing.");
      return Promise.resolve(false);
    }
    if (syncIds.some(id => deletingPatientIds.current.has(trimId(id)))) {
      alert("A patient deletion is in progress. Wait for its result before editing.");
      return Promise.resolve(false);
    }
    let committed;
    setPatients((prev) => {
      const updated = typeof updater === "function" ? updater(prev) : updater;
      const safe = Array.isArray(updated) ? updated.map(normalizePatientPreserve) : [];
      const entries = [];
      for (const id of new Set(syncIds.map(trimId).filter(Boolean))) {
        const patient = safe.find(p => trimId(p.idNumber) === id);
        if (!patient) continue;
        const existing = pendingRef.current.get(id);
        const base = existing ? existing.base : prev.find(p => trimId(p.idNumber) === id) || null;
        const entry = { ...existing, revision: safeUuid(), base, patient };
        pendingRef.current.set(id, entry);
        entries.push(entry);
      }
      if (entries.length) {
        setCloudSyncStatus(status => ({
          ...status, ...Object.fromEntries(entries.map(e => [trimId(e.patient.idNumber), "saving"])),
        }));
      }
      committed = persistPatients(safe);
      sendAfterSave(entries, committed);
      return safe;
    });
    return committed;
  };

  const patientIdExists = (idNumber) => pendingRef.current.has(trimId(idNumber)) ||
    [...getPatients(), ...cachedPatientsRef.current].some((p) => trimId(p.idNumber) === trimId(idNumber));
  const patientEpoch = id => patientEpochs.current.get(id) || 0;
  const invalidatePatient = id => patientEpochs.current.set(id, patientEpoch(id) + 1);

  async function syncOnePatientToMedplum(patient, assertCurrent) {
    if (!hasMedplumSession()) throw new Error("No Medplum session");

    const idNumber = trimId(patient?.idNumber);
    if (!idNumber) throw new Error("Missing patient idNumber");

    if (!syntheticAuth) await requirePatientMediaAccess(patient);
    assertCurrent();
    const medplumId = await ensureMedplumPatient(patient, { refresh: true });
    assertCurrent();
    if (!medplumId) throw new Error("Could not get Medplum ID");

    const subjectRef = `Patient/${medplumId}`;

    const history = ensureArray(patient.history);
    for (let j = 0; j < history.length; j++) {
      const item = history[j];
      const itemId = item?.id || `${item?.date || ""}-${item?.title || ""}-${item?.summary || ""}`;
      const dedupeKey = `${idNumber}:history:${itemId}`;

      const baseObservation = historyItemToObservation({ ...patient, medplumId }, item, j);
      baseObservation.subject = { reference: subjectRef };
      baseObservation.identifier = [
        ...(Array.isArray(baseObservation.identifier) ? baseObservation.identifier : []),
        { system: APP_IDENTIFIER_SYSTEM, value: dedupeKey },
      ];

      assertCurrent();
      await createIfMissing("Observation", APP_IDENTIFIER_SYSTEM, dedupeKey, baseObservation);
      assertCurrent();

      const audioValue = item?.audioData || item?.audioId || "";
      const attachment = await resolveAudioAttachment(audioValue, idNumber);
      if (attachment?.data) {
        if (!syntheticAuth) await requirePatientMediaAccess(patient);
        assertCurrent();
        const mediaKey = `${idNumber}:media:${itemId}`;
        try {
          await upsertPlayableMedia(
            subjectRef,
            mediaKey,
            attachment.contentType || "audio/webm",
            attachment.data,
            item?.date || new Date().toISOString()
          );
        } catch {
          console.error("[syncOnePatientToMedplum] Media upload failed");
        }
      }
    }

    const reports = ensureArray(patient.reports);
    for (let k = 0; k < reports.length; k++) {
      const rep = reports[k];
      const repId = rep?.id || `${rep?.date || ""}-${rep?.name || ""}-${rep?.description || ""}`;
      const dedupeKey = `${idNumber}:report:${repId}`;

      const dr = reportToDiagnosticReport({ ...patient, medplumId }, rep, k);
      dr.subject = { reference: subjectRef };
      dr.identifier = [
        ...(Array.isArray(dr.identifier) ? dr.identifier : []),
        { system: APP_IDENTIFIER_SYSTEM, value: dedupeKey },
      ];

      assertCurrent();
      await createIfMissing("DiagnosticReport", APP_IDENTIFIER_SYSTEM, dedupeKey, dr);
    }

    const carePlans = ensureArray(patient.carePlans);
    for (let c = 0; c < carePlans.length; c++) {
      const cp = carePlans[c];
      const cpId =
        cp?.id ||
        `${cp?.createdAt || cp?.date || ""}-${cp?.title || cp?.name || ""}-${cp?.description || ""}`;
      const dedupeKey = `${idNumber}:careplan:${cpId}`;

      const carePlan = carePlanItemToCarePlan({ ...patient, medplumId }, { ...cp, id: cpId });
      carePlan.subject = { reference: subjectRef };
      carePlan.identifier = [{ system: APP_IDENTIFIER_SYSTEM, value: dedupeKey }];

      assertCurrent();
      await createIfMissing("CarePlan", APP_IDENTIFIER_SYSTEM, dedupeKey, carePlan);
    }

    return medplumId;
  }

  // All full-patient sync entry points share one in-flight guard. Completion
  // can patch only the same still-existing local record, never a replacement.
  async function syncPatientOnce(patient) {
    const id = trimId(patient?.idNumber);
    if (!id || medplumSyncInFlight.current.has(id)) return "skipped";
    const epoch = patientEpoch(id);
    const stillCurrent = () => {
      const current = findPatientById(id);
      return activeRef.current && patientJournalKey(getCurrentIdentity()) === journalKey &&
        patientEpoch(id) === epoch && Boolean(current) && current.id === patient.id &&
        filterPatientsByIdentity([current], identity.therapistId, identity.isAdmin).length === 1;
    };
    if (!stillCurrent()) return "skipped";
    medplumSyncInFlight.current.add(id);
    const patch = changes => {
      if (!stillCurrent()) return false;
      updatePatientsWithSave(prev => prev.map(p =>
        trimId(p.idNumber) === id && p.id === patient.id ? { ...p, ...changes } : p
      ));
      return true;
    };
    try {
      patch({ medplumSyncStatus: "syncing" });
      const medplumId = await syncOnePatientToMedplum(patient, () => {
        if (!stillCurrent()) throw new Error("Patient sync access changed");
      });
      return patch({ medplumId, medplumSyncedAt: new Date().toISOString(), medplumSyncStatus: "ok" })
        ? "ok" : "skipped";
    } catch (error) {
      if (!patch({ medplumSyncStatus: "error" })) return "skipped";
      throw error;
    } finally {
      medplumSyncInFlight.current.delete(id);
    }
  }

  const handleCreatePatient = async (formData) => {
    const idNumber = trimId(formData?.idNumber);
    if (!idNumber) {
      alert("ID number is required.");
      return;
    }
    if (patientIdExists(idNumber)) {
      alert("A patient with this ID number already exists.");
      return;
    }

    // Stamp the creating therapist's ID so patient rows are ownership-scoped.
    const currentTherapistId =
      getCurrentIdentity().therapistId || "local-therapist";

    const newPatient = normalizePatientPreserve({
      ...formData,
      idNumber,
      id: formData?.id || idNumber,
      therapistId: currentTherapistId,
      history: [
        {
          id: safeUuid(),
          type: "note",
          title: "Patient profile created",
          date: new Date().toISOString(),
          summary: "Initial patient profile was created in the system.",
          audioData: null,
        },
      ],
      reports: [],
      carePlans: [],
      medplumId: null,
      medplumSyncedAt: null,
      medplumSyncStatus: "local",
    });

    updatePatientsWithSave((prev) => [...prev, newPatient], [idNumber]);

    setSelectedPatientIdNumber(idNumber);
    setEditingPatient(null);

    if (hasMedplumSession()) {
      try { await syncPatientOnce(newPatient); }
      catch { console.error("[patients] initial Medplum sync failed"); }
    }
  };

  const handleUpdatePatient = async (updatedPatient) => {
    if (!updatedPatient) return false;

    const requestedId = trimId(updatedPatient.idNumber);
    const oldIdNumber =
      trimId(updatedPatient._originalIdNumber) || trimId(editingPatient?.idNumber) || requestedId;
    const current = findPatientById(oldIdNumber);
    if (deletingPatientIds.current.has(oldIdNumber)) {
      alert("A patient deletion is in progress. Wait for its result before editing.");
      return false;
    }
    if (!oldIdNumber || !current) {
      alert("The patient no longer exists in the current list.");
      return false;
    }
    const newIdNumber = requestedId || oldIdNumber;
    const finalIdNumber = newIdNumber;

    if (
      newIdNumber &&
      oldIdNumber &&
      newIdNumber !== oldIdNumber &&
      [...getPatients(), ...cachedPatientsRef.current].some((p) => {
        const pid = trimId(p.idNumber);
        return pid === newIdNumber && pid !== oldIdNumber;
      })
    ) {
      alert("Another patient already uses this ID number.");
      return false;
    }

    if (oldIdNumber !== finalIdNumber) {
      // The old implementation deleted the original before the replacement
      // was confirmed. Preserve both local and cloud data until an atomic,
      // recoverable identifier migration has been implemented and tested.
      alert("Changing a patient ID is temporarily unavailable. All existing data was preserved.");
      return false;
    }
    const formFields = ["firstName", "lastName", "phone", "email", "street", "city",
      "zipCode", "gender", "status", "dob", "primaryCareDiscipline", "conditions"];
    const cleanedUpdate = updatedPatient._formPatch
      ? Object.fromEntries(formFields.filter(key => Object.hasOwn(updatedPatient, key))
          .map(key => [key, updatedPatient[key]]))
      : cleanUpdate(updatedPatient);
    if (Object.hasOwn(cleanedUpdate, "status")) cleanedUpdate.clinicalStatus = cleanedUpdate.status;
    delete cleanedUpdate._formPatch;
    delete cleanedUpdate._originalIdNumber;
    if (updatedPatient._formPatch && finalIdNumber === oldIdNumber && !Object.keys(cleanedUpdate).length) return true;

    let updatedPatientRef = null;

    updatePatientsWithSave((prev) =>
      prev.map((p) => {
        const pid = trimId(p.idNumber);
        if (!pid) return p;

        if (pid !== oldIdNumber) return p;

        const merged = { ...p, ...cleanedUpdate, idNumber: finalIdNumber, id: p.id || finalIdNumber };
        if (["street", "city", "zipCode"].some(key => Object.hasOwn(cleanedUpdate, key))) {
          merged.address = [merged.street, merged.city, merged.zipCode].filter(Boolean).join(", ");
        }
        updatedPatientRef = normalizePatientPreserve(merged);

        if (updatedPatientRef && "_originalIdNumber" in updatedPatientRef) {
          delete updatedPatientRef._originalIdNumber;
        }

        return updatedPatientRef;
      }),
      [finalIdNumber]
    );

    if (finalIdNumber) setSelectedPatientIdNumber(finalIdNumber);
    setEditingPatient(null);

    return true;
  };

  // Explicit inline patches update the latest record, not a copied form snapshot.
  // Keep the existing object-based form API for its other callers.
  const handleUpdatePatientInline = async (patientOrId, patchOrUpdater) => {
    if (patchOrUpdater === undefined) {
      await handleUpdatePatient(patientOrId);
      return;
    }

    const idNumber = trimId(patientOrId);
    const current = findPatientById(idNumber);
    if (!current) return;

    const patch = typeof patchOrUpdater === "function"
      ? patchOrUpdater(current)
      : patchOrUpdater;
    if (!patch || typeof patch !== "object" || Array.isArray(patch)) return;

    // Only explicitly supported detail fields may be changed by this API.
    const allowedFields = [
      "phone", "email", "address", "clinicalStatus", "primaryCareDiscipline",
      "history", "carePlanDraft", "videoConsentGiven", "videoConsentDate",
      "allowedTherapists",
    ];
    const changes = Object.fromEntries(allowedFields
      .filter(key => Object.hasOwn(patch, key) && patch[key] !== undefined)
      .map(key => [key, patch[key]]));
    if (Object.keys(changes).length === 0) return;
    if (Object.hasOwn(changes, "clinicalStatus")) changes.status = changes.clinicalStatus;

    updatePatientsWithSave(prev => prev.map(p => {
      if (trimId(p.idNumber) !== idNumber) return p;
      return normalizePatientPreserve({ ...p, ...changes });
    }), [idNumber]);
  };

  const handleCancelEdit = () => setEditingPatient(null);

  const handleEditPatient = (idNumber) => {
    const patient =
      typeof idNumber === "object" && idNumber !== null ? idNumber : findPatientById(idNumber);
    if (!patient) return;

    setEditingPatient(patient);
    setSelectedPatientIdNumber(patient.idNumber || trimId(idNumber));
  };

  const handleDeletePatient = async (idNumber) => {
    const id = trimId(idNumber);
    if (!id || !findPatientById(id) || deletingPatientIds.current.has(id)) return;

    const { therapistId, isAdmin } = getCurrentIdentity();
    const target = findPatientById(id);
    if (!isAdmin && target?.therapistId && target.therapistId !== therapistId) {
      console.warn("[patients] deletion blocked by ownership check");
      return;
    }

    if (!isSupabaseConfigured || !onlineRef.current) {
      console.warn("[patients] deletion requires an online cloud confirmation");
      alert("Unable to delete while offline. Reconnect and try again.");
      return;
    }
    if (!localCacheReady.current || !journalReady.current ||
        patientJournalKey(getCurrentIdentity()) !== journalKey) {
      alert("Local recovery data is unavailable. Deletion was not attempted.");
      return;
    }

    deletingPatientIds.current.add(id);
    setCloudSyncStatus(prev => ({ ...prev, [id]: "pending" }));
    let cloudDeleted = false;
    try {
      await runPatientDeletion(id, async () => {
        if (!activeRef.current || patientJournalKey(getCurrentIdentity()) !== journalKey) {
          throw new Error("Patient session changed");
        }
        await deletePatientFromSupabase(id, therapistId, isAdmin);
        cloudDeleted = true;
        deletionGeneration.current += 1;
        invalidatePatient(id);
        pendingRef.current.delete(id);
        conflictedIds.current.delete(id);
        const saved = await updatePatientsWithSave(prev => prev.filter(p => trimId(p.idNumber) !== id));
        if (!saved) {
          // The server deletion already succeeded. Do not retry an old upsert.
          alert("Cloud deletion completed, but local storage could not be verified. Do not close the app until recovery is checked.");
        }
        setCloudSyncStatus(prev => {
          const next = { ...prev };
          delete next[id];
          return next;
        });
        setSelectedPatientIdNumber(current => trimId(current) === id ? null : current);
        setEditingPatient(current => current && trimId(current.idNumber) === id ? null : current);
      });
    } catch {
      console.error("[patients] cloud deletion failed");
      setCloudSyncStatus(prev => ({ ...prev, [id]: "error" }));
      if (!cloudDeleted) alert("The patient was not deleted from the cloud. The local record was retained.");
    } finally {
      deletingPatientIds.current.delete(id);
    }
  };

  const handleExportPatients = (lang = "en") => {
    const he = lang === "he";
    const sessionIsCurrent = () => activeRef.current && Boolean(journalKey) &&
      localCacheReady.current && isPilotLoggedIn() &&
      patientJournalKey(getCurrentIdentity()) === journalKey;
    if (!sessionIsCurrent()) return;
    if (!window.confirm(he
      ? "קובץ JSON זה אינו מוצפן ועלול לכלול מידע רפואי מזהה. שמרו אותו רק במיקום מאובטח ומאושר. לגיבוי מומלץ להשתמש באפשרות הגיבוי המוצפן בהגדרות. להמשיך?"
      : "This JSON file is not encrypted and may contain identifiable medical information. Save it only in an approved secure location. For backup, use the encrypted backup option in Settings. Continue?")) return;
    if (!sessionIsCurrent()) return;
    const safe = filterPatientsByIdentity(getPatients(), identity.therapistId, identity.isAdmin)
      .map(normalizePatientPreserve);
    const json = JSON.stringify(safe, null, 2);
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);

    const a = document.createElement("a");
    a.href = url;
    a.download = "patients.json";
    document.body.appendChild(a);
    a.click();
    a.remove();

    URL.revokeObjectURL(url);
  };

  const handleImportPatients = (file) => {
    const sessionIsCurrent = () => activeRef.current && Boolean(journalKey) &&
      localCacheReady.current && journalReady.current && isPilotLoggedIn() &&
      patientJournalKey(getCurrentIdentity()) === journalKey;
    if (!file || !sessionIsCurrent()) return;

    // File content is not an authority for account ownership or sharing.
    // Preserve the permissions on existing visible records, and assign new
    // records only to the verified importing therapist. Reject hidden collisions.
    const saveImportedPatients = (incoming, ...clinicalMaps) => {
      if (!sessionIsCurrent()) return Promise.resolve(false);
      const scoped = incoming.map(patient => {
        const id = trimId(patient.idNumber);
        const existing = findPatientById(id);
        if (!id || (!existing && patientIdExists(id)) ||
            (existing && !filterPatientsByIdentity([existing], identity.therapistId, identity.isAdmin).length)) {
          throw new Error("Import scope unavailable");
        }
        return {
          ...patient,
          id: existing?.id || patient.id,
          therapistId: existing?.therapistId || identity.therapistId,
          allowedTherapists: existing ? ensureArray(existing.allowedTherapists) : [],
        };
      });
      return updatePatientsWithSave(prev => mergePatients(prev, scoped, ...clinicalMaps),
        scoped.map(patient => patient.idNumber));
    };

    const reader = new FileReader();
    reader.onload = async () => {
      if (!sessionIsCurrent()) return;
      try {
        const raw = String(reader.result || "");
        const json = JSON.parse(raw);

        const isFhirBundle =
          json && typeof json === "object" && json.resourceType === "Bundle" && Array.isArray(json.entry);

        if (!isFhirBundle) {
          const arr = Array.isArray(json)
            ? json
            : Array.isArray(json?.patients)
            ? json.patients
            : Array.isArray(json?.data)
            ? json.data
            : null;

          if (!arr) {
            alert("Invalid JSON file.");
            return;
          }

          const prepared = ensureArray(arr).map((p) =>
            normalizePatientPreserve({
              ...p,
              history: ensureArray(p?.history),
              reports: ensureArray(p?.reports),
              carePlans: ensureArray(p?.carePlans),
            })
          );

          const saved = await saveImportedPatients(prepared);
          if (saved && sessionIsCurrent()) alert("Patients imported successfully!");
          return;
        }

        const resources = json.entry.map((entry) => entry.resource).filter(Boolean);

        const patientResources = resources.filter((res) => res.resourceType === "Patient");
        const observationResources = resources.filter((res) => res.resourceType === "Observation");
        const diagnosticResources = resources.filter((res) => res.resourceType === "DiagnosticReport");
        const carePlanResources = resources.filter((res) => res.resourceType === "CarePlan");

        const importedPatients = patientResources.map(fromFhirPatient).map(normalizePatientPreserve);

        const historyByIdNumber = new Map();
        observationResources.forEach((obs) => {
          const ref = obs.subject?.reference || "";
          const match = ref.match(/^Patient\/(.+)$/);
          if (!match) return;
          const idNumber = trimId(match[1]);
          if (!idNumber) return;

          const list = historyByIdNumber.get(idNumber) || [];
          list.push({
            id: obs.id || safeUuid(),
            type: "transcription",
            title: obs.code?.text || "History item",
            date: obs.effectiveDateTime || "",
            summary:
              Array.isArray(obs.note) && obs.note[0]?.text ? obs.note[0].text : obs.valueString || "",
            audioData: null,
          });
          historyByIdNumber.set(idNumber, list);
        });

        const reportsByIdNumber = new Map();
        diagnosticResources.forEach((dr) => {
          const ref = dr.subject?.reference || "";
          const match = ref.match(/^Patient\/(.+)$/);
          if (!match) return;
          const idNumber = trimId(match[1]);
          if (!idNumber) return;

          const list = reportsByIdNumber.get(idNumber) || [];
          list.push({
            id: dr.id || safeUuid(),
            name: dr.code?.text || "Report",
            type: "report",
            date: dr.effectiveDateTime || "",
            uploadedAt: dr.effectiveDateTime || "",
            description: dr.conclusion || "",
          });
          reportsByIdNumber.set(idNumber, list);
        });

        const carePlansByIdNumber = new Map();
        carePlanResources.forEach((cp) => {
          const ref = cp.subject?.reference || "";
          const match = ref.match(/^Patient\/(.+)$/);
          if (!match) return;
          const idNumber = trimId(match[1]);
          if (!idNumber) return;

          const list = carePlansByIdNumber.get(idNumber) || [];
          list.push({
            id: cp.id || safeUuid(),
            title: cp.title || "Care Plan",
            name: cp.title || "Care Plan",
            description: cp.description || "",
            status: cp.status || "active",
            intent: cp.intent || "plan",
            createdAt: cp.period?.start || "",
            date: cp.period?.start || "",
          });
          carePlansByIdNumber.set(idNumber, list);
        });

        const saved = await saveImportedPatients(importedPatients, historyByIdNumber, reportsByIdNumber, carePlansByIdNumber);
        if (saved && sessionIsCurrent()) alert("Patients imported successfully!");
      } catch {
        console.error("[handleImportPatients] Failed");
        if (sessionIsCurrent()) alert("Import failed. Please check the file and try again.");
      }
    };

    reader.readAsText(file);
  };

  const handleSaveTranscription = async (idNumber, transcriptionText, audioData, entryId, protectExisting = false) => {
    const trimmedId = trimId(idNumber);
    const cleanText = (transcriptionText || "").trim();
    const cleanAudio = audioData || null;

    if (!trimmedId || !getPatients().some(p => trimId(p.idNumber) === trimmedId)) return false;
    if (!cleanText && !cleanAudio) return false;
    const historyId = typeof entryId === "string" && entryId.trim() ? entryId.trim() : safeUuid();
    // A restored checkpoint must never overwrite a different already-saved
    // history entry. Permit an identical retry to confirm a failed local write.
    const existingVisit = protectExisting ? ensureArray(getPatients().find(p => trimId(p.idNumber) === trimmedId)?.history)
      .find(item => item?.id === historyId) : null;
    if (existingVisit && (existingVisit.type !== "transcription" ||
        existingVisit.summary !== (cleanText || "Audio recording") || (existingVisit.audioData || null) !== cleanAudio)) return false;

    const now = new Date().toISOString();
    let updatedPatientRef = null;
    let newHistoryItemRef = null;

    const saved = await updatePatientsWithSave((prev) =>
      prev.map((p) => {
        if (trimId(p.idNumber) !== trimmedId) return p;

        const historyItem = existingVisit || {
          id: historyId,
          type: "transcription",
          title: "Treatment transcription",
          date: now,
          summary: cleanText || "Audio recording",
          audioData: cleanAudio,
        };

        newHistoryItemRef = historyItem;

        updatedPatientRef = normalizePatientPreserve({
          ...p,
          history: upsertClinicalEntry(p.history, historyItem),
        });

        return updatedPatientRef;
      }),
      [trimmedId]
    );

    if (!saved || !updatedPatientRef || !newHistoryItemRef) return false;
    if (!hasMedplumSession()) return true;

    // Sync separately from the locally confirmed save; a network delay must not block the visit workflow.
    void (async () => {
      try {
        const assertCurrent = () => {
          const current = findPatientById(trimmedId);
          if (!activeRef.current || patientJournalKey(getCurrentIdentity()) !== journalKey ||
              !current || current.id !== updatedPatientRef.id ||
              !filterPatientsByIdentity([current], identity.therapistId, identity.isAdmin).length) {
            throw new Error("Patient sync access changed");
          }
        };
        if (!syntheticAuth) await requirePatientMediaAccess(updatedPatientRef);
        assertCurrent();
        const medplumId = await ensureMedplumPatient(updatedPatientRef);
        assertCurrent();
        if (!medplumId) return;

        const subjectRef = `Patient/${medplumId}`;
        const historyKey = `${trimmedId}:history:${newHistoryItemRef.id}`;

        const observation = {
          resourceType: "Observation",
          status: "final",
          subject: { reference: subjectRef },
          effectiveDateTime: now,
          code: { text: newHistoryItemRef.title || "Treatment transcription" },
          note: cleanText ? [{ text: cleanText }] : [],
          identifier: [{ system: APP_IDENTIFIER_SYSTEM, value: historyKey }],
        };

        await createIfMissing("Observation", APP_IDENTIFIER_SYSTEM, historyKey, observation);

        assertCurrent();
        const attachment = await resolveAudioAttachment(cleanAudio, trimmedId);
        if (attachment?.data) {
          if (!syntheticAuth) await requirePatientMediaAccess(updatedPatientRef);
          assertCurrent();
          const mediaKey = `${trimmedId}:media:${newHistoryItemRef.id}`;
          try {
            await upsertPlayableMedia(subjectRef, mediaKey, attachment.contentType || "audio/webm", attachment.data, now);
          } catch {
            console.error("[handleSaveTranscription] Media upload failed");
          }
        }
      } catch {
        console.error("[handleSaveTranscription] Medplum sync failed");
      }
    })();
    return true;
  };

  const handleSaveReportEntry = async (idNumber, reportEntry) => {
    const trimmedId = trimId(idNumber);
    if (!trimmedId || !getPatients().some(p => trimId(p.idNumber) === trimmedId)) return false;

    const now = new Date().toISOString();

    const rep = {
      id: reportEntry?.id || safeUuid(),
      name: reportEntry?.name || "Report",
      type: reportEntry?.type || "report",
      description: reportEntry?.description || reportEntry?.summary || "",
      uploadedAt: reportEntry?.uploadedAt || reportEntry?.date || now,
      date: reportEntry?.date || reportEntry?.uploadedAt || now,
      pdfUrl: reportEntry?.pdfUrl || reportEntry?.url || "",
      ...reportEntry,
    };

    const repDescription = String(rep.description || "").trim();

    let updatedPatientRef = null;

    const saved = await updatePatientsWithSave((prev) =>
      prev.map((p) => {
        if (trimId(p.idNumber) !== trimmedId) return p;

        updatedPatientRef = normalizePatientPreserve({
          ...p,
          reports: upsertClinicalEntry(p.reports, rep),
          history: upsertClinicalEntry(p.history, {
            id: rep.id,
            type: "report",
            title: rep.name || "Report",
            date: rep.uploadedAt || now,
            summary: repDescription || "Report saved to patient.",
            audioData: null,
          }, item => item?.id === rep.id && item?.type === "report"),
        });

        return updatedPatientRef;
      }),
      [trimmedId]
    );

    if (!saved || !updatedPatientRef) return false;
    if (!hasMedplumSession()) return true;

    // A confirmed local report must not wait for an external FHIR request.
    void (async () => {
      try {
        const assertCurrent = () => {
          const current = findPatientById(trimmedId);
          if (!activeRef.current || patientJournalKey(getCurrentIdentity()) !== journalKey ||
              !current || current.id !== updatedPatientRef.id ||
              !filterPatientsByIdentity([current], identity.therapistId, identity.isAdmin).length) {
            throw new Error("Patient sync access changed");
          }
        };
        if (!syntheticAuth) await requirePatientMediaAccess(updatedPatientRef);
        assertCurrent();
        const medplumId = await ensureMedplumPatient(updatedPatientRef);
        assertCurrent();
        if (!medplumId) return;

        const subjectRef = `Patient/${medplumId}`;
        const dedupeKey = `${trimmedId}:report:${rep.id}`;

        const dr = reportToDiagnosticReport({ ...updatedPatientRef, medplumId }, rep, 0);
        dr.subject = { reference: subjectRef };
        dr.identifier = [
          ...(Array.isArray(dr.identifier) ? dr.identifier : []),
          { system: APP_IDENTIFIER_SYSTEM, value: dedupeKey },
        ];

        await createIfMissing("DiagnosticReport", APP_IDENTIFIER_SYSTEM, dedupeKey, dr);
      } catch {
        console.error("[handleSaveReportEntry] Medplum sync failed");
      }
    })();
    return true;
  };

  const handleAddReport = async (idNumber, reportMeta) => {
    return handleSaveReportEntry(idNumber, reportMeta);
  };

  const handleDeleteReport = (idNumber, reportId) => {
    const trimmedId = trimId(idNumber);
    if (!trimmedId || !reportId) return;

    let updatedPatientRef = null;

    updatePatientsWithSave((prev) =>
      prev.map((p) => {
        if (trimId(p.idNumber) !== trimmedId) return p;

        const nextReports = ensureArray(p.reports).filter((r) => r?.id !== reportId);
        const nextHistory = ensureArray(p.history).filter((h) => h?.id !== reportId || h?.type !== "report");

        updatedPatientRef = normalizePatientPreserve({
          ...p,
          reports: nextReports,
          history: nextHistory,
        });

        return updatedPatientRef;
      }),
      [trimmedId]
    );
  };

  const handleSaveCarePlanEntry = async (idNumber, carePlanEntry) => {
    const trimmedId = trimId(idNumber);
    if (!trimmedId) return;

    const now = new Date().toISOString();

    const cp = {
      id: carePlanEntry?.id || safeUuid(),
      title: carePlanEntry?.title || carePlanEntry?.name || "Care Plan",
      name: carePlanEntry?.name || carePlanEntry?.title || "Care Plan",
      description: carePlanEntry?.description || "",
      status: carePlanEntry?.status || "active",
      intent: carePlanEntry?.intent || "plan",
      createdAt: carePlanEntry?.createdAt || carePlanEntry?.date || now,
      date: carePlanEntry?.date || carePlanEntry?.createdAt || now,
      ...carePlanEntry,
    };

    let updatedPatientRef = null;

    updatePatientsWithSave((prev) =>
      prev.map((p) => {
        if (trimId(p.idNumber) !== trimmedId) return p;

        const historyItem = {
          id: cp.id,
          type: "careplan",
          title: cp.title,
          date: cp.createdAt,
          summary: cp.description || "Care plan saved.",
          audioData: null,
        };

        updatedPatientRef = normalizePatientPreserve({
          ...p,
          carePlans: upsertClinicalEntry(p.carePlans, cp),
          history: upsertClinicalEntry(p.history, historyItem, item => item?.id === cp.id && item?.type === "careplan"),
        });

        return updatedPatientRef;
      }),
      [trimmedId]
    );

    if (!hasMedplumSession() || !updatedPatientRef) return;

    try {
      const medplumId = await ensureMedplumPatient(updatedPatientRef);
      if (!medplumId) return;

      const subjectRef = `Patient/${medplumId}`;
      const dedupeKey = `${trimmedId}:careplan:${cp.id}`;

      const carePlan = carePlanItemToCarePlan({ ...updatedPatientRef, medplumId }, cp);
      carePlan.subject = { reference: subjectRef };
      carePlan.identifier = [{ system: APP_IDENTIFIER_SYSTEM, value: dedupeKey }];

      await createIfMissing("CarePlan", APP_IDENTIFIER_SYSTEM, dedupeKey, carePlan);
    } catch {
      console.error("[handleSaveCarePlanEntry] Medplum sync failed");
    }
  };

  const handleSyncPatientToMedplum = async (idNumber) => {
    const pid = trimId(idNumber);
    if (!pid) return;
    if (!hasMedplumSession()) {
      alert("Please sign in first.");
      return;
    }
    const patient = findPatientById(pid);
    if (!patient) return;
    try {
      const result = await syncPatientOnce(patient);
      if (result === "ok") alert("Patient synced to Medplum.");
    } catch {
      console.error("[handleSyncPatientToMedplum] Failed");
      alert("Failed to sync patient to Medplum. Please try again.");
    }
  };

  const handleSyncAllToMedplum = async () => {
    if (!hasMedplumSession()) {
      alert("Please sign in first.");
      return;
    }

    // Capture only which records were requested, not a replacement patient list.
    const requested = getPatients().map(p => ({
      idNumber: trimId(p.idNumber), id: p.id, epoch: patientEpoch(trimId(p.idNumber)),
    }));
    const confirmSync = confirm(
      `This will sync ${requested.length} patients and all their history/reports/care plans to Medplum. Continue?`
    );
    if (!confirmSync) return;

    let successCount = 0;
    let errorCount = 0;
    let skippedCount = 0;

    for (const target of requested) {
      const current = findPatientById(target.idNumber);
      if (!current || current.id !== target.id || patientEpoch(target.idNumber) !== target.epoch) {
        skippedCount++;
        continue;
      }

      try {
        const result = await syncPatientOnce(current);
        if (result === "ok") successCount++;
        else skippedCount++;
      } catch {
        errorCount++;
      }
    }

    const skippedSummary = skippedCount ? ` Skipped: ${skippedCount}.` : "";

    if (errorCount > 0) {
      console.error("[handleSyncAllToMedplum] Errors");
      alert(`Full sync finished. Success: ${successCount}. Failed: ${errorCount}.${skippedSummary}`);
      return;
    }

    alert(`Full sync finished. Success: ${successCount}.${skippedSummary}`);
  };

  const readDailyBackup = useCallback(async () => {
    if (!identity.therapistId || identity.therapistId === "local-therapist" ||
        patientJournalKey(getCurrentIdentity()) !== journalKey ||
        !isPilotLoggedIn()) {
      throw new Error("Backup session is unavailable");
    }
    if (await persistChainRef.current === false) throw new Error("Latest local save failed");
    await backupChainRef.current;
    const backup = await idbGet(`patients_daily_backup_v1:${journalKey}`);
    if (patientJournalKey(getCurrentIdentity()) !== journalKey ||
        !isPilotLoggedIn()) throw new Error("Backup session changed");
    const committed = committedBackupRef.current;
    if (!backup?.current || !committed || backupDayRef.current !== localBackupDay() ||
        JSON.stringify(backup.current.patients) !== JSON.stringify(committed.patients) ||
        JSON.stringify(backup.current.pending) !== JSON.stringify(committed.pending)) {
      throw new Error("Latest recovery checkpoint has not been verified");
    }
    return { ...backup, scope: journalKey };
  }, [identity.therapistId, journalKey]);

  const restoreDailyBackup = async (backup, previewOnly = true) => {
    if (!activeRef.current || !localCacheReady.current || !journalReady.current ||
        patientJournalKey(getCurrentIdentity()) !== journalKey ||
        !isPilotLoggedIn()) throw new Error("Recovery session unavailable");

    // Calculate the plan from the latest complete cache, not from UI props.
    const occupiedIds = new Set([
      ...cachedPatientsRef.current.map(p => trimId(p.idNumber)),
      ...getPatients().map(p => trimId(p.idNumber)),
      ...pendingRef.current.keys(),
    ]);
    const plan = planPatientBackupRecovery(backup, journalKey, identity, occupiedIds);
    const result = { added: plan.entries.length, skipped: plan.skipped };
    if (previewOnly || !plan.entries.length) return result;

    for (const entry of plan.entries) {
      const id = trimId(entry.patient.idNumber);
      pendingRef.current.set(id, entry);
      conflictedIds.current.add(id);
      cloudQueueRef.current.delete(id);
    }
    const next = setPatients(prev => [...prev, ...plan.entries.filter(e => !e.cloudMissing).map(e => e.patient)]);
    setQuarantinedCount(Array.from(pendingRef.current.values()).filter(e => e.cloudMissing).length);
    setCloudSyncStatus(prev => ({
      ...prev,
      ...Object.fromEntries(plan.entries.map(e => [trimId(e.patient.idNumber), "error"])),
    }));
    if (!await persistPatients(next)) {
      throw new Error("Restored records are in memory but local storage was not confirmed");
    }
    return result;
  };

  const cloudSyncStatusFor = (idNumber) => {
    const status = cloudSyncStatus[String(idNumber || "").trim()] ?? "idle";
    return status === "pending" && !isOnline ? "offline" : status;
  };

  return {
    patients,
    selectedPatient,
    selectedPatientFullName,
    editingPatient,
    localStorageStatus,
    cloudAccessReady,
    dailyBackupStatus,
    quarantinedCount,
    readDailyBackup,
    restoreDailyBackup,

    handleCreatePatient,
    handleAddPatient: handleCreatePatient,
    handleUpdatePatient,
    handleUpdatePatientInline,
    handleCancelEdit,
    handleEditPatient,

    handleDeletePatient,
    handleSelectPatient,

    handleExportPatients,
    handleImportPatients,

    handleSaveTranscription,

    handleAddReport,
    handleSaveReportEntry,
    handleDeleteReport,

    handleSaveCarePlanEntry,

    handleSyncPatientToMedplum,
    handleSyncAllToMedplum,

    cloudSyncStatusFor,
  };
}
