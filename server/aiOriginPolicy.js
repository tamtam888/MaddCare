// Browser-origin checks are defense in depth: bearer and patient authorization
// remain mandatory for every AI request, including non-browser callers.
export function createAiOriginPolicy({ configured, development = false } = {}) {
  const allowed = new Set();
  const entries = typeof configured === "string" && configured.trim() ? configured.split(",").map(s => s.trim()) : [];
  let invalid = false;
  for (const entry of entries) {
    let url;
    try { url = new URL(entry); } catch { invalid = true; break; }
    const local = development && url.protocol === "http:" &&
      ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) &&
      ["5173", "4173"].includes(url.port);
    if ((!local && url.protocol !== "https:") || url.hostname.includes("*") || url.username || url.password ||
        url.pathname !== "/" || url.search || url.hash) {
      invalid = true; break;
    }
    allowed.add(url.origin);
  }
  if (!invalid && development && entries.length === 0) {
    for (const host of ["localhost", "127.0.0.1", "[::1]"]) {
      for (const port of ["5173", "4173"]) allowed.add("http://" + host + ":" + port);
    }
  }
  const ready = !invalid && allowed.size > 0;
  return {
    ready,
    // Exact serialized Origin match; do not reflect arbitrary origins.
    allows(origin) { return ready && typeof origin === "string" && allowed.has(origin); },
    status(origin) { return !ready ? 503 : origin === undefined || allowed.has(origin) ? 200 : 403; },
  };
}

export function requireAiOrigin(policy) {
  return (req, res, next) => {
    res.setHeader("Cache-Control", "no-store");
    const status = policy.status(req.get("origin"));
    if (status === 200) return next();
    return res.status(status).json({ error: status === 503 ? "AI_ORIGIN_NOT_CONFIGURED" : "AI_ORIGIN_NOT_ALLOWED" });
  };
}
