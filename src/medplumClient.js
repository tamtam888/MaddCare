import { MedplumClient } from "@medplum/core";
import { createBoundMedplumClient } from "./lib/boundMedplumClient";
import { currentPilotIdentityEpoch, requireClinicalPilotIdentity, syntheticAuth } from "./lib/pilotSession";

const baseUrl =
  import.meta.env.VITE_MEDPLUM_BASE_URL?.replace(/\/$/, "") || "https://api.medplum.com";

const clientId = import.meta.env.VITE_MEDPLUM_CLIENT_ID || "";

const redirectUri =
  import.meta.env.VITE_MEDPLUM_REDIRECT_URI || `${window.location.origin}/`;

const raw = new MedplumClient({
  baseUrl,
  clientId,
  redirectUri,
});

export const medplum = syntheticAuth ? raw : createBoundMedplumClient(raw, {
  getIdentity: () => {
    try { return requireClinicalPilotIdentity(); } catch { return null; }
  },
  getEpoch: currentPilotIdentityEpoch,
});

if (!syntheticAuth && typeof window !== "undefined") {
  window.addEventListener("mc-pilot-locked", () => { void medplum.signOut().catch(() => {}); });
}

if (import.meta.env.DEV) {
  console.log("Medplum config:", { baseUrl, clientId, redirectUri });
  if (!clientId) console.warn("Missing VITE_MEDPLUM_CLIENT_ID in .env");

}
