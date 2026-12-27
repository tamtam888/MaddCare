// Server-only, isolated review candidate. Not a login system or deployed route.
// Both sides must authenticate independently using the reviewed MedicalCare Auth.
import { createHash, randomBytes } from "node:crypto";

const TTL_MS = 60_000;
const patientPattern = /^[A-Za-z0-9_-]{1,128}$/;
const codePattern = /^[A-Za-z0-9_-]{43}$/;
const modes = new Set(["intake", "progress", "exercise"]);
const languages = new Set(["he", "en"]);
const deny = status => ({ ok: false, status });
const digest = code => createHash("sha256").update(code, "ascii").digest("hex");

// Store runs server-side. consume must atomically delete and return only a
// matching, unexpired record, even across server instances. No in-memory fallback.
export function createHandoff({ authorize, store, destination, enabled = false } = {}) {
  let target;
  try {
    const url = new URL(destination);
    if (url.protocol === "https:" && !url.username && !url.password &&
        !url.search && !url.hash && url.pathname === "/handoff" &&
        url.port === "") target = url.href;
  } catch { /* Fail closed on invalid configuration. */ }

  const ready = enabled === true && target && typeof authorize === "function" &&
    ["insert", "find", "consume"].every(key => typeof store?.[key] === "function");

  const validate = async (authorization, patientId) => {
    // Every current launch opens video tools. Require current consent, even
    // for intake/progress, as in the existing UI; media endpoints recheck it.
    const result = await authorize({ authorization, patientId, operation: "capture" });
    if (!result?.ok || result.patientId !== patientId ||
        typeof result.actor?.userId !== "string" || !result.actor.userId ||
        !["admin", "therapist"].includes(result.actor.role) ||
        !/^\d{9}$/.test(result.actor.therapistId ?? "")) return null;
    return result.actor;
  };

  return {
    async issue({ authorization, patientId, mode, lang } = {}) {
      if (!ready) return deny(503);
      if (typeof patientId !== "string" || !patientPattern.test(patientId) ||
          !modes.has(mode) || !languages.has(lang)) return deny(400);
      try {
        const actor = await validate(authorization, patientId);
        if (!actor) return deny(403);
        const code = randomBytes(32).toString("base64url");
        const expiresAt = Date.now() + TTL_MS;
        const created = await store.insert({
          digest: digest(code), userId: actor.userId, therapistId: actor.therapistId,
          patientId, mode, lang, expiresAt,
        });
        if (created !== true) return deny(503);
        // Fragment is excluded from HTTP requests. Receiver must remove it
        // with history.replaceState before loading third-party resources.
        // No bearer token, patient ID/name, identity or membership in this URL.
        const url = new URL(target);
        url.hash = new URLSearchParams({ code }).toString();
        return { ok: true, url: url.href, expiresAt };
      } catch { return deny(503); }
    },

    async redeem({ authorization, code } = {}) {
      if (!ready) return deny(503);
      if (typeof code !== "string" || !codePattern.test(code)) return deny(400);
      try {
        const hash = digest(code);
        const record = await store.find(hash);
        if (!record || !Number.isFinite(record.expiresAt) || record.expiresAt <= Date.now() ||
            !patientPattern.test(record.patientId) || !modes.has(record.mode) ||
            !languages.has(record.lang)) return deny(403);
        // Never trust the receiver's URL, user ID, role, or patient claims.
        // Reauthorize the stored patient under the receiver's verified session.
        const actor = await validate(authorization, record.patientId);
        if (!actor || actor.userId !== record.userId || actor.therapistId !== record.therapistId) return deny(403);
        // Atomic compare-and-delete with database clock expiry. Rechecking after
        // the await prevents an expired record from being passed to the client.
        const consumed = await store.consume(hash, record);
        if (consumed !== true || record.expiresAt <= Date.now()) return deny(403);
        return { ok: true, patientId: record.patientId, mode: record.mode, lang: record.lang };
      } catch { return deny(503); }
    },
  };
}
