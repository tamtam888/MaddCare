import { trimId, toFhirPatient, hasMedplumSession, ID_SYSTEM } from "./fhirPatient.js";
import { medplum } from "../medplumClient";
import { loadAudioBlob } from "./audioStorage";

const APP_IDENTIFIER_SYSTEM = "https://medicalcare.app/identifiers";

// Never interpret a failed or ambiguous search as permission to create or
// reuse a resource. An FHIR identifier is not an authorization boundary;
// server-side AccessPolicy and trusted account binding are separate gates.
const validFhirId = id => typeof id === "string" && /^[A-Za-z0-9.-]{1,64}$/.test(id);
const hasIdentifier = (resource, system, value) =>
  Array.isArray(resource?.identifier) && resource.identifier.some(i => i?.system === system && i?.value === value);

function assertResource(resource, resourceType, identifierSystem, identifierValue, expectedId) {
  if (resource?.resourceType !== resourceType || !validFhirId(resource.id) ||
      !hasIdentifier(resource, identifierSystem, identifierValue) ||
      (expectedId && resource.id !== expectedId)) {
    throw new Error("Medplum resource identity could not be verified");
  }
}

function assertSubject(resource, subjectRef) {
  if (!/^Patient\/[A-Za-z0-9.-]{1,64}$/.test(subjectRef ?? "") ||
      resource?.subject?.reference !== subjectRef) {
    throw new Error("Medplum patient reference could not be verified");
  }
}

async function findByIdentifier(resourceType, identifierSystem, identifierValue) {
  let bundle;
  try {
    bundle = await medplum.search(resourceType, {
      identifier: `${identifierSystem}|${identifierValue}`,
      _count: 2,
    });
  } catch {
    throw new Error("Medplum resource lookup failed");
  }
  if (bundle?.resourceType !== "Bundle" || bundle.type !== "searchset" ||
      (bundle.entry !== undefined && !Array.isArray(bundle.entry)) ||
      (bundle.link !== undefined && !Array.isArray(bundle.link))) {
    throw new Error("Medplum lookup response could not be verified");
  }
  const entries = bundle.entry ?? [];
  if (entries.length > 1 || bundle.link?.some(link => link?.relation === "next") ||
      (bundle.total !== undefined && bundle.total !== entries.length)) {
    throw new Error("Medplum resource lookup is ambiguous");
  }
  if (!entries.length) return null;
  const resource = entries[0]?.resource;
  assertResource(resource, resourceType, identifierSystem, identifierValue);
  return resource;
}

async function createIfMissing(resourceType, identifierSystem, identifierValue, resource) {
  const subject = resource?.subject?.reference;
  if (resource?.resourceType !== resourceType || !hasIdentifier(resource, identifierSystem, identifierValue)) {
    throw new Error("Medplum request identity could not be verified");
  }
  assertSubject(resource, subject);
  const existing = await findByIdentifier(resourceType, identifierSystem, identifierValue);
  if (existing) {
    assertSubject(existing, subject);
    return existing;
  }
  const created = await medplum.createResource(resource);
  assertResource(created, resourceType, identifierSystem, identifierValue);
  assertSubject(created, subject);
  return created;
}

async function ensureMedplumPatient(patient, { refresh = false } = {}) {
  if (!hasMedplumSession()) return null;

  const idNumber = trimId(patient?.idNumber);
  if (!idNumber) return null;

  const cachedId = patient?.medplumId || null;
  const existing = await findByIdentifier("Patient", ID_SYSTEM, idNumber);
  // A stored ID is only a hint. Missing, mismatched or inaccessible remote
  // records require reconciliation, never a new patient or an old-ID fallback.
  if (cachedId && (!existing || existing.id !== cachedId)) {
    throw new Error("Medplum patient link requires review");
  }
  if (cachedId && !refresh) return existing.id;

  const baseFhir = toFhirPatient({ ...patient, medplumId: null });
  if (existing) {
    const updated = await medplum.updateResource({
      ...existing,
      ...baseFhir,
      id: existing.id,
      // Preserve any unrelated identifiers already attached to the same record.
      identifier: existing.identifier,
    });
    assertResource(updated, "Patient", ID_SYSTEM, idNumber, existing.id);
    return updated.id;
  }

  const created = await medplum.createResource(baseFhir);
  assertResource(created, "Patient", ID_SYSTEM, idNumber);
  return created.id;
}

function extractAudioAttachmentFromDataUrl(audioData) {
  if (!audioData) return null;

  const value = String(audioData);
  if (!value.startsWith("data:")) return null;

  const parts = value.split(",");
  if (parts.length < 2) return null;

  const meta = parts[0];
  const base64 = parts[1];
  if (!base64) return null;

  const metaAfterPrefix = meta.split(":")[1] || "";
  const contentType = metaAfterPrefix.split(";")[0] || "audio/webm";

  return { contentType, data: base64 };
}

function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("FileReader failed"));
    reader.onload = () => resolve(String(reader.result || ""));
    reader.readAsDataURL(blob);
  });
}

async function resolveAudioAttachment(audioValue, patientKey) {
  if (!audioValue) return null;

  const direct = extractAudioAttachmentFromDataUrl(audioValue);
  if (direct?.data) return direct;

  const idCandidate = String(audioValue || "").trim();
  if (!idCandidate) return null;

  try {
    const blob = await loadAudioBlob(idCandidate, patientKey);
    if (!blob) return null;

    const dataUrl = await blobToDataUrl(blob);
    const fromDataUrl = extractAudioAttachmentFromDataUrl(dataUrl);
    if (fromDataUrl?.data) return fromDataUrl;

    return null;
  } catch {
    return null;
  }
}

function carePlanItemToCarePlan(patient, carePlanItem) {
  const now = new Date().toISOString();
  const createdAt = carePlanItem?.createdAt || carePlanItem?.date || now;

  const status = carePlanItem?.status || "active";
  const intent = carePlanItem?.intent || "plan";
  const title = carePlanItem?.title || carePlanItem?.name || "Care Plan";
  const description = carePlanItem?.description || "";

  return {
    resourceType: "CarePlan",
    status,
    intent,
    subject: patient?.medplumId ? { reference: `Patient/${patient.medplumId}` } : undefined,
    period: { start: createdAt },
    title,
    description,
  };
}

function base64ToUint8Array(base64) {
  const cleaned = String(base64 || "").replace(/\s/g, "");
  if (!cleaned) return new Uint8Array();
  const binaryString = atob(cleaned);
  const len = binaryString.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  return bytes;
}

async function upsertPlayableMedia(subjectRef, mediaKey, contentType, base64Data, createdDateTime) {
  const existing = await findByIdentifier("Media", APP_IDENTIFIER_SYSTEM, mediaKey);
  if (existing) assertSubject(existing, subjectRef);
  assertSubject({ subject: { reference: subjectRef } }, subjectRef);
  const ct = contentType || "audio/webm";
  const safeData = String(base64Data || "").trim();

  if (existing?.id && existing?.content?.url && !String(existing.content.url).startsWith("data:")) {
    return existing;
  }

  if (!safeData) {
    return existing || null;
  }

  const baseMedia = {
    ...(existing?.id ? existing : { resourceType: "Media" }),
    status: "completed",
    subject: { reference: subjectRef },
    createdDateTime: createdDateTime || new Date().toISOString(),
    identifier: [
      ...(Array.isArray(existing?.identifier) ? existing.identifier : []),
      ...(existing?.identifier?.some?.((i) => i?.system === APP_IDENTIFIER_SYSTEM && i?.value === mediaKey)
        ? []
        : [{ system: APP_IDENTIFIER_SYSTEM, value: mediaKey }]),
    ],
  };

  const savedMedia = existing?.id
    ? await medplum.updateResource({ ...baseMedia, id: existing.id })
    : await medplum.createResource(baseMedia);

  assertResource(savedMedia, "Media", APP_IDENTIFIER_SYSTEM, mediaKey, existing?.id);
  assertSubject(savedMedia, subjectRef);

  const bytes = base64ToUint8Array(safeData);
  if (!bytes || bytes.length === 0) {
    return savedMedia;
  }

  const blob = new Blob([bytes], { type: ct });

  const binary = await medplum.createBinary(
    {
      data: blob,
      contentType: ct,
      filename: "audio.webm",
    },
    {
      headers: {
        "X-Security-Context": `Media/${savedMedia.id}`,
      },
    }
  );

  if (!validFhirId(binary?.id)) throw new Error("Medplum binary identity could not be verified");

  const nextMedia = {
    ...savedMedia,
    content: {
      contentType: ct,
      url: `Binary/${binary?.id}`,
    },
  };

  const updated = await medplum.updateResource({ ...nextMedia, id: savedMedia.id });
  assertResource(updated, "Media", APP_IDENTIFIER_SYSTEM, mediaKey, savedMedia.id);
  assertSubject(updated, subjectRef);
  return updated;
}


export { APP_IDENTIFIER_SYSTEM, createIfMissing, ensureMedplumPatient, resolveAudioAttachment, carePlanItemToCarePlan, upsertPlayableMedia };
