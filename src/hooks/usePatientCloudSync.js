import { useCallback, useEffect, useRef } from "react";
import { trimId } from "../utils/fhirPatient.js";
import { normalizePatientPreserve } from "../utils/patientModel.js";
import { upsertPatientBatch } from "../utils/patientCloudService.js";

export function usePatientCloudSync(setCloudSyncStatus, onAcknowledged) {
  const cloudQueueRef = useRef(new Map());
  const revisions = useRef(new Map());
  const onlineRef = useRef(typeof navigator !== "undefined" ? navigator.onLine : true);
  const timer = useRef(null);
  const running = useRef(false);

  const schedule = useCallback(function scheduleFlush() {
    clearTimeout(timer.current);
    timer.current = setTimeout(async () => {
      if (!onlineRef.current || running.current || !cloudQueueRef.current.size) return;
      running.current = true;
      const batch = Array.from(cloudQueueRef.current.values());
      const sentRevisions = new Map(revisions.current);
      cloudQueueRef.current.clear();
      revisions.current.clear();

      try {
        await upsertPatientBatch(batch);
        await onAcknowledged?.(batch.map(patient => ({
          patient,
          revision: sentRevisions.get(trimId(patient.idNumber)),
        })));
        setCloudSyncStatus(prev => {
          const next = { ...prev };
          for (const p of batch) {
            const id = trimId(p.idNumber);
            if (!cloudQueueRef.current.has(id)) next[id] = "ok";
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
        console.error("[patients] cloud sync failed", error);
        setCloudSyncStatus(prev => {
          const next = { ...prev };
          for (const p of batch) next[trimId(p.idNumber)] = "error";
          return next;
        });
        return;
      } finally {
        running.current = false;
      }
      if (cloudQueueRef.current.size) scheduleFlush();
    }, 900);
  }, [onAcknowledged, setCloudSyncStatus]);

  const enqueueCloudUpsert = useCallback((patient, revision) => {
    const id = trimId(patient?.idNumber);
    if (!id) return;
    cloudQueueRef.current.set(id, normalizePatientPreserve({ ...patient, idNumber: id }));
    revisions.current.set(id, revision);
    setCloudSyncStatus(prev => ({ ...prev, [id]: "pending" }));
    schedule();
  }, [schedule, setCloudSyncStatus]);

  useEffect(() => {
    const onOnline = () => { onlineRef.current = true; schedule(); };
    const onOffline = () => { onlineRef.current = false; };
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      clearTimeout(timer.current);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, [schedule]);

  return { cloudQueueRef, onlineRef, enqueueCloudUpsert };
}
