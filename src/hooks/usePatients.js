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

import { safeUuid, normalizePatientPreserve, mergePatients, cleanUpdate } from "../utils/patientModel.js";
import { KV_PATIENTS, loadPatientsFromLocalStorage, safeWriteLocalBackup, idbGet, idbSet } from "../utils/patientLocalStorage.js";

import { APP_IDENTIFIER_SYSTEM, createIfMissing, ensureMedplumPatient, resolveAudioAttachment, carePlanItemToCarePlan, upsertPlayableMedia } from "../utils/patientMedplumService.js";
import { getCurrentIdentity, filterPatientsByIdentity } from "../utils/patientIdentity.js";

import { loadPatientsFromSupabase, deletePatientFromSupabase } from "../utils/patientCloudService.js";

import { usePatientCloudSync } from "./usePatientCloudSync.js";
import { usePatientState } from "./usePatientState.js";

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

  const persistChainRef = useRef(Promise.resolve());

  const { cloudQueueRef, onlineRef, enqueueCloudUpsert } = usePatientCloudSync(setCloudSyncStatus);

  const persistPatients = useCallback((nextPatients) => {
    const safe = Array.isArray(nextPatients) ? nextPatients.map(normalizePatientPreserve) : [];

    persistChainRef.current = persistChainRef.current
      .then(async () => {
        try {
          await idbSet(KV_PATIENTS, safe);
        } catch (error) {
          console.error("[patients] local persistence failed", error);
        } finally {
          safeWriteLocalBackup(safe);
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    let cancelled = false;

    async function loadFromIdbOrMigrate() {
      // Determine identity once — used to filter cached data from previous sessions.
      const { therapistId: tid, isAdmin: adm } = getCurrentIdentity();

      try {
        const fromIdb = await idbGet(KV_PATIENTS);
        const arr = Array.isArray(fromIdb) ? fromIdb : null;

        if (arr && arr.length > 0) {
          const filtered = filterPatientsByIdentity(arr.map(normalizePatientPreserve), tid, adm);
          console.log(`[patients] IDB: ${arr.length} total → ${filtered.length} visible for therapist "${tid}"`);
          if (!cancelled) setPatients(filtered);
        } else {
          const fromLocal = loadPatientsFromLocalStorage();
          if (fromLocal.length > 0) {
            const filtered = filterPatientsByIdentity(fromLocal.map(normalizePatientPreserve), tid, adm);
            console.log(`[patients] localStorage: ${fromLocal.length} total → ${filtered.length} visible (migrating to IDB)`);
            await idbSet(KV_PATIENTS, fromLocal.map(normalizePatientPreserve));
            safeWriteLocalBackup(fromLocal);
            if (!cancelled) setPatients(filtered);
          } else {
            console.log("[patients] no local data found — starting empty");
            if (!cancelled) setPatients([]);
          }
        }
      } catch {
        const fromLocal = loadPatientsFromLocalStorage();
        const filtered = filterPatientsByIdentity(fromLocal.map(normalizePatientPreserve), tid, adm);
        console.log(`[patients] IDB error — localStorage fallback: ${filtered.length} visible for therapist "${tid}"`);
        if (!cancelled) setPatients(filtered);
      }
    }

    async function loadFromCloudAndMerge() {
      if (!isSupabaseConfigured) {
        console.warn("[patients] Supabase not configured — running in local-only mode");
        return;
      }

      // Read identity from localStorage — same source as useAuthContext.
      const currentTherapistId = (localStorage.getItem("mc_therapistId") || "").trim();
      const currentRole        = (localStorage.getItem("mc_role") || "therapist").trim();
      const currentIsAdmin     = currentRole === "admin";

      console.log(`[patients] cloud load — therapistId: "${currentTherapistId}", isAdmin: ${currentIsAdmin}`);

      try {
        const cloudPatients = await loadPatientsFromSupabase(currentTherapistId, currentIsAdmin);
        if (cancelled) return;

        console.log(`[patients] cloud returned ${cloudPatients.length} patient(s)`);
        if (import.meta.env.DEV) {
          console.log("[patients] cloud therapist_ids:", cloudPatients.map((p) => p?.therapistId || "(none)"));
        }

        // Build a fast-lookup set of IDs already in cloud.
        const cloudIdSet = new Set(cloudPatients.map((p) => trimId(p.idNumber)).filter(Boolean));

        setPatients((prev) => {
          // Filter the cached local set to the current therapist before merging.
          // This prevents IDB data from previous sessions bleeding into the merge.
          const filteredPrev = filterPatientsByIdentity(prev, currentTherapistId, currentIsAdmin);
          const merged = mergePatients(filteredPrev, cloudPatients);
          console.log(`[patients] merged (filtered local: ${filteredPrev.length}) + cloud → ${merged.length} visible`);
          persistPatients(merged);

          // Startup sync — push IDB-only patients to cloud so admin and other
          // devices can see them.  Catches patients created offline or when a
          // previous cloud upsert failed silently (e.g. RLS was blocking).
          // Only pushes the current user's visible (filtered) patients that are
          // absent from the cloud result, so therapist isolation is preserved.
          if (onlineRef.current) {
            const unsynced = filteredPrev.filter((p) => {
              const id = trimId(p.idNumber);
              return id && !cloudIdSet.has(id);
            });
            if (unsynced.length > 0) {
              console.log(`[patients] startup sync: ${unsynced.length} IDB-only patient(s) → cloud`);
              unsynced.forEach((p) => enqueueCloudUpsert(p));
            }
          }

          return merged;
        });
      } catch (e) {
        console.error("[patients] cloud load failed:", e);
      }
    }

    loadFromIdbOrMigrate().then(() => {
      if (!cancelled) loadFromCloudAndMerge();
    });

    return () => {
      cancelled = true;
    };
  }, [enqueueCloudUpsert, onlineRef, persistPatients, setPatients]);

  const selectedPatientFullName = selectedPatient
    ? [selectedPatient.firstName, selectedPatient.lastName].filter(Boolean).join(" ")
    : "";

  const updatePatientsWithSave = (updater) => {
    setPatients((prev) => {
      const updated = typeof updater === "function" ? updater(prev) : updater;
      const safe = Array.isArray(updated) ? updated.map(normalizePatientPreserve) : [];
      persistPatients(safe);
      return safe;
    });
  };

  const patientIdExists = (idNumber) => getPatients().some((p) => trimId(p.idNumber) === trimId(idNumber));

  async function syncOnePatientToMedplum(patient) {
    if (!hasMedplumSession()) throw new Error("No Medplum session");

    const idNumber = trimId(patient?.idNumber);
    if (!idNumber) throw new Error("Missing patient idNumber");

    let medplumId = patient.medplumId || null;
    medplumId = (await ensureMedplumPatient({ ...patient, medplumId: null })) || medplumId;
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

      await createIfMissing("Observation", APP_IDENTIFIER_SYSTEM, dedupeKey, baseObservation);

      const audioValue = item?.audioData || item?.audioId || "";
      const attachment = await resolveAudioAttachment(audioValue);
      if (attachment?.data) {
        const mediaKey = `${idNumber}:media:${itemId}`;
        try {
          await upsertPlayableMedia(
            subjectRef,
            mediaKey,
            attachment.contentType || "audio/webm",
            attachment.data,
            item?.date || new Date().toISOString()
          );
        } catch (e) {
          console.error("[syncOnePatientToMedplum] Media upload failed:", e);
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

      await createIfMissing("CarePlan", APP_IDENTIFIER_SYSTEM, dedupeKey, carePlan);
    }

    return medplumId;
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
      (localStorage.getItem("mc_therapistId") || "").trim() || "local-therapist";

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

    updatePatientsWithSave((prev) => [...prev, newPatient]);
    enqueueCloudUpsert(newPatient);

    setSelectedPatientIdNumber(idNumber);
    setEditingPatient(null);

    if (hasMedplumSession()) {
      try {
        const medplumId = await syncOnePatientToMedplum(newPatient);
        updatePatientsWithSave((prev) =>
          prev.map((p) =>
            trimId(p.idNumber) === idNumber
              ? {
                  ...p,
                  medplumId,
                  medplumSyncedAt: new Date().toISOString(),
                  medplumSyncStatus: "ok",
                }
              : p
          )
        );
      } catch {
        updatePatientsWithSave((prev) =>
          prev.map((p) =>
            trimId(p.idNumber) === idNumber ? { ...p, medplumSyncStatus: "error" } : p
          )
        );
      }
    }
  };

  const handleUpdatePatient = async (updatedPatient) => {
    if (!updatedPatient) return;

    const newIdNumber = trimId(updatedPatient.idNumber);
    const oldIdNumber =
      trimId(updatedPatient._originalIdNumber) || trimId(editingPatient?.idNumber) || newIdNumber;

    if (!newIdNumber && !oldIdNumber) {
      alert("ID number is required.");
      return;
    }

    const finalIdNumber = newIdNumber || oldIdNumber;

    if (
      newIdNumber &&
      oldIdNumber &&
      newIdNumber !== oldIdNumber &&
      getPatients().some((p) => {
        const pid = trimId(p.idNumber);
        return pid === newIdNumber && pid !== oldIdNumber;
      })
    ) {
      alert("Another patient already uses this ID number.");
      return;
    }

    const cleanedUpdate = cleanUpdate(updatedPatient);

    let updatedPatientRef = null;

    updatePatientsWithSave((prev) =>
      prev.map((p) => {
        const pid = trimId(p.idNumber);
        if (!pid) return p;

        const matches = pid === oldIdNumber || pid === newIdNumber;
        if (!matches) return p;

        updatedPatientRef = normalizePatientPreserve({
          ...p,
          ...cleanedUpdate,
          idNumber: finalIdNumber,
          id: p.id || finalIdNumber,
        });

        if (updatedPatientRef && "_originalIdNumber" in updatedPatientRef) {
          delete updatedPatientRef._originalIdNumber;
        }

        return updatedPatientRef;
      })
    );

    if (updatedPatientRef) enqueueCloudUpsert(updatedPatientRef);

    if (finalIdNumber) setSelectedPatientIdNumber(finalIdNumber);
    setEditingPatient(null);

    if (oldIdNumber && newIdNumber && oldIdNumber !== newIdNumber) {
      try {
        await deletePatientFromSupabase(oldIdNumber);
      } catch (e) {
        console.error("[Supabase delete old id] failed:", e);
      }
    }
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

    let updated = null;
    updatePatientsWithSave(prev => prev.map(p => {
      if (trimId(p.idNumber) !== idNumber) return p;
      updated = normalizePatientPreserve({ ...p, ...changes });
      return updated;
    }));
    if (updated) enqueueCloudUpsert(updated);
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
    if (!id) return;

    const { therapistId, isAdmin } = getCurrentIdentity();

    // Non-admin: block deletion of patients owned by a different therapist.
    if (!isAdmin) {
      const target = findPatientById(id);
      if (target) {
        const owner = (target?.therapistId || "").trim();
        if (owner && owner !== therapistId) {
          console.warn(`[patients] delete blocked — patient "${id}" belongs to "${owner}", current user is "${therapistId}"`);
          return;
        }
      }
    }

    // Do not allow a pending create/update to recreate a deleted record.
    // A server-confirmed deletion must occur before removing the visible copy.
    if (!isSupabaseConfigured || !onlineRef.current) {
      console.warn("[patients] deletion requires an online cloud confirmation");
      alert("Unable to delete while offline. Reconnect and try again.");
      return;
    }

    cloudQueueRef.current.delete(id);
    setCloudSyncStatus((prev) => ({ ...prev, [id]: "pending" }));

    try {
      await deletePatientFromSupabase(id, therapistId, isAdmin);
    } catch (error) {
      console.error("[patients] cloud deletion failed:", error);
      setCloudSyncStatus((prev) => ({ ...prev, [id]: "error" }));
      alert("The patient was not deleted from the cloud. Please retry.");
      return;
    }

    updatePatientsWithSave((prev) => prev.filter((p) => trimId(p.idNumber) !== id));
    setCloudSyncStatus((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });

    // Preserve any selection or editing session started while deletion was pending.
    setSelectedPatientIdNumber((current) => trimId(current) === id ? null : current);
    setEditingPatient((current) => current && trimId(current.idNumber) === id ? null : current);
  };

  const handleExportPatients = () => {
    const safe = ensureArray(patients).map(normalizePatientPreserve);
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
    if (!file) return;

    const reader = new FileReader();
    reader.onload = () => {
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

          updatePatientsWithSave((prev) => {
            const merged = mergePatients(prev, prepared);
            for (const p of ensureArray(prepared)) enqueueCloudUpsert(p);
            return merged;
          });

          alert("Patients imported successfully!");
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

        updatePatientsWithSave((prev) => {
          const merged = mergePatients(prev, importedPatients, historyByIdNumber, reportsByIdNumber, carePlansByIdNumber);
          for (const p of ensureArray(importedPatients)) enqueueCloudUpsert(p);
          return merged;
        });

        alert("Patients imported successfully!");
      } catch (error) {
        console.error("[handleImportPatients] Failed:", error);
        alert("Import failed. Check console for details.");
      }
    };

    reader.readAsText(file);
  };

  const handleSaveTranscription = async (idNumber, transcriptionText, audioData) => {
    const trimmedId = trimId(idNumber);
    const cleanText = (transcriptionText || "").trim();
    const cleanAudio = audioData || null;

    if (!trimmedId) return;
    if (!cleanText && !cleanAudio) return;

    const now = new Date().toISOString();
    let updatedPatientRef = null;
    let newHistoryItemRef = null;

    updatePatientsWithSave((prev) =>
      prev.map((p) => {
        if (trimId(p.idNumber) !== trimmedId) return p;

        const historyItem = {
          id: safeUuid(),
          type: "transcription",
          title: "Treatment transcription",
          date: now,
          summary: cleanText || "Audio recording",
          audioData: cleanAudio,
        };

        newHistoryItemRef = historyItem;

        updatedPatientRef = normalizePatientPreserve({
          ...p,
          history: [...ensureArray(p.history), historyItem],
        });

        return updatedPatientRef;
      })
    );

    if (updatedPatientRef) enqueueCloudUpsert(updatedPatientRef);

    if (!hasMedplumSession() || !updatedPatientRef || !newHistoryItemRef) return;

    try {
      const medplumId = await ensureMedplumPatient(updatedPatientRef);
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

      const attachment = await resolveAudioAttachment(cleanAudio);
      if (attachment?.data) {
        const mediaKey = `${trimmedId}:media:${newHistoryItemRef.id}`;
        try {
          await upsertPlayableMedia(subjectRef, mediaKey, attachment.contentType || "audio/webm", attachment.data, now);
        } catch (e) {
          console.error("[handleSaveTranscription] Media upload failed:", e);
        }
      }
    } catch (error) {
      console.error("[handleSaveTranscription] Medplum sync failed:", error);
    }
  };

  const handleSaveReportEntry = async (idNumber, reportEntry) => {
    const trimmedId = trimId(idNumber);
    if (!trimmedId) return;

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

    updatePatientsWithSave((prev) =>
      prev.map((p) => {
        if (trimId(p.idNumber) !== trimmedId) return p;

        updatedPatientRef = normalizePatientPreserve({
          ...p,
          reports: [...ensureArray(p.reports), rep],
          history: [
            ...ensureArray(p.history),
            {
              id: rep.id,
              type: "report",
              title: rep.name || "Report",
              date: rep.uploadedAt || now,
              summary: repDescription || "Report saved to patient.",
              audioData: null,
            },
          ],
        });

        return updatedPatientRef;
      })
    );

    if (updatedPatientRef) enqueueCloudUpsert(updatedPatientRef);

    if (!hasMedplumSession() || !updatedPatientRef) return;

    try {
      const medplumId = await ensureMedplumPatient(updatedPatientRef);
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
    } catch (error) {
      console.error("[handleSaveReportEntry] Medplum sync failed:", error);
    }
  };

  const handleAddReport = async (idNumber, reportMeta) => {
    await handleSaveReportEntry(idNumber, reportMeta);
  };

  const handleDeleteReport = (idNumber, reportId) => {
    const trimmedId = trimId(idNumber);
    if (!trimmedId || !reportId) return;

    let updatedPatientRef = null;

    updatePatientsWithSave((prev) =>
      prev.map((p) => {
        if (trimId(p.idNumber) !== trimmedId) return p;

        const nextReports = ensureArray(p.reports).filter((r) => r?.id !== reportId);
        const nextHistory = ensureArray(p.history).filter((h) => h?.id !== reportId);

        updatedPatientRef = normalizePatientPreserve({
          ...p,
          reports: nextReports,
          history: nextHistory,
        });

        return updatedPatientRef;
      })
    );

    if (updatedPatientRef) enqueueCloudUpsert(updatedPatientRef);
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
          carePlans: [...ensureArray(p.carePlans), cp],
          history: [...ensureArray(p.history), historyItem],
        });

        return updatedPatientRef;
      })
    );

    if (updatedPatientRef) enqueueCloudUpsert(updatedPatientRef);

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
    } catch (error) {
      console.error("[handleSaveCarePlanEntry] Medplum sync failed:", error);
    }
  };

  const handleSyncPatientToMedplum = async (idNumber) => {
    const pid = trimId(idNumber);
    if (!pid) return;

    if (!hasMedplumSession()) {
      alert("Please sign in first.");
      return;
    }

    updatePatientsWithSave((prev) =>
      prev.map((p) => (trimId(p.idNumber) === pid ? { ...p, medplumSyncStatus: "syncing" } : p))
    );

    const patient = findPatientById(pid);
    if (!patient) return;

    try {
      const medplumId = await syncOnePatientToMedplum(patient);

      updatePatientsWithSave((prev) =>
        prev.map((p) =>
          trimId(p.idNumber) === pid
            ? {
                ...p,
                medplumId,
                medplumSyncedAt: new Date().toISOString(),
                medplumSyncStatus: "ok",
              }
            : p
        )
      );

      alert("Patient synced to Medplum.");
    } catch (e) {
      console.error("[handleSyncPatientToMedplum] Failed:", e);
      updatePatientsWithSave((prev) =>
        prev.map((p) => (trimId(p.idNumber) === pid ? { ...p, medplumSyncStatus: "error" } : p))
      );
      alert("Failed to sync patient to Medplum. Check console.");
    }
  };

  const handleSyncAllToMedplum = async () => {
    if (!hasMedplumSession()) {
      alert("Please sign in first.");
      return;
    }

    // Capture only which records were requested, not a replacement patient list.
    const requested = getPatients().map(p => ({ idNumber: trimId(p.idNumber), id: p.id }));
    const confirmSync = confirm(
      `This will sync ${requested.length} patients and all their history/reports/care plans to Medplum. Continue?`
    );
    if (!confirmSync) return;

    let successCount = 0;
    let errorCount = 0;
    let skippedCount = 0;
    const errors = [];

    for (const target of requested) {
      const current = findPatientById(target.idNumber);
      if (!current || current.id !== target.id) {
        skippedCount++;
        continue;
      }

      // A completed request must not replace newer clinical or demographic data.
      // Do not insert a record that has been removed while awaiting the network.
      const patchSyncStatus = (patch) => {
        updatePatientsWithSave(prev => prev.map(p =>
          trimId(p.idNumber) === target.idNumber && p.id === target.id
            ? { ...p, ...patch }
            : p
        ));
      };

      patchSyncStatus({ medplumSyncStatus: "syncing" });
      try {
        const medplumId = await syncOnePatientToMedplum(current);
        patchSyncStatus({
          medplumId,
          medplumSyncedAt: new Date().toISOString(),
          medplumSyncStatus: "ok",
        });
        successCount++;
      } catch (e) {
        patchSyncStatus({ medplumSyncStatus: "error" });
        errorCount++;
        errors.push(e?.message || "Unknown error");
      }
    }

    const skippedSummary = skippedCount ? ` Skipped: ${skippedCount}.` : "";

    if (errorCount > 0) {
      console.error("[handleSyncAllToMedplum] Errors:", errors);
      alert(`Full sync finished. Success: ${successCount}. Failed: ${errorCount}.${skippedSummary} See console.`);
      return;
    }

    alert(`Full sync finished. Success: ${successCount}.${skippedSummary}`);
  };

  const cloudSyncStatusFor = (idNumber) =>
    cloudSyncStatus[String(idNumber || "").trim()] ?? 'idle';

  return {
    patients,
    selectedPatient,
    selectedPatientFullName,
    editingPatient,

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
