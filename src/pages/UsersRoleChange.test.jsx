// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import {cleanup,fireEvent,render,screen,within} from "@testing-library/react";
import {MemoryRouter} from "react-router-dom";
import {afterEach,beforeEach,expect,it,vi} from "vitest";
import {LanguageProvider} from "../i18n/LanguageContext";
const f=vi.hoisted(()=>({actor:vi.fn(),getAll:vi.fn(),upsert:vi.fn(),remove:vi.fn(),identity:vi.fn(),verify:vi.fn(),session:vi.fn()}));
vi.mock("../hooks/useAuthContext",()=>({useAuthContext:f.actor}));
vi.mock("../therapists/therapistsStore",()=>({getAllTherapists:f.getAll,upsertTherapist:f.upsert,deleteTherapist:f.remove}));
vi.mock("../lib/supabase",()=>({supabase:{auth:{getSession:f.session}}}));
vi.mock("../lib/pilotSession",()=>({syntheticAuth:false,requirePilotIdentity:f.identity,verifyPilotSession:f.verify}));
import UsersPage from "./UsersPage";
const admin={userId:"synthetic-admin",therapistId:"100000001",role:"admin",isAdmin:true};
const self={idNumber:admin.therapistId,role:"admin",active:true,fullName:"Synthetic Admin"};
const target={idNumber:"100000002",role:"therapist",active:true,fullName:"Synthetic Therapist"};
const requestId="00000000-0000-4000-8000-000000000099";
const details={requestId,previousRole:"therapist",requestedRole:"system_admin"};
const reply=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json"}});
let fetcher,rows;
beforeEach(()=>{
  vi.resetAllMocks();localStorage.clear();localStorage.setItem("mc_ui_lang","en");
  vi.stubEnv("VITE_PILOT_ACCOUNT_ADMIN_ENABLED","true");vi.stubEnv("VITE_PILOT_ROLE_CHANGES_ENABLED","true");
  vi.stubEnv("VITE_PILOT_ROLE_ACTIVATION_ENABLED","true");
  f.actor.mockReturnValue(admin);f.identity.mockReturnValue(admin);f.verify.mockResolvedValue(admin);
  f.session.mockResolvedValue({data:{session:{user:{id:admin.userId},access_token:"synthetic-token"}}});
  rows=[{...self},{...target}];f.getAll.mockImplementation(async()=>rows.map(row=>({...row})));
  fetcher=vi.fn();vi.stubGlobal("fetch",fetcher);vi.spyOn(window,"confirm").mockReturnValue(true);
});
afterEach(()=>{cleanup();vi.unstubAllGlobals();vi.unstubAllEnvs();vi.restoreAllMocks();localStorage.clear();});
const mount=()=>render(<MemoryRouter><LanguageProvider><UsersPage/></LanguageProvider></MemoryRouter>);
const open=async()=>{mount();const button=await screen.findByRole("button",{name:"Change role"});fireEvent.click(button);return await screen.findByRole("dialog");};
it("existing modal shows only other active account, requires explicit selection and confirmation, refreshes frozen state",async()=>{
  fetcher.mockImplementationOnce(async()=>{rows[1].active=false;return reply({state:"role_staged_pending_signout"});});
  const dialog=await open();
  expect(screen.getAllByRole("button",{name:"Change role"})).toHaveLength(1);
  expect(within(dialog).getByRole("button",{name:"Request role change"})).toBeDisabled();
  expect(dialog.querySelector('input[type=password]')).toBeNull();
  fireEvent.change(within(dialog).getByLabelText("New role"),{target:{value:"system_admin"}});
  fireEvent.click(within(dialog).getByRole("button",{name:"Request role change"}));
  expect(await screen.findByText(/Role change recorded/)).toBeInTheDocument();
  expect(JSON.parse(fetcher.mock.calls[0][1].body)).toMatchObject({targetId:target.idNumber,expectedRole:"therapist",requestedRole:"system_admin"});
  expect(await screen.findByRole("button",{name:"Check account status"})).toBeInTheDocument();
  expect(f.upsert).not.toHaveBeenCalled();expect(f.remove).not.toHaveBeenCalled();
});
it("waiting status after reload does not show approval; ready response enables approval with exact requested role",async()=>{
  rows[1].active=false;
  fetcher.mockResolvedValueOnce(reply({state:"awaiting_session_revocation",...details}))
    .mockResolvedValueOnce(reply({state:"ready_for_review",...details}))
    .mockImplementationOnce(async()=>{rows[1].active=true;rows[1].role="system_admin";return reply({state:"role_activated"});});
  mount();
  fireEvent.click(await screen.findByRole("button",{name:"Check account status"}));
  expect(await screen.findByText(/Awaiting session revocation/)).toBeInTheDocument();
  expect(screen.queryByRole("button",{name:"Approve new role"})).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button",{name:"Check account status"}));
  expect(await screen.findByText(/Requested role: System administrator/)).toBeInTheDocument();
  fireEvent.click(await screen.findByRole("button",{name:"Approve new role"}));
  expect(await screen.findByText(/New role activated/)).toBeInTheDocument();
  expect(JSON.parse(fetcher.mock.calls[2][1].body)).toEqual({requestId,targetId:target.idNumber,requestedRole:"system_admin"});
  expect(f.upsert).not.toHaveBeenCalled();
});
it("Hebrew review is RTL and activation has an independent opt-in",async()=>{
  rows[1].active=false;localStorage.setItem("mc_ui_lang","he");vi.stubEnv("VITE_PILOT_ROLE_ACTIVATION_ENABLED","false");
  fetcher.mockResolvedValueOnce(reply({state:"ready_for_review",...details}));mount();
  fireEvent.click(await screen.findByRole("button",{name:"בדיקת מצב חשבון"}));
  expect(await screen.findByText(/הרשאה מבוקשת: מנהל תפעולי/)).toBeInTheDocument();
  expect(screen.queryByRole("button",{name:"אישור הרשאה חדשה"})).not.toBeInTheDocument();
  expect(document.documentElement.dir).toBe("rtl");
});
it("uncertain stage holds controls and does not mark the directory optimistically",async()=>{
  fetcher.mockResolvedValueOnce(reply({state:"reconciliation_required"}));const dialog=await open();
  fireEvent.change(within(dialog).getByLabelText("New role"),{target:{value:"admin"}});
  fireEvent.click(within(dialog).getByRole("button",{name:"Request role change"}));
  expect(await screen.findByText(/The outcome is uncertain/)).toBeInTheDocument();
  expect(screen.getByRole("button",{name:"Change role"})).toBeDisabled();
  expect(rows[1].active).toBe(true);expect(fetcher).toHaveBeenCalledTimes(1);
});
it("when no role change is pending, the same account control checks existing invitation",async()=>{
  rows[1].active=false;vi.stubEnv("VITE_PILOT_ACTIVATION_REVIEW_ENABLED","true");
  fetcher.mockResolvedValueOnce(reply({state:"not_eligible"}))
    .mockResolvedValueOnce(reply({state:"awaiting_password_proof",requestId}));
  mount();fireEvent.click(await screen.findByRole("button",{name:"Check account status"}));
  expect(await screen.findByText(/Awaiting verified password login/)).toBeInTheDocument();
  expect(fetcher.mock.calls.map(([url])=>url)).toEqual(["/api/pilot/accounts/role-change-review","/api/pilot/accounts/invitation-review"]);
});
it.each(["system_admin","therapist"])("does not offer role controls to %s even when configured",async role=>{
  const other={...admin,role,isAdmin:false};f.actor.mockReturnValue(other);
  mount();expect(await screen.findByText("Synthetic Admin")).toBeInTheDocument();
  expect(screen.queryByRole("button",{name:"Change role"})).not.toBeInTheDocument();
  expect(screen.queryByRole("button",{name:"Check account status"})).not.toBeInTheDocument();
  expect(fetcher).not.toHaveBeenCalled();
});

it("reconciliation displays the request reference and cannot activate",async()=>{
  rows[1].active=false;fetcher.mockResolvedValueOnce(reply({state:"reconciliation_required",...details}));
  mount();fireEvent.click(await screen.findByRole("button",{name:"Check account status"}));
  expect(await screen.findByText(/Reconciliation required before another action/)).toBeInTheDocument();
  expect(screen.getByText(requestId)).toBeInTheDocument();
  expect(screen.queryByRole("button",{name:"Approve new role"})).not.toBeInTheDocument();
  expect(fetcher).toHaveBeenCalledTimes(1);expect(f.upsert).not.toHaveBeenCalled();
});

it("waiting review directs the account holder to the existing sign-in screen only when signout is enabled",async()=>{
  rows[1].active=false;vi.stubEnv("VITE_PILOT_ROLE_SIGNOUT_ENABLED","true");
  fetcher.mockResolvedValueOnce(reply({state:"awaiting_session_revocation",...details}));
  mount();fireEvent.click(await screen.findByRole("button",{name:"Check account status"}));
  expect(await screen.findByText(/Ask the account holder to select Verify and sign out/)).toBeInTheDocument();
  expect(screen.queryByRole("button",{name:"Approve new role"})).not.toBeInTheDocument();
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it("recovers only after explicit approval of a verified interrupted change",async()=>{
  rows[1].active=false;rows[1].role="system_admin";
  vi.stubEnv("VITE_PILOT_ROLE_RECOVERY_ENABLED","true");
  fetcher.mockResolvedValueOnce(reply({state:"ready_for_recovery",...details}))
    .mockImplementationOnce(async()=>{rows[1].active=true;return reply({state:"role_activated"});});
  mount();fireEvent.click(await screen.findByRole("button",{name:"Check account status"}));
  expect(screen.queryByRole("button",{name:"Approve new role"})).not.toBeInTheDocument();
  const recover=await screen.findByRole("button",{name:"Complete interrupted role change"});
  window.confirm.mockReturnValueOnce(false);fireEvent.click(recover);expect(fetcher).toHaveBeenCalledTimes(1);
  fireEvent.click(recover);expect(await screen.findByText(/New role activated/)).toBeInTheDocument();
  expect(fetcher.mock.calls[1][0]).toBe("/api/pilot/accounts/role-change-recover");
  expect(JSON.parse(fetcher.mock.calls[1][1].body)).toEqual({requestId,targetId:target.idNumber,requestedRole:"system_admin"});
});
it("recovery cannot be approved while sessions remain",async()=>{
  rows[1].active=false;rows[1].role="system_admin";vi.stubEnv("VITE_PILOT_ROLE_RECOVERY_ENABLED","true");
  fetcher.mockResolvedValueOnce(reply({state:"awaiting_recovery_signout",...details}));
  mount();fireEvent.click(await screen.findByRole("button",{name:"Check account status"}));
  expect(await screen.findByText(/sign-out required before recovery/)).toBeInTheDocument();
  expect(screen.queryByRole("button",{name:"Complete interrupted role change"})).not.toBeInTheDocument();
});

it("recovery approval requires its independent opt-in",async()=>{
  rows[1].active=false;rows[1].role="system_admin";vi.stubEnv("VITE_PILOT_ROLE_RECOVERY_ENABLED","false");
  fetcher.mockResolvedValueOnce(reply({state:"ready_for_recovery",...details}));
  mount();fireEvent.click(await screen.findByRole("button",{name:"Check account status"}));
  expect(await screen.findByText(/Interrupted activation can be completed/)).toBeInTheDocument();
  expect(screen.queryByRole("button",{name:"Complete interrupted role change"})).not.toBeInTheDocument();
});
