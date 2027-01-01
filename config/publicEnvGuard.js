// Vite exposes VITE_ variables to browser code. Guard obvious secret names
// before either the development server or production build starts.
// This is a name-based defense in depth, not a secret scanner or key validator.
const forbidden = /(?:^|_)(?:SECRET|PASSWORD|PRIVATE_KEY|SERVICE_ROLE|OPENAI_API_KEY)(?:_|$)/i;

export function assertSafeBrowserEnv(keys) {
  const unsafe = [...new Set(keys.filter(key => typeof key === "string" &&
    key.startsWith("VITE_") && forbidden.test(key.slice(5))))].sort();
  if (unsafe.length) {
    // Only variable names, never values, may appear in build logs.
    throw new Error("Unsafe browser environment variable name(s): " + unsafe.join(", ") +
      ". Move secrets to server-only configuration before starting Vite.");
  }
}

// Test identities bypass the clinical authentication boundary by design.
// Do not let a test-mode artifact or the clinical app masquerade as a hosted
// portfolio demo. The existing separate demo must first obtain its own
// synthetic-only data boundary.
export function assertIsolatedBuild({ mode, command, browserEnv, hostEnv }) {
  const hosted = ["VERCEL", "VERCEL_ENV", "VERCEL_TARGET_ENV", "VERCEL_GIT_COMMIT_REF"]
    .some(key => Boolean(hostEnv[key]));
  if (mode === "portfolio-demo" || (hosted && hostEnv.VERCEL_GIT_COMMIT_REF === "portfolio-demo")) {
    throw new Error("Portfolio demo isolation has not been approved for this clinical build.");
  }
  if (mode === "test" && command === "build") {
    throw new Error("Unit-test authentication mode cannot produce an application build.");
  }
  if (mode !== "synthetic-test") return;
  if (hosted) {
    throw new Error("Synthetic authentication fixtures cannot be built on Vercel.");
  }
  // Deny all non-empty browser configuration, not just known service names,
  // so a new integration cannot accidentally inherit a clinical endpoint.
  const configured = Object.keys(browserEnv).filter(key =>
    key.startsWith("VITE_") && browserEnv[key] !== undefined && browserEnv[key] !== "").sort();
  if (configured.length) {
    throw new Error("Synthetic test build requires empty browser configuration: " + configured.join(", "));
  }
}
