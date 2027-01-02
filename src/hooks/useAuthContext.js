import { useCallback, useEffect, useMemo, useState } from "react";
import { currentPilotIdentity, syntheticAuth } from "../lib/pilotSession.js";

const ROLE_KEY = "mc_role";
const THERAPIST_ID_KEY = "mc_therapistId";
const ADMIN_FILTER_KEY = "mc_adminTherapistFilter";

function read(key, fallback) {
  try {
    const v = localStorage.getItem(key);
    return v == null ? fallback : v;
  } catch {
    return fallback;
  }
}

function write(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // ignore
  }
}

export function useAuthContext() {
  const [role, setRoleState] = useState(() => syntheticAuth ? read(ROLE_KEY, "therapist") : currentPilotIdentity()?.role || "therapist");
  const [therapistId, setTherapistIdState] = useState(() => syntheticAuth ? read(THERAPIST_ID_KEY, "local-therapist") : currentPilotIdentity()?.therapistId || "");
  const [adminTherapistFilter, setAdminTherapistFilterState] = useState(() => read(ADMIN_FILTER_KEY, "all"));

  useEffect(() => { if (syntheticAuth) write(ROLE_KEY, role); }, [role]);
  useEffect(() => { if (syntheticAuth) write(THERAPIST_ID_KEY, therapistId); }, [therapistId]);
  useEffect(() => write(ADMIN_FILTER_KEY, adminTherapistFilter), [adminTherapistFilter]);

  const isAdmin = useMemo(() => String(role).toLowerCase() === "admin", [role]);

  const setRole = useCallback((nextRole) => {
    if (!syntheticAuth) return;
    const r = String(nextRole || "therapist").toLowerCase();
    setRoleState(r);

    if (r !== "admin") {
      setAdminTherapistFilterState("all");
      if (!read(THERAPIST_ID_KEY, "")) setTherapistIdState("local-therapist");
    }
  }, []);

  const setTherapistId = useCallback((nextId) => {
    if (!syntheticAuth) return;
    setTherapistIdState(String(nextId || "local-therapist").trim() || "local-therapist");
  }, []);

  const setAdminTherapistFilter = useCallback((next) => {
    setAdminTherapistFilterState(String(next || "all"));
  }, []);

  return {
    role,
    therapistId,
    isAdmin,
    adminTherapistFilter,
    setRole,
    setTherapistId,
    setAdminTherapistFilter,
  };
}
