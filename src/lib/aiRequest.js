import { supabase } from "./supabase";
import { currentPilotIdentityEpoch, requireClinicalPilotIdentity } from "./pilotSession";

// The payload has already been reviewed and redacted by its caller.
export async function sendAuthenticatedAiRequest(endpoint, options, {
  getSession = () => supabase.auth.getSession(), getIdentity = requireClinicalPilotIdentity,
  getEpoch = currentPilotIdentityEpoch, fetchImpl = globalThis.fetch,
  origin = window.location.origin, allowLoopback = import.meta.env.DEV,
  trustedOrigin = import.meta.env.VITE_AI_TRUSTED_ORIGIN,
} = {}) {
  const url = new URL(endpoint, origin);
  const loopback = allowLoopback && url.protocol === "http:" && url.port === "3001" &&
    ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if ((!loopback && url.protocol !== "https:") || url.username || url.password || url.search || url.hash ||
      !["/api/ai/improve-visit", "/api/ai/treatment-report"].includes(url.pathname)) {
    throw new Error("Invalid AI service endpoint");
  }
  if (!loopback) {
    let approved;
    try { approved = new URL(String(trustedOrigin ?? "").trim()); } catch { /* Missing trust config fails closed. */ }
    if (!approved || approved.protocol !== "https:" || approved.hostname.includes("*") || approved.username || approved.password ||
        approved.pathname !== "/" || approved.search || approved.hash || approved.origin !== url.origin) {
      throw new Error("Unapproved AI service origin");
    }
  }
  const { patientAccessId, ...requestOptions } = options;
  if (typeof patientAccessId !== "string" || !/^[A-Za-z0-9_-]{3,80}$/.test(patientAccessId)) {
    throw new Error("Verified patient scope required");
  }
  const identity = getIdentity();
  const epoch = getEpoch();
  const { data, error } = await getSession();
  const session = data?.session;
  const assertCurrent = () => {
    if (options.signal?.aborted) throw new DOMException("Request cancelled", "AbortError");
    if (getEpoch() !== epoch || getIdentity().userId !== identity.userId) throw new Error("Clinical session changed");
  };
  assertCurrent();
  if (error || !session?.access_token || session.user?.id !== identity.userId ||
      !Number.isFinite(Number(session.expires_at)) || Number(session.expires_at) * 1000 <= Date.now()) {
    throw new Error("Verified clinical session required");
  }
  const response = await fetchImpl(url.href, {
    ...requestOptions, method: "POST", credentials: "omit", redirect: "error", cache: "no-store",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + session.access_token, "X-MedicalCare-Patient": patientAccessId },
  });
  assertCurrent();
  return response;
}

// Existing component tests use a mocked transport; no bypass is compiled
// into the production or dedicated synthetic browser build.
export function fetchReviewedAi(endpoint, options) {
  if (import.meta.env.MODE === "test" && !import.meta.env.PROD) {
    const { patientAccessId, ...requestOptions } = options;
    return fetch(endpoint, { ...requestOptions, headers: { ...requestOptions.headers, "X-MedicalCare-Patient": patientAccessId } });
  }
  return sendAuthenticatedAiRequest(endpoint, options);
}
