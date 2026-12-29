// All encryption and decryption happen locally using Web Crypto.
const FORMAT = "maddcare-encrypted-backup";
const ITERATIONS = 600000;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

function toBase64(bytes) {
  const chunks = [];
  for (let i = 0; i < bytes.length; i += 8192) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + 8192)));
  }
  return btoa(chunks.join(""));
}

function fromBase64(value) {
  if (typeof value !== "string") throw new Error("Invalid backup encoding");
  return Uint8Array.from(atob(value), ch => ch.charCodeAt(0));
}

function validateCheckpoint(checkpoint) {
  if (checkpoint?.version !== 1 || !Array.isArray(checkpoint.current?.patients) ||
      checkpoint.current?.pending?.version !== 1 || !Array.isArray(checkpoint.current.pending.entries)) {
    throw new Error("Invalid recovery checkpoint");
  }
  if (checkpoint.previous != null && (!Array.isArray(checkpoint.previous.patients) ||
      checkpoint.previous.pending?.version !== 1 || !Array.isArray(checkpoint.previous.pending.entries))) {
    throw new Error("Invalid previous recovery checkpoint");
  }
}

async function deriveKey(passphrase, salt) {
  const material = await globalThis.crypto.subtle.importKey(
    "raw", encoder.encode(passphrase), "PBKDF2", false, ["deriveKey"]
  );
  return globalThis.crypto.subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations: ITERATIONS },
    material, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]
  );
}

// Shared authenticated-encryption envelope; each caller supplies its own
// format domain and validates its own payload.
export async function sealRecoveryPayload(format, payload, passphrase) {
  if (typeof passphrase !== "string" || passphrase.length < 16) {
    throw new Error("Use a backup passphrase of at least 16 characters");
  }
  const salt = globalThis.crypto.getRandomValues(new Uint8Array(16));
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(passphrase, salt);
  const encrypted = await globalThis.crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: encoder.encode(format + ":1") },
    key, encoder.encode(JSON.stringify(payload))
  );
  return { format, version: 1, iterations: ITERATIONS, salt: toBase64(salt),
    iv: toBase64(iv), ciphertext: toBase64(new Uint8Array(encrypted)) };
}

export async function openRecoveryPayload(format, envelope, passphrase) {
  if (envelope?.format !== format || envelope.version !== 1 || envelope.iterations !== ITERATIONS) {
    throw new Error("Unsupported encrypted backup format");
  }
  const salt = fromBase64(envelope.salt);
  const iv = fromBase64(envelope.iv);
  if (salt.length !== 16 || iv.length !== 12) throw new Error("Invalid backup parameters");
  const key = await deriveKey(passphrase, salt);
  const plaintext = await globalThis.crypto.subtle.decrypt(
    { name: "AES-GCM", iv, additionalData: encoder.encode(format + ":1") },
    key, fromBase64(envelope.ciphertext)
  );
  return JSON.parse(decoder.decode(plaintext));
}

export async function encryptPatientBackup(checkpoint, passphrase) {
  validateCheckpoint(checkpoint);
  return sealRecoveryPayload(FORMAT, checkpoint, passphrase);
}

export async function decryptPatientBackup(envelope, passphrase) {
  const checkpoint = await openRecoveryPayload(FORMAT, envelope, passphrase);
  validateCheckpoint(checkpoint);
  return checkpoint;
}

export function downloadEncryptedPatientBackup(envelope, day) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error("Invalid backup date");
  const blob = new Blob([JSON.stringify(envelope)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  try {
    link.href = url;
    link.download = `MaddCare-backup-${day}.encrypted.json`;
    document.body.appendChild(link);
    link.click();
  } finally {
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

export { toBase64, fromBase64 };
