import { useCallback, useEffect, useRef } from "react";
import { trimId } from "../utils/fhirPatient.js";
import { normalizePatientPreserve } from "../utils/patientModel.js";
import { upsertPatientBatch } from "../utils/patientCloudService.js";

export function usePatientCloudSync(setCloudSyncStatus, onAcknowledged, reconcileBeforeSend = false, getQueuedBaseline, onReconciliationNeeded, prepareBatch) {
  const cloudQueueRef = useRef(new Map());
  const revisions = useRef(new Map());
  const onlineRef = useRef(typeof navigator !== "undefined" ? navigator.onLine : true);
  const timer = useRef(null);
  const running = useRef(false);
  const batchSettled = useRef(Promise.resolve());
  const deleting = useRef(new Set());
  const paused = useRef(reconcileBeforeSend);

  const schedule = useCallback(function scheduleFlush() {
    clearTimeout(timer.current);
    timer.current = setTimeout(async () => {
      if (paused.current || !onlineRef.current || running.current || !cloudQueueRef.current.size) return;
      const batch = Array.from(cloudQueueRef.current.values()).filter(
        patient => !deleting.current.has(trimId(patient.idNumber))
      );
      if (!batch.length) return;
      running.current = true;
      let resolveBatch;
      batchSettled.current = new Promise(resolve => { resolveBatch = resolve; });
      const sentRevisions = new Map();
      for (const patient of batch) {
        const id = trimId(patient.idNumber);
        sentRevisions.set(id, revisions.current.get(id));
        cloudQueueRef.current.delete(id);
        revisions.current.delete(id);
      }

      try {
        const baselines = new Map(batch.map(patient => {
          const id = trimId(patient.idNumber);
          return [id, getQueuedBaseline?.(id)];
        }));
        if (prepareBatch && (!await prepareBatch(baselines) || !onlineRef.current || paused.current)) {
          throw new Error("Cloud write could not be prepared safely");
        }
        await upsertPatientBatch(batch, baselines);
        const confirmed = await onAcknowledged?.(batch.map(patient => ({
          patient,
          revision: sentRevisions.get(trimId(patient.idNumber)),
        })));
        setCloudSyncStatus(prev => {
          const next = { ...prev };
          for (const p of batch) {
            const id = trimId(p.idNumber);
            if (!deleting.current.has(id) && !cloudQueueRef.current.has(id) &&
                (!(confirmed instanceof Set) || confirmed.has(id)) &&
                next[id] !== "saving" && next[id] !== "local-error") next[id] = "ok";
          }
          return next;
        });
      } catch (error) {
        for (const p of batch) {
          const id = trimId(p.idNumber);
          if (!cloudQueueRef.current.has(id)) {
            cloudQueueRef.current.set(id, p);
            revisions.current.set(id, sentRevisions.get(id));
          }
        }
        if (reconcileBeforeSend) {
          // A partial/ambiguous batch or a concurrent deletion requires a
          // fresh authoritative read. Do not retry the old write blindly.
          paused.current = true;
          onReconciliationNeeded?.();
        }
        console.error("[patients] cloud sync failed", error);
        setCloudSyncStatus(prev => {
          const next = { ...prev };
          for (const p of batch) {
            const id = trimId(p.idNumber);
            if (!deleting.current.has(id) && next[id] !== "saving" && next[id] !== "local-error") next[id] = "error";
          }
          return next;
        });
        return;
      } finally {
        running.current = false;
        resolveBatch();
      }
      if (cloudQueueRef.current.size) scheduleFlush();
    }, 900);
  }, [onAcknowledged, setCloudSyncStatus, reconcileBeforeSend, getQueuedBaseline, onReconciliationNeeded, prepareBatch]);

  const enqueueCloudUpsert = useCallback((patient, revision) => {
    const id = trimId(patient?.idNumber);
    if (!id) return;
    cloudQueueRef.current.set(id, normalizePatientPreserve({ ...patient, idNumber: id }));
    revisions.current.set(id, revision);
    setCloudSyncStatus(prev => ({ ...prev, [id]: "pending" }));
    schedule();
  }, [schedule, setCloudSyncStatus]);

  // Pause this record before waiting for an already-started batch. Other
  // records can continue syncing. Never discard queued changes on failure.
  const runPatientDeletion = useCallback(async (id, operation) => {
    if (!id || deleting.current.has(id)) return false;
    deleting.current.add(id);
    try {
      await batchSettled.current;
      if (!onlineRef.current) throw new Error("Deletion requires an online connection");
      await operation();
      cloudQueueRef.current.delete(id);
      revisions.current.delete(id);
      return true;
    } finally {
      deleting.current.delete(id);
      if (cloudQueueRef.current.size) schedule();
    }
  }, [schedule]);

  const pauseCloudSync = useCallback(() => {
    paused.current = true;
    clearTimeout(timer.current);
  }, []);

  const resumeCloudSync = useCallback(() => {
    if (!onlineRef.current) return;
    paused.current = false;
    schedule();
  }, [schedule]);

  const waitForCloudIdle = useCallback(() => batchSettled.current, []);

  const clearCloudQueue = useCallback(() => {
    cloudQueueRef.current.clear();
    revisions.current.clear();
  }, []);

  useEffect(() => {
    const onOnline = () => {
      onlineRef.current = true;
      if (reconcileBeforeSend) pauseCloudSync();
      else schedule();
    };
    const onOffline = () => {
      onlineRef.current = false;
      if (reconcileBeforeSend) pauseCloudSync();
    };
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      clearTimeout(timer.current);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, [schedule, reconcileBeforeSend, pauseCloudSync]);

  return { cloudQueueRef, onlineRef, enqueueCloudUpsert, runPatientDeletion,
    pauseCloudSync, resumeCloudSync, waitForCloudIdle, clearCloudQueue };
}
