// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const f = vi.hoisted(() => ({
  from: vi.fn(), usePatients: vi.fn(), getSession: vi.fn(), getUser: vi.fn(),
  authChange: vi.fn(), queryFilter: vi.fn(), idbGet: vi.fn(), idbSet: vi.fn(),
}));
vi.mock("../lib/supabase", () => ({
  isSupabaseConfigured: true,
  supabase: { from: f.from, auth: { getSession: f.getSession, getUser: f.getUser, onAuthStateChange: f.authChange } },
}));
vi.mock("../hooks/usePatients", () => ({ usePatients: f.usePatients }));
vi.mock("../medplumClient", () => ({ medplum: {} }));
vi.mock("idb-keyval", () => ({ get: f.idbGet, set: f.idbSet }));

const profile = { national_id: "100000009", full_name: "Synthetic Operator", active: true, role: "system_admin" };
const rows = [profile, { national_id: "100000001", full_name: "Synthetic Therapist", role: "therapist", active: true },
  { national_id: "100000002", full_name: "Synthetic Clinician", role: "admin", active: false }];
let auth, App;
function configure() {
  const user = { id: "synthetic-operator", is_anonymous: false, email_confirmed_at: "2026-01-01",
    app_metadata: { medicalcare_therapist_id: profile.national_id, medicalcare_role: "system_admin", medicalcare_active: true } };
  f.getSession.mockResolvedValue({ data: { session: { user, access_token: "synthetic-token", expires_at: Date.now()/1000 + 300 } } });
  f.getUser.mockResolvedValue({ data: { user } });
  f.authChange.mockReturnValue({ data: { subscription: { unsubscribe: vi.fn() } } });
  f.from.mockImplementation(table => {
    if (table !== "profiles") throw new Error("Unexpected clinical query");
    let selected = "";
    const q = { select: vi.fn(fields => { selected = fields; return q; }),
      order: vi.fn(() => q), eq: vi.fn((...args) => { f.queryFilter(...args); return q; }),
      maybeSingle: vi.fn(async () => ({ data: profile })),
      then(resolve, reject) {
        if (/password|auth_user_id/.test(selected)) return Promise.reject(new Error("Credential field selected")).then(resolve,reject);
        return Promise.resolve({ data: rows }).then(resolve, reject);
      },
    };
    return q;
  });
}
beforeEach(async () => {
  vi.stubEnv("MODE", "production");
  vi.clearAllMocks();
  localStorage.clear();
  localStorage.setItem("mc_role", "admin");
  localStorage.setItem("mc_logged_in", "1");
  configure();
  auth = await import("../lib/pilotSession");
  App = (await import("../App")).default;
});
afterEach(() => { cleanup(); auth?.clearPilotIdentity(); localStorage.clear(); rows[1].active=true; rows.splice(3); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.unstubAllEnvs(); });

function LocationProbe() {
  const location = useLocation();
  return <output data-testid="route">{location.pathname}</output>;
}
describe("directory-only administrator, synthetic authenticated profile", () => {
  it.each(["/patients/synthetic-patient", "/data/appointment", "/media", "/settings", "/dashboard"])(
    "redirects %s to the existing directory without mounting clinical hooks", async path => {
      render(<MemoryRouter initialEntries={[path]}><App/><LocationProbe/></MemoryRouter>);
      expect(await screen.findByText("Synthetic Therapist")).toBeInTheDocument();
      expect(screen.getByText("Synthetic Clinician")).toBeInTheDocument();
      expect(screen.getByText("Clinical administrator")).toBeInTheDocument();
      expect(screen.getByText("System administrator")).toBeInTheDocument();
      expect(screen.getByTestId("route")).toHaveTextContent("/users");
      expect(f.usePatients).not.toHaveBeenCalled();
      expect(screen.queryAllByRole("button", { name: /edit|delete|export|import|add user|deactivate/i }).length).toBe(0);
      expect(f.from.mock.calls.every(([table]) => table === "profiles")).toBe(true);
    });
  it("uses the Hebrew directory and RTL", async () => {
    localStorage.setItem("mc_ui_lang", "he");
    render(<MemoryRouter initialEntries={["/users"]}><App/></MemoryRouter>);
    expect(await screen.findByText("מנהל תפעולי")).toBeInTheDocument();
    expect(screen.getByText("מנהל קליני")).toBeInTheDocument();
    await waitFor(() => expect(document.documentElement.dir).toBe("rtl"));
  });
  it("discards a pending directory response after the session changes", async () => {
    auth.activatePilotIdentity(await auth.verifyPilotSession());
    let deliver;
    const pending = new Promise(resolve => { deliver = resolve; });
    const query = { select: () => query, order: () => pending };
    f.from.mockReturnValue(query);
    const { getAllTherapists } = await import("../therapists/therapistsStore");
    const reading = getAllTherapists();
    const rejected = expect(reading).rejects.toThrow("Directory session changed");
    auth.activatePilotIdentity({ ...auth.currentPilotIdentity(), role: "therapist" });
    deliver({ data: rows });
    await rejected;
  });
  it("rejects direct clinical calls and account mutations before contacting the backend", async () => {
    auth.activatePilotIdentity(await auth.verifyPilotSession());
    expect(auth.isPilotLoggedIn()).toBe(true);
    expect(auth.currentPilotIdentity()).toMatchObject({ role: "system_admin", isAdmin: false });
    f.from.mockClear();
    const cloud = await import("../utils/patientCloudService");
    const intake = await import("../lib/intakeService");
    const { captureLocalMediaScope } = await import("../utils/localMediaScope");
    const { getCurrentIdentity, patientJournalKey } = await import("../utils/patientIdentity");
    const store = await import("../therapists/therapistsStore");
    expect(patientJournalKey(getCurrentIdentity())).toBeNull();
    expect(() => captureLocalMediaScope()).toThrow("Verified local media session required");
    await expect(cloud.loadPatientsFromSupabase("100000001", true)).rejects.toThrow("clinical");
    await expect(cloud.deletePatientFromSupabase("synthetic-patient", "100000001", true)).rejects.toThrow("clinical");
    await expect(cloud.upsertPatientBatch([{ idNumber: "synthetic-patient", therapistId: profile.national_id }])).rejects.toThrow("clinical");
    expect(await intake.getLatestIntakeForPatient("synthetic-patient", "100000001", true)).toBeNull();
    expect(await intake.getIntakeById("synthetic-intake", "synthetic-patient", "100000001", true)).toBeNull();
    expect(await intake.listIntakesForPatient("synthetic-patient", "100000001", true)).toEqual([]);
    await expect(store.upsertTherapist({ role: "admin" })).rejects.toThrow("secure administrator");
    await expect(store.deleteTherapist("100000001")).rejects.toThrow("secure administrator");
    expect(f.from).not.toHaveBeenCalled();
  });
});

it.each(["/auth/accept-invite","/auth/verify-invite-password"])("keeps disabled invitation route %s outside all verified clinical and directory routes",path=>{
  render(<MemoryRouter initialEntries={[path]}><App/></MemoryRouter>);
  expect(screen.getByRole("alert")).toHaveTextContent("Invitation acceptance is not enabled");
  expect(f.usePatients).not.toHaveBeenCalled();
  expect(f.getSession).not.toHaveBeenCalled();
  expect(f.from).not.toHaveBeenCalled();
});

it("enabled pending password screen bypasses the clinical login and directory",()=>{
  vi.stubEnv("VITE_PILOT_INVITE_ACCEPT_ENABLED","true");
  vi.stubEnv("VITE_PILOT_INVITE_PROOF_ENABLED","true");
  render(<MemoryRouter initialEntries={["/auth/verify-invite-password"]}><App/></MemoryRouter>);
  expect(screen.getByLabelText("Email address")).toBeInTheDocument();
  expect(screen.getByLabelText("Password")).toBeInTheDocument();
  expect(f.usePatients).not.toHaveBeenCalled();
  expect(f.getSession).not.toHaveBeenCalled();
  expect(f.from).not.toHaveBeenCalled();
});

describe("opt-in secure account deactivation",()=>{
  function enable(){
    vi.stubEnv("VITE_PILOT_ACCOUNT_ADMIN_ENABLED","true");
    vi.spyOn(window,"confirm").mockReturnValue(true);
  }
  it("only offers a distinct therapist, confirms and refreshes from directory after committed success",async()=>{
    enable();
    const fetcher=vi.fn(async()=>{
      rows[1].active=false;
      return new Response(JSON.stringify({state:"deactivated"}),{status:200,headers:{"Content-Type":"application/json"}});
    });
    vi.stubGlobal("fetch",fetcher);
    render(<MemoryRouter initialEntries={["/users"]}><App/></MemoryRouter>);
    const button=await screen.findByRole("button",{name:"Deactivate account"});
    expect(screen.getAllByRole("button",{name:"Deactivate account"})).toHaveLength(1);
    fireEvent.click(button);
    expect(await screen.findByText("Account deactivated. Patient records were preserved.")).toBeInTheDocument();
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url,options]=fetcher.mock.calls[0];
    expect(url).toBe("/api/pilot/accounts/deactivate");
    expect(options).toMatchObject({method:"POST",credentials:"omit",redirect:"error",cache:"no-store",headers:{Authorization:"Bearer synthetic-token"}});
    expect(JSON.parse(options.body)).toEqual({requestId:expect.stringMatching(/^[a-f0-9-]{36}$/i),targetId:"100000001",expectedRole:"therapist"});
    expect(screen.queryByRole("button",{name:"Deactivate account"})).not.toBeInTheDocument();
    expect(f.usePatients).not.toHaveBeenCalled();
  });
  it("cancelled confirmation makes no request",async()=>{
    enable();
    window.confirm.mockReturnValue(false);
    const fetcher=vi.fn();vi.stubGlobal("fetch",fetcher);
    render(<MemoryRouter initialEntries={["/users"]}><App/></MemoryRouter>);
    fireEvent.click(await screen.findByRole("button",{name:"Deactivate account"}));
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("uncertain response holds further changes and does not pretend account is inactive",async()=>{
    enable();
    const fetcher=vi.fn().mockRejectedValue(Error("synthetic network outage"));vi.stubGlobal("fetch",fetcher);
    render(<MemoryRouter initialEntries={["/users"]}><App/></MemoryRouter>);
    const button=await screen.findByRole("button",{name:"Deactivate account"});
    fireEvent.click(button);
    expect(await screen.findByText(/The outcome is uncertain/)).toBeInTheDocument();
    expect(button).toBeDisabled();
    expect(rows[1].active).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("Hebrew operation is available without mounting clinical hooks; authorization failure is not a success",async()=>{
    enable();localStorage.setItem("mc_ui_lang","he");
    const fetcher=vi.fn().mockResolvedValue(new Response(JSON.stringify({error:"REAUTH_REQUIRED"}),{status:403,headers:{"Content-Type":"application/json"}}));
    vi.stubGlobal("fetch",fetcher);
    render(<MemoryRouter initialEntries={["/users"]}><App/></MemoryRouter>);
    fireEvent.click(await screen.findByRole("button",{name:"השבתת חשבון"}));
    expect(await screen.findByText(/יש להתחבר מחדש לפני שינוי הרשאות/)).toBeInTheDocument();
    expect(screen.queryByText("החשבון הושבת. תיקי המטופלים נשמרו.")).not.toBeInTheDocument();
    expect(f.usePatients).not.toHaveBeenCalled();
  });
});

describe("opt-in secure invitation directory",()=>{
  const open=async()=>{
    vi.stubEnv("VITE_PILOT_ACCOUNT_ADMIN_ENABLED","true");vi.stubEnv("VITE_PILOT_INVITES_ENABLED","true");
    vi.spyOn(window,"confirm").mockReturnValue(true);
    render(<MemoryRouter initialEntries={["/users"]}><App/></MemoryRouter>);
    const invite=await screen.findByRole("button",{name:"Invite user"});
    await waitFor(()=>expect(invite).toBeEnabled());
    fireEvent.click(invite);
    const dialog=await screen.findByRole("dialog");
    expect(dialog.querySelector('input[type="password"]')).toBeNull();
    expect(screen.getByRole("combobox",{name:"Role"}).options).toHaveLength(1);
    fireEvent.change(screen.getByLabelText("Full name"),{target:{value:"Synthetic Invitee"}});
    fireEvent.change(screen.getByLabelText("ID number"),{target:{value:"100000090"}});
    fireEvent.change(screen.getByLabelText("Email"),{target:{value:"synthetic@example.invalid"}});
  };
  it("uses existing form, no passwords, verified inactive profile only",async()=>{
    const fetcher=vi.fn(async()=>{
      rows.push({national_id:"100000090",full_name:"Synthetic Invitee",role:"therapist",active:false,email:"synthetic@example.invalid"});
      return new Response(JSON.stringify({state:"linked_inactive"}),{headers:{"Content-Type":"application/json"}});
    });
    vi.stubGlobal("fetch",fetcher);await open();
    fireEvent.click(screen.getByRole("button",{name:"Send invitation"}));
    expect(await screen.findByText(/Invitation recorded. The account awaits administrator activation/)).toBeInTheDocument();
    expect(screen.getByText("Synthetic Invitee")).toBeInTheDocument();
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetcher.mock.calls[0][1].body)).toEqual({requestId:expect.any(String),targetId:"100000090",requestedRole:"therapist",email:"synthetic@example.invalid",displayName:"Synthetic Invitee"});
    expect(f.usePatients).not.toHaveBeenCalled();
  });
  it("Hebrew invitation form uses RTL and has no admin-supplied password",async()=>{
    vi.stubEnv("VITE_PILOT_ACCOUNT_ADMIN_ENABLED","true");vi.stubEnv("VITE_PILOT_INVITES_ENABLED","true");
    localStorage.setItem("mc_ui_lang","he");
    render(<MemoryRouter initialEntries={["/users"]}><App/></MemoryRouter>);
    const invite=await screen.findByRole("button",{name:"הזמנת משתמש"});
    await waitFor(()=>expect(invite).toBeEnabled());
    fireEvent.click(invite);
    const dialog=await screen.findByRole("dialog");
    expect(dialog.querySelector('input[type="password"]')).toBeNull();
    expect(screen.getByRole("button",{name:"שליחת הזמנה"})).toBeInTheDocument();
    expect(document.documentElement.dir).toBe("rtl");
  });
  it("uncertain invitation holds changes, displays reference and never adds optimistic user",async()=>{
    const fetcher=vi.fn().mockResolvedValue(new Response(JSON.stringify({state:"reconciliation_required"}),{headers:{"Content-Type":"application/json"}}));
    vi.stubGlobal("fetch",fetcher);await open();
    fireEvent.click(screen.getByRole("button",{name:"Send invitation"}));
    expect(await screen.findByText(/The outcome is uncertain/)).toBeInTheDocument();
    expect(screen.getByRole("button",{name:"Invite user"})).toBeDisabled();
    expect(screen.queryByText("Synthetic Invitee")).not.toBeInTheDocument();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

describe("opt-in administrator activation review",()=>{
  const reference="00000000-0000-4000-8000-000000000099";
  const pending={national_id:"100000090",full_name:"Pending Synthetic Therapist",role:"therapist",active:false};
  const prepare=async({activate=true,he=false}={})=>{
    rows.push({...pending});
    vi.stubEnv("VITE_PILOT_ACCOUNT_ADMIN_ENABLED","true");vi.stubEnv("VITE_PILOT_ACTIVATION_REVIEW_ENABLED","true");
    vi.stubEnv("VITE_PILOT_ACTIVATION_ENABLED",activate?"true":"false");
    vi.spyOn(window,"confirm").mockReturnValue(true);
    if(he)localStorage.setItem("mc_ui_lang","he");
    render(<MemoryRouter initialEntries={["/users"]}><App/></MemoryRouter>);
    const button=await screen.findByRole("button",{name:he?"בדיקת הפעלה":"Check activation"});
    expect(screen.getAllByRole("button",{name:he?"בדיקת הפעלה":"Check activation"})).toHaveLength(1);
    fireEvent.click(button);
  };
  const json=(body)=>new Response(JSON.stringify(body),{headers:{"Content-Type":"application/json"}});
  it("pending proof shows waiting status, never exposes activation",async()=>{
    const fetcher=vi.fn().mockResolvedValue(json({state:"awaiting_password_proof",requestId:reference}));
    vi.stubGlobal("fetch",fetcher);await prepare();
    expect(await screen.findByText(/Awaiting verified password login/)).toBeInTheDocument();
    expect(screen.queryByRole("button",{name:"Approve activation"})).not.toBeInTheDocument();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("review-only feature offers no activation even when ready",async()=>{
    vi.stubGlobal("fetch",vi.fn().mockResolvedValue(json({state:"ready_for_review",requestId:reference})));
    await prepare({activate:false,he:true});
    expect(await screen.findByText(/מוכן לאישור מנהל/)).toBeInTheDocument();
    expect(screen.queryByRole("button",{name:"אישור הפעלה"})).not.toBeInTheDocument();
    expect(document.documentElement.dir).toBe("rtl");
  });
  it("ready plus explicit confirmation activates only selected profile and refreshes directory",async()=>{
    const fetcher=vi.fn().mockResolvedValueOnce(json({state:"ready_for_review",requestId:reference})).mockImplementationOnce(async()=>{
      rows[3].active=true;return json({state:"activated"});
    });
    vi.stubGlobal("fetch",fetcher);await prepare();
    const approve=await screen.findByRole("button",{name:"Approve activation"});fireEvent.click(approve);
    expect(await screen.findByText("Account activated. A new sign-in is required.")).toBeInTheDocument();
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(JSON.parse(fetcher.mock.calls[1][1].body)).toEqual({requestId:reference,targetId:pending.national_id,requestedRole:"therapist"});
    expect(screen.queryByRole("button",{name:"Check activation"})).not.toBeInTheDocument();
    expect(f.usePatients).not.toHaveBeenCalled();
  });
  it("uncertain activation holds subsequent actions, shows reference and does not optimistically activate",async()=>{
    const fetcher=vi.fn().mockResolvedValueOnce(json({state:"ready_for_review",requestId:reference})).mockResolvedValueOnce(json({state:"reconciliation_required"}));
    vi.stubGlobal("fetch",fetcher);await prepare();
    fireEvent.click(await screen.findByRole("button",{name:"Approve activation"}));
    expect(await screen.findByText(/The outcome is uncertain/)).toBeInTheDocument();
    expect(screen.getByRole("button",{name:"Check activation"})).toBeDisabled();
    expect(rows[3].active).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});
