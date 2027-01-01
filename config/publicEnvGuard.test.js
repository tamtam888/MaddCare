import { expect, it } from "vitest";
import { assertSafeBrowserEnv } from "./publicEnvGuard.js";

it("rejects secret-bearing client variable names without requiring values", () => {
  expect(() => assertSafeBrowserEnv(["VITE_MEDPLUM_SECRET", "VITE_SUPABASE_SERVICE_ROLE_KEY", "VITE_OPENAI_API_KEY", "VITE_DATABASE_PASSWORD", "VITE_PRIVATE_KEY"]))
    .toThrow(/VITE_MEDPLUM_SECRET.*VITE_OPENAI_API_KEY.*VITE_SUPABASE_SERVICE_ROLE_KEY/);
});
it("allows existing browser configuration and server-only secret names", () => {
  expect(() => assertSafeBrowserEnv(["VITE_SUPABASE_URL", "VITE_SUPABASE_ANON_KEY", "VITE_MEDPLUM_BASE_URL", "VITE_MEDPLUM_CLIENT_ID", "VITE_MEDPLUM_REDIRECT_URI", "VITE_AI_SERVER_URL", "VITE_MEDIA_APP_BASE_URL", "OPENAI_API_KEY", "SUPABASE_SERVICE_ROLE_KEY", "MEDPLUM_SECRET"])).not.toThrow();
});
it("does not reveal values or unrelated variables in its diagnostic", () => {
  try {
    assertSafeBrowserEnv(Object.keys({ VITE_MEDPLUM_SECRET: "synthetic-secret-value", VITE_SUPABASE_URL: "synthetic-url-value", OPENAI_API_KEY: "synthetic-server-value" }));
    throw new Error("Guard did not reject the fixture");
  } catch (error) {
    expect(error.message).toContain("VITE_MEDPLUM_SECRET");
    expect(error.message).not.toContain("synthetic");
    expect(error.message).not.toContain("VITE_SUPABASE_URL");
    expect(error.message).not.toContain("OPENAI_API_KEY");
  }
});
