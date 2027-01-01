import { expect, it } from "vitest";
import { assertSafeBrowserEnv, assertIsolatedBuild } from "./publicEnvGuard.js";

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

const build = overrides => assertIsolatedBuild({
  mode: "synthetic-test", command: "build", browserEnv: {}, hostEnv: {}, ...overrides,
});

it("allows isolated synthetic builds and normal clinical builds", () => {
  expect(() => build({})).not.toThrow();
  expect(() => build({ browserEnv: { VITE_SUPABASE_URL: "", VITE_AI_SERVER_URL: "" } })).not.toThrow();
  expect(() => build({ mode: "production", hostEnv: { VERCEL: "1" }, browserEnv: { VITE_SUPABASE_URL: "synthetic-url" } })).not.toThrow();
});
it("rejects synthetic authentication builds on hosted CI or Vercel", () => {
  for (const key of ["VERCEL", "VERCEL_ENV", "VERCEL_TARGET_ENV", "VERCEL_GIT_COMMIT_REF"]) {
    expect(() => build({ hostEnv: { [key]: "synthetic-host" } })).toThrow(/cannot be built on Vercel/);
  }
});
it("rejects nonempty client settings in synthetic mode without logging their values", () => {
  expect(() => build({ browserEnv: { VITE_FUTURE_INTEGRATION: "private-fixture-value" } })).toThrow("VITE_FUTURE_INTEGRATION");
  try {
    build({ browserEnv: { VITE_MEDPLUM_BASE_URL: "private-fixture-value" } });
    throw new Error("Expected rejection");
  } catch (error) {
    expect(error.message).not.toContain("private-fixture-value");
    expect(error.message).toContain("VITE_MEDPLUM_BASE_URL");
  }
});
it("refuses build artifacts using unit-test authentication and unapproved portfolio demo mode", () => {
  expect(() => build({ mode: "test" })).toThrow(/Unit-test/);
  expect(() => build({ mode: "test", command: "serve" })).not.toThrow();
  expect(() => build({ mode: "portfolio-demo" })).toThrow(/Portfolio demo isolation/);
  expect(() => build({ mode: "production", hostEnv: { VERCEL_GIT_COMMIT_REF: "portfolio-demo" } })).toThrow(/Portfolio demo isolation/);
});
