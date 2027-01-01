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
