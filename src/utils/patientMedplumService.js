import { trimId, toFhirPatient, hasMedplumSession, ID_SYSTEM } from "./fhirPatient.js";
import { medplum } from "../medplumClient";
import { loadAudioBlob } from "./audioStorage";

const APP_IDENTIFIER_SYSTEM = "https://medicalcare.app/identifiers";

async function findByIdentifier(resourceType, identifierSystem, identifierValue) {
  try {
    const bundle = await medplum.search(resourceType, {
      identifier: `${identifierSystem}|${identifierValue}`,
      _count: 1,
    });
    return bundle?.entry?.[0]?.resource || null;
  } catch {
    return null;
  }
}

async function createIfMissing(resourceType, identifierSystem, identifierValue, resource) {
  const existing = await findByIdentifier(resourceType, identifierSystem, identifierValue);
  if (existing?.id) return existing;
  return await medplum.createResource(resource);
}

async function ensureMedplumPatient(patient) {
  if (!hasMedplumSession()) return null;

  const idNumber = trimId(patient?.idNumber);
  if (!idNumber) return null;

  if (patient?.medplumId) return patient.medplumId;

  try {
    const searchBundle = await medplum.search("Patient", {
      identifier: `${ID_SYSTEM}|${idNumber}`,
    });
    const existing = searchBundle.entry?.[0]?.resource;

    const baseFhir = toFhirPatient(patient);

    if (existing?.id) {
      try {
        const updated = await medplum.updateResource({
          ...existing,
          ...baseFhir,
          id: existing.id,
        });
        return updated?.id || existing.id;
      } catch {
        return existing.id;
      }
    }

    try {
      const created = await medplum.createResource(baseFhir);
      return created?.id || null;
    } catch {
      return null;
    }
  } catch {
    return null;
  }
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

async function resolveAudioAttachment(audioValue) {
  if (!audioValue) return null;

  const direct = extractAudioAttachmentFromDataUrl(audioValue);
  if (direct?.data) return direct;

  const idCandidate = String(audioValue || "").trim();
  if (!idCandidate) return null;

  try {
    const blob = await loadAudioBlob(idCandidate);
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

  const nextMedia = {
    ...savedMedia,
    content: {
      contentType: ct,
      url: `Binary/${binary?.id}`,
    },
  };

  return await medplum.updateResource({ ...nextMedia, id: savedMedia.id });
}


export { APP_IDENTIFIER_SYSTEM, createIfMissing, ensureMedplumPatient, resolveAudioAttachment, carePlanItemToCarePlan, upsertPlayableMedia };
