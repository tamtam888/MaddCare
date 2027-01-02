// A copied fixture artifact must not accept synthetic local identities on a
// public hostname. Unit-test mode is separately rejected by the Vite build.
export function permitsSyntheticAuth({ mode, isSupabaseConfigured, hostname }) {
  if (mode === "test") return true;
  return mode === "synthetic-test" && !isSupabaseConfigured &&
    ["localhost", "127.0.0.1", "[::1]"].includes(hostname);
}
