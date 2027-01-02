import process from "node:process";
import { defineConfig, loadEnv } from "vite";
import { assertSafeBrowserEnv, assertIsolatedBuild } from "./config/publicEnvGuard.js";
import react from "@vitejs/plugin-react";

export default defineConfig(({ mode, command }) => {
  const browserEnv = loadEnv(mode, process.cwd(), "VITE_");
  assertSafeBrowserEnv(Object.keys(browserEnv));
  assertIsolatedBuild({ mode, command, browserEnv, hostEnv: process.env });
  return {
    plugins: [react()],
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
  };
});
