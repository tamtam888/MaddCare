import { expect, it } from "vitest";
import { permitsSyntheticAuth } from "./syntheticAuthPolicy.js";

it("permits only loopback synthetic fixtures without a clinical backend", () => {
  for (const hostname of ["localhost", "127.0.0.1", "[::1]"]) {
    expect(permitsSyntheticAuth({ mode: "synthetic-test", hostname, isSupabaseConfigured: false })).toBe(true);
    expect(permitsSyntheticAuth({ mode: "synthetic-test", hostname, isSupabaseConfigured: true })).toBe(false);
    expect(permitsSyntheticAuth({ mode: "production", hostname, isSupabaseConfigured: false })).toBe(false);
  }
});
it("denies synthetic identities on a public or ambiguous hostname", () => {
  for (const hostname of ["", "demo.example.invalid", "localhost.example.invalid", "127.0.0.2", "192.168.1.1"]) {
    expect(permitsSyntheticAuth({ mode: "synthetic-test", hostname, isSupabaseConfigured: false })).toBe(false);
  }
});
it("retains isolated unit-test support", () => {
  expect(permitsSyntheticAuth({ mode: "test", hostname: "", isSupabaseConfigured: true })).toBe(true);
});
