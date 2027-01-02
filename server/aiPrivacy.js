// Pure, shared client/server helper. No network, patient storage or credentials.
// Best-effort removal of known demographics and obvious identifier patterns;
// not a guarantee of anonymization. A person must review the outgoing content.
const MARK = "[REDACTED]";
const escapeRegex = value => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const normalize = value => String(value ?? "").normalize("NFKC").replace(/[\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g, "");
function knownIdentifiers(patient = {}) {
  patient = patient ?? {};
  const names = [patient.firstName, patient.lastName, patient.fullName,
    patient.patientName, [patient.firstName, patient.lastName].filter(Boolean).join(" ")];
  const values = [...names, patient.idNumber, patient.id, patient.patientId,
    patient.nationalId, patient.phone, patient.email, patient.street,
    patient.zipCode, patient.city, patient.dob, patient.dobText, patient.birthDate,
    patient.dateOfBirth, patient.birthDateTime];
  if (typeof patient.address === "string") values.push(patient.address);
  return [...new Set(values.map(normalize).map(value => value.trim()).filter(value => value.length >= 2))]
    .sort((a,b) => b.length-a.length);
}
export function redactClinicalText(value, patient) {
  let text = normalize(value);
  // Known names are matched even beside Hebrew prefixes. Replacing a clinical
  // word that happens to equal a name is possible; the preview allows review.
  for (const identifier of knownIdentifiers(patient)) {
    const flexible = identifier.split(/\s+/).map(escapeRegex).join("\\s+");
    text = text.replace(new RegExp(flexible,"giu"), MARK);
  }
  return text
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/giu, MARK)
    .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/giu, MARK)
    .replace(/\b(?:\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4})\b/gu, MARK)
    .replace(/(?<!\d)\+?\(?\d(?:[\s().-]*\d){6,}(?!\d)/gu, MARK)
    .replace(/https?:\/\/[^\s]+/giu, MARK);
}
// Call only on an existing allowlisted payload, never on the full patient object.
// Keys and booleans/numbers (visit ordinal, counts) remain unchanged.
export function redactClinicalPayload(value, patient) {
  if (typeof value === "string") return redactClinicalText(value, patient);
  if (Array.isArray(value)) return value.map(item => redactClinicalPayload(item, patient));
  if (value && typeof value === "object") return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, redactClinicalPayload(item, patient)]));
  return value;
}
