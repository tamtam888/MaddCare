import { describe, expect, it, vi } from "vitest";
import { sendAuthenticatedAiRequest } from "./aiRequest.js";

vi.mock("./supabase", () => ({ supabase: {} }));
vi.mock("./pilotSession", () => ({ currentPilotIdentityEpoch: vi.fn(), requireClinicalPilotIdentity: vi.fn() }));

const endpoint = "https://ai.example.invalid/api/ai/treatment-report";
const patientAccessId = "synthetic-patient";
const body = JSON.stringify({ visits: [{ summary: "Synthetic visit" }] });
function fixture() {
  const session = { user: { id: "synthetic-user" }, access_token: "fake-access-token",
    expires_at: Math.floor(Date.now() / 1000) + 300 };
  const getSession = vi.fn().mockResolvedValue({ data: { session } });
  const getIdentity = vi.fn(() => ({ userId: session.user.id, role: "therapist" }));
  const getEpoch = vi.fn(() => 1);
  const fetchImpl = vi.fn().mockResolvedValue({ ok: true });
  const deps = { getSession, getIdentity, getEpoch, fetchImpl, origin: "https://app.example.invalid", allowLoopback: false, trustedOrigin: "https://ai.example.invalid" };
  return { deps, session, getSession, getEpoch, fetchImpl };
}

describe("reviewed AI request account binding (synthetic data)", () => {
  it.each(["/api/ai/treatment-report", "/api/ai/improve-visit"])("sends a bearer token only in headers for %s", async path => {
    const { deps, fetchImpl } = fixture();
    await sendAuthenticatedAiRequest("https://ai.example.invalid" + path, { body, patientAccessId }, deps);
    expect(fetchImpl).toHaveBeenCalledWith("https://ai.example.invalid" + path, expect.objectContaining({
      body, headers: { "Content-Type": "application/json", Authorization: "Bearer fake-access-token", "X-MedicalCare-Patient": patientAccessId },
      redirect: "error", credentials: "omit", cache: "no-store",
    }));
    expect(fetchImpl.mock.calls[0][1].body).not.toContain("fake-access-token");
    expect(fetchImpl.mock.calls[0][1].body).not.toContain(patientAccessId);
    expect(fetchImpl.mock.calls[0][1]).not.toHaveProperty("patientAccessId");
  });

  it("fails rather than sending after account change during session lookup", async () => {
    const { deps, session, getSession, getEpoch, fetchImpl } = fixture();
    getSession.mockImplementationOnce(async () => {
      getEpoch.mockReturnValue(2);
      return { data: { session } };
    });
    await expect(sendAuthenticatedAiRequest(endpoint, { body, patientAccessId }, deps)).rejects.toThrow("Clinical session changed");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("blocks a missing, expired or mismatched session", async () => {
    const { deps, session, getSession, fetchImpl } = fixture();
    for (const candidate of [null, { ...session, expires_at: 1 }, { ...session, user: { id: "other" } }]) {
      getSession.mockResolvedValueOnce({ data: { session: candidate } });
      await expect(sendAuthenticatedAiRequest(endpoint, { body, patientAccessId }, deps)).rejects.toThrow();
    }
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("blocks plaintext and unexpected paths before reading a token", async () => {
    const { deps, getSession, fetchImpl } = fixture();
    for (const url of ["http://ai.example.invalid/api/ai/improve-visit", "https://ai.example.invalid/other",
      "https://user@ai.example.invalid/api/ai/treatment-report"]) {
      await expect(sendAuthenticatedAiRequest(url, { body, patientAccessId }, deps)).rejects.toThrow("Invalid AI service endpoint");
    }
    expect(getSession).not.toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("does not send if the reviewed request was cancelled", async () => {
    const { deps, fetchImpl } = fixture();
    const controller = new AbortController();
    controller.abort();
    await expect(sendAuthenticatedAiRequest(endpoint, { body, patientAccessId, signal: controller.signal }, deps)).rejects.toMatchObject({ name: "AbortError" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

it("rejects missing or unsafe patient scope before token lookup", async () => {
  const { deps, getSession, fetchImpl } = fixture();
  for (const scope of [undefined, "", "abc,def", "abc?def"]) {
    await expect(sendAuthenticatedAiRequest(endpoint, { body, patientAccessId: scope }, deps)).rejects.toThrow("Verified patient scope required");
  }
  expect(getSession).not.toHaveBeenCalled();
  expect(fetchImpl).not.toHaveBeenCalled();
});

it("never reads a token or sends patient scope to an unapproved HTTPS origin", async () => {
  const { deps, getSession, fetchImpl } = fixture();
  for (const [url, approval] of [
    ["https://other.example.invalid/api/ai/improve-visit", "https://ai.example.invalid"],
    ["https://ai.example.invalid:8443/api/ai/improve-visit", "https://ai.example.invalid"],
    [endpoint, null], [endpoint, ""], [endpoint, "https://ai.example.invalid/path"],
    [endpoint, "https://*.example.invalid"], [endpoint, "https://user@ai.example.invalid"], [endpoint, "https://ai.example.invalid?x=1"],
    ["https://app.example.invalid/api/ai/treatment-report", "https://ai.example.invalid"],
  ]) {
    await expect(sendAuthenticatedAiRequest(url, { body, patientAccessId }, { ...deps, trustedOrigin: approval })).rejects.toThrow("Unapproved AI service origin");
  }
  expect(getSession).not.toHaveBeenCalled();
  expect(fetchImpl).not.toHaveBeenCalled();
});

it("allows only the exact local development proxy port without approved HTTPS origin", async () => {
  const { deps, getSession, fetchImpl } = fixture();
  await expect(sendAuthenticatedAiRequest("http://localhost:3002/api/ai/improve-visit", { body, patientAccessId }, { ...deps, allowLoopback: true })).rejects.toThrow("Invalid AI service endpoint");
  expect(getSession).not.toHaveBeenCalled();
  await sendAuthenticatedAiRequest("http://localhost:3001/api/ai/improve-visit", { body, patientAccessId }, { ...deps, allowLoopback: true });
  expect(fetchImpl).toHaveBeenCalledTimes(1);
});
