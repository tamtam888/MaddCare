import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import process from "node:process";

// Demo is a separate preview build. Never publish it as production.
const hosting = Boolean(process.env.VERCEL || process.env.VERCEL_ENV);
if (hosting && (process.env.VERCEL_ENV !== "preview" || process.env.VERCEL_GIT_COMMIT_REF !== "demo/pilot-mobile-local-20261225")) {
  throw new Error("Local demo can only be built from its dedicated preview branch.");
}
const demoHosts = hosting ? [process.env.VERCEL_URL, process.env.VERCEL_BRANCH_URL].filter(Boolean) : ["localhost", "127.0.0.1"];

export default defineConfig({
  plugins: [react()],
  // Do not expose any of the regular project\'s VITE_* service configuration.
  envPrefix: "DEMO_PUBLIC_",
  define: { "import.meta.env.DEMO_ALLOWED_HOSTS": JSON.stringify(demoHosts) },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          // Separate independent SDKs from the application entry chunk.
          if (id.includes("/node_modules/@medplum/")) return "medplum";
          if (id.includes("/node_modules/@supabase/")) return "supabase";
        },
      },
    },
  },
  server: {
    host: "localhost",
    port: 5173,
    strictPort: true,
    proxy: {
      "/api": {
        target: "http://localhost:3001",
        changeOrigin: true,
        secure: false,
      },
    },
  },
});