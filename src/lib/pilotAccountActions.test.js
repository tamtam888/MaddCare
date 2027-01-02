import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const f=vi.hoisted(()=>({identity:vi.fn(),verify:vi.fn(),session:vi.fn()}));
vi.mock("./supabase",()=>({supabase:{auth:{getSession:f.session}}}));
vi.mock("./pilotSession",()=>({syntheticAuth:false,requirePilotIdentity:f.identity,verifyPilotSession:f.verify}));
import {deactivatePilotAccount,mayDeactivate,invitePilotAccount,mayInvite,reviewPilotInvitation,activatePilotInvitation,mayReview,stagePilotRoleChange,reviewPilotRoleChange,activatePilotRoleChange,mayChangeRole,mayReviewRole} from "./pilotAccountActions";
const actor={userId:"synthetic-actor",therapistId:"100000001",role:"system_admin"};
const target={idNumber:"100000002",role:"therapist",active:true};
const requestId="00000000-0000-4000-8000-000000000001";
const run=()=>deactivatePilotAccount({requestId,target});
const session={data:{session:{access_token:"synthetic-token",user:{id:actor.userId}}}};
const reply=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{"content-type":"application/json"}});
let fetcher;
beforeEach(()=>{
  vi.resetAllMocks();vi.stubEnv("VITE_PILOT_ACCOUNT_ADMIN_ENABLED","true");
  f.identity.mockReturnValue(actor);f.verify.mockResolvedValue(actor);f.session.mockResolvedValue(session);
  fetcher=vi.fn().mockResolvedValue(reply({state:"deactivated"}));vi.stubGlobal("fetch",fetcher);
});
afterEach(()=>{vi.unstubAllEnvs();vi.unstubAllGlobals();});
describe("secure account action client",()=>{
  it("rejects inactive, unknown, malformed, self and elevated targets for system admins",()=>{
    expect(mayDeactivate(actor,target)).toBe(true);
    for(const patch of [{active:false},{role:"unknown"},{idNumber:"x"},{idNumber:actor.therapistId},{role:"admin"},{role:"system_admin"}]){
      expect(mayDeactivate(actor,{...target,...patch})).toBe(false);
    }
    expect(mayDeactivate({...actor,role:"therapist"},target)).toBe(false);
    expect(mayDeactivate({...actor,role:"admin"},{...target,role:"system_admin"})).toBe(true);
  });
  it("disabled or malformed request never fetches",async()=>{
    vi.stubEnv("VITE_PILOT_ACCOUNT_ADMIN_ENABLED","false");
    await expect(run()).rejects.toThrow("DISABLED");
    vi.stubEnv("VITE_PILOT_ACCOUNT_ADMIN_ENABLED","true");
    await expect(deactivatePilotAccount({requestId:"bad",target})).rejects.toThrow("INVALID_REQUEST");
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("changed identity before dispatch rejects without fetch",async()=>{
    f.verify.mockResolvedValue({...actor,role:"admin"});
    await expect(run()).rejects.toThrow("AUTH_REQUIRED");
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("token rotation before dispatch rejects without fetch",async()=>{
    f.session.mockResolvedValueOnce(session).mockResolvedValueOnce({data:{session:{...session.data.session,access_token:"different"}}});
    await expect(run()).rejects.toThrow("AUTH_REQUIRED");
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("does not treat SPA fallback HTML or unknown 2xx state as a successful update",async()=>{
    fetcher.mockResolvedValueOnce(new Response("<html>synthetic</html>",{headers:{"content-type":"text/html"}}))
      .mockResolvedValueOnce(reply({state:"reserved"}));
    await expect(run()).rejects.toThrow("OUTCOME_UNKNOWN");
    await expect(run()).rejects.toThrow("OUTCOME_UNKNOWN");
  });
  it("session changes after dispatch cannot report success to new identity",async()=>{
    fetcher.mockImplementation(async()=>{f.identity.mockReturnValue({...actor,userId:"another"});return reply({state:"deactivated"});});
    await expect(run()).rejects.toThrow("OUTCOME_UNKNOWN");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it("does not retry an ambiguous response and passes only safe error codes",async()=>{
    fetcher.mockResolvedValue(reply({error:"synthetic secret error"},503));
    await expect(run()).rejects.toThrow("OUTCOME_UNKNOWN");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

describe("secure invitation client",()=>{
  const invitation={requestId,targetId:"100000002",requestedRole:"therapist",email:"Dummy@Example.invalid",displayName:"Synthetic Therapist"};
  it("independent disabled flag, privileged role and self invitation are blocked",async()=>{
    vi.stubEnv("VITE_PILOT_INVITES_ENABLED","false");
    await expect(invitePilotAccount(invitation)).rejects.toThrow("DISABLED");
    vi.stubEnv("VITE_PILOT_INVITES_ENABLED","true");
    expect(mayInvite(actor,"admin")).toBe(false);
    expect(mayInvite({...actor,role:"admin"},"system_admin")).toBe(true);
    await expect(invitePilotAccount({...invitation,requestedRole:"admin"})).rejects.toThrow("FORBIDDEN");
    await expect(invitePilotAccount({...invitation,targetId:actor.therapistId})).rejects.toThrow("FORBIDDEN");
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("sends only approved fields with shared session boundary and requires inactive state",async()=>{
    vi.stubEnv("VITE_PILOT_INVITES_ENABLED","true");
    fetcher.mockResolvedValueOnce(reply({state:"linked_inactive"})).mockResolvedValueOnce(reply({state:"activated"}));
    await expect(invitePilotAccount(invitation)).resolves.toBe("linked_inactive");
    const [url,options]=fetcher.mock.calls[0];
    expect(url).toBe("/api/pilot/accounts/invite");
    expect(JSON.parse(options.body)).toEqual({...invitation,email:"dummy@example.invalid"});
    await expect(invitePilotAccount(invitation)).rejects.toThrow("OUTCOME_UNKNOWN");
  });
});

describe("directory activation controls",()=>{
  const pending={...target,active:false};
  beforeEach(()=>{vi.stubEnv("VITE_PILOT_ACTIVATION_REVIEW_ENABLED","true");vi.stubEnv("VITE_PILOT_ACTIVATION_ENABLED","true");});
  it("review rejects active/self/privileged target and activation independently disabled",async()=>{
    expect(mayReview(actor,pending)).toBe(true);
    expect(mayReview(actor,target)).toBe(false);
    expect(mayReview(actor,{...pending,role:"admin"})).toBe(false);
    vi.stubEnv("VITE_PILOT_ACTIVATION_ENABLED","false");
    await expect(activatePilotInvitation({requestId,target:pending})).rejects.toThrow("DISABLED");
    await expect(reviewPilotInvitation(target)).rejects.toThrow("FORBIDDEN");
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("review obtains server reference, activation submits exact target and reference; no client proof",async()=>{
    fetcher.mockResolvedValueOnce(reply({state:"ready_for_review",requestId})).mockResolvedValueOnce(reply({state:"activated"}));
    await expect(reviewPilotInvitation(pending)).resolves.toEqual({state:"ready_for_review",requestId});
    expect(fetcher.mock.calls[0][0]).toBe("/api/pilot/accounts/invitation-review");
    expect(JSON.parse(fetcher.mock.calls[0][1].body)).toEqual({targetId:pending.idNumber,requestedRole:"therapist"});
    await expect(activatePilotInvitation({requestId,target:pending})).resolves.toBe("activated");
    expect(JSON.parse(fetcher.mock.calls[1][1].body)).toEqual({requestId,targetId:pending.idNumber,requestedRole:"therapist"});
  });
  it("invalid server review reference cannot be used",async()=>{
    fetcher.mockResolvedValue(reply({state:"ready_for_review",requestId:"bogus"}));
    await expect(reviewPilotInvitation(pending)).rejects.toThrow("OUTCOME_UNKNOWN");
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

describe("role changes use the existing verified client boundary",()=>{
  const admin={...actor,role:"admin"};
  const inactive={...target,active:false};
  const stage={requestId,target,requestedRole:"system_admin"};
  beforeEach(()=>{
    vi.stubEnv("VITE_PILOT_ROLE_CHANGES_ENABLED","true");
    vi.stubEnv("VITE_PILOT_ROLE_ACTIVATION_ENABLED","true");
    f.identity.mockReturnValue(admin);f.verify.mockResolvedValue(admin);
  });
  it("accepts only another active target for stage and another inactive target for review",async()=>{
    expect(mayChangeRole(admin,target)).toBe(true);
    expect(mayReviewRole(admin,inactive)).toBe(true);
    expect(mayChangeRole(actor,target)).toBe(false);
    expect(mayReviewRole(actor,inactive)).toBe(false);
    expect(mayChangeRole(admin,{...target,idNumber:admin.therapistId})).toBe(false);
    await expect(stagePilotRoleChange({...stage,requestedRole:target.role})).rejects.toThrow("INVALID_REQUEST");
    await expect(reviewPilotRoleChange(target)).rejects.toThrow("FORBIDDEN");
    f.identity.mockReturnValue(actor);
    await expect(stagePilotRoleChange(stage)).rejects.toThrow("FORBIDDEN");
    await expect(activatePilotRoleChange({requestId,target:inactive,requestedRole:"admin"})).rejects.toThrow("FORBIDDEN");
    expect(fetcher).not.toHaveBeenCalled();
  });
  it("stage, read-only recovery and activation send only the exact directory fields",async()=>{
    fetcher.mockResolvedValueOnce(reply({state:"role_staged_pending_signout"}))
      .mockResolvedValueOnce(reply({state:"ready_for_review",requestId,previousRole:"therapist",requestedRole:"system_admin"}))
      .mockResolvedValueOnce(reply({state:"role_activated"}));
    await expect(stagePilotRoleChange(stage)).resolves.toBe("role_staged_pending_signout");
    await expect(reviewPilotRoleChange(inactive)).resolves.toEqual({state:"ready_for_review",requestId,previousRole:"therapist",requestedRole:"system_admin"});
    await expect(activatePilotRoleChange({requestId,target:inactive,requestedRole:"system_admin"})).resolves.toBe("role_activated");
    expect(fetcher.mock.calls.map(([url,options])=>[url,JSON.parse(options.body)])).toEqual([
      ["/api/pilot/accounts/role-change",{requestId,targetId:target.idNumber,expectedRole:"therapist",requestedRole:"system_admin"}],
      ["/api/pilot/accounts/role-change-review",{targetId:target.idNumber,currentRole:"therapist"}],
      ["/api/pilot/accounts/role-change-activate",{requestId,targetId:target.idNumber,requestedRole:"system_admin"}]
    ]);
  });
  it("invalid server reference, invalid roles and independent flags deny operation",async()=>{
    vi.stubEnv("VITE_PILOT_ROLE_ACTIVATION_ENABLED","false");
    await expect(activatePilotRoleChange({requestId,target:inactive,requestedRole:"admin"})).rejects.toThrow("DISABLED");
    expect(fetcher).not.toHaveBeenCalled();
    fetcher.mockResolvedValueOnce(reply({state:"ready_for_review",requestId:"bad",previousRole:"therapist",requestedRole:"admin"}))
      .mockResolvedValueOnce(reply({state:"ready_for_review",requestId,previousRole:"admin",requestedRole:"system_admin"}));
    await expect(reviewPilotRoleChange(inactive)).rejects.toThrow("OUTCOME_UNKNOWN");
    await expect(reviewPilotRoleChange(inactive)).rejects.toThrow("OUTCOME_UNKNOWN");
    vi.stubEnv("VITE_PILOT_ROLE_CHANGES_ENABLED","false");
    await expect(stagePilotRoleChange(stage)).rejects.toThrow("DISABLED");
  });
});
