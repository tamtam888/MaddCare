import { useCallback, useEffect, useRef } from "react";
import { trimId } from "../utils/fhirPatient.js";
import { normalizePatientPreserve } from "../utils/patientModel.js";
import { upsertPatientBatch } from "../utils/patientCloudService.js";

export function usePatientCloudSync(setCloudSyncStatus) {
  const cloudQueueRef = useRef(new Map());
  const onlineRef = useRef(typeof navigator !== "undefined" ? navigator.onLine : true);
  const timer = useRef(null);
  const running = useRef(false);

  const schedule = useCallback(function scheduleFlush() {
    clearTimeout(timer.current);
    timer.current = setTimeout(async () => {
    if (!onlineRef.current || running.current || !cloudQueueRef.current.size) return;
    running.current = true;
    const batch = Array.from(cloudQueueRef.current.values());
    cloudQueueRef.current.clear();
    try {
      await upsertPatientBatch(batch);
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
        if (!cloudQueueRef.current.has(id)) cloudQueueRef.current.set(id, p);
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
  }, [setCloudSyncStatus]);

  const enqueueCloudUpsert = useCallback((patient) => {
    const id = trimId(patient?.idNumber);
    if (!id) return;
    cloudQueueRef.current.set(id, normalizePatientPreserve({ ...patient, idNumber: id }));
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
