import { beforeEach, describe, expect, it, vi } from "vitest";
import { getLatestIntakeForPatient, getIntakeById, listIntakesForPatient } from "./intakeService";

const mocks = vi.hoisted(() => ({
  from: vi.fn(), currentIdentity: vi.fn(), loggedIn: vi.fn(),
}));
vi.mock("./supabase", () => ({ supabase: { from: mocks.from }, isSupabaseConfigured: true }));
vi.mock("./pilotSession", () => ({
  syntheticAuth: false,
  currentPilotIdentity: mocks.currentIdentity,
  isPilotLoggedIn: mocks.loggedIn,
}));

const A = "100000001", B = "100000002";
const rows = [
  { id: "intake-a1", patient_id: "patient-a1", therapist_id: A, intake_data: { note: "Synthetic A1" }, session_date: "2026-01-02" },
  { id: "intake-a2", patient_id: "patient-a2", therapist_id: A, intake_data: { note: "Synthetic A2" }, session_date: "2026-01-03" },
  { id: "intake-b1", patient_id: "patient-b1", therapist_id: B, intake_data: { note: "Synthetic B1" }, session_date: "2026-01-04" },
  { id: "intake-shared-b", patient_id: "patient-a1", therapist_id: B, intake_data: { note: "Synthetic B shared" }, session_date: "2026-01-05" },
];

function fixtureQuery() {
  let result = [...rows];
  let limit = Infinity;
  const selected = () => result.slice(0, limit);
  const query = {
    select: vi.fn(() => query),
    eq: vi.fn((column, value) => { result = result.filter(row => row[column] === value); return query; }),
    order: vi.fn(() => { result.sort((a,b) => b.session_date.localeCompare(a.session_date)); return query; }),
    limit: vi.fn(n => { limit = n; return query; }),
    maybeSingle: vi.fn(async () => ({ data: selected()[0] ?? null, error: null })),
    then: (resolve, reject) => Promise.resolve({ data: selected(), error: null }).then(resolve, reject),
  };
  return query;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.currentIdentity.mockReturnValue({ therapistId: A, isAdmin: false });
  mocks.loggedIn.mockReturnValue(true);
  mocks.from.mockImplementation(fixtureQuery);
});

describe("Intake patient and verified therapist isolation (synthetic)", () => {
  it("selects only the requested patient's own intake, even when the caller claims admin or another therapist", async () => {
    expect(await getLatestIntakeForPatient("patient-a1", B, true)).toMatchObject({ id: "intake-a1" });
    expect(await getLatestIntakeForPatient("patient-b1", B, true)).toBeNull();
  });
  it("cannot open a different patient's intake ID in the current patient's chart", async () => {
    expect(await getIntakeById("intake-a2", "patient-a1", A)).toBeNull();
    expect(await getIntakeById("intake-a1", "patient-a2", A)).toBeNull();
    expect(await getIntakeById("intake-a2", "patient-a2", A)).toMatchObject({ intake_data: { note: "Synthetic A2" } });
  });
  it("cannot open another therapist's intake even on the same patient", async () => {
    expect(await getIntakeById("intake-shared-b", "patient-a1", B, true)).toBeNull();
  });
  it("keeps the list scoped to the requested patient and verified therapist", async () => {
    expect((await listIntakesForPatient("patient-a1", B, true)).map(row => row.id)).toEqual(["intake-a1"]);
    expect((await listIntakesForPatient("patient-a2", B, true)).map(row => row.id)).toEqual(["intake-a2"]);
  });
  it("preserves explicitly verified admin access but still requires the requested patient", async () => {
    mocks.currentIdentity.mockReturnValue({ therapistId: A, isAdmin: true });
    expect((await listIntakesForPatient("patient-a1", B)).map(row => row.id)).toEqual(["intake-shared-b", "intake-a1"]);
    expect(await getIntakeById("intake-b1", "patient-a1", A, true)).toBeNull();
  });
  it("does not query clinical tables after logout or without verified identity", async () => {
    mocks.loggedIn.mockReturnValue(false);
    expect(await getLatestIntakeForPatient("patient-a1", A, true)).toBeNull();
    expect(await getIntakeById("intake-a1", "patient-a1", A, true)).toBeNull();
    expect(await listIntakesForPatient("patient-a1", A, true)).toEqual([]);
    mocks.loggedIn.mockReturnValue(true);
    mocks.currentIdentity.mockReturnValue(null);
    expect(await getLatestIntakeForPatient("patient-a1", A, true)).toBeNull();
    expect(mocks.from).not.toHaveBeenCalled();
  });
});
