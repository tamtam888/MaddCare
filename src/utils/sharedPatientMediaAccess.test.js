import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { requirePatientMediaAccess } from "./sharedPatientMediaAccess";
const f=vi.hoisted(()=>({identity:null,epoch:0}));
vi.mock("../lib/supabase",()=>({isSupabaseConfigured:true,supabase:{}}));
vi.mock("../lib/pilotSession",()=>({
  syntheticAuth:false,
  currentPilotIdentity:()=>f.identity,
  currentPilotIdentityEpoch:()=>f.epoch,
  isPilotLoggedIn:()=>Boolean(f.identity),
  requireClinicalPilotIdentity:()=>{
    if (!f.identity || f.identity.role==="system_admin") throw new Error("Clinical session required");
    return f.identity;
  },
}));
vi.mock("../medplumClient",()=>({medplum:{}}));
const a={role:"therapist",userId:"synthetic-A",therapistId:"100000001",isAdmin:false};
const shared={idNumber:"synthetic-shared",therapistId:"100000002"};
const granted={id_number:shared.idNumber,therapist_id:shared.therapistId,allowed_therapists:[a.therapistId]};
let client, query;
beforeEach(()=>{
  f.identity=a;f.epoch++;
  vi.stubGlobal("navigator",{onLine:true});
  query={select:vi.fn().mockReturnThis(),eq:vi.fn().mockReturnThis(),maybeSingle:vi.fn().mockResolvedValue({data:granted})};
  client={from:vi.fn(()=>query)};
});
afterEach(()=>vi.unstubAllGlobals());

describe("shared patient media reauthorization",()=>{
  it("permits explicitly shared patients only after a fresh minimal RLS read",async()=>{
    await requirePatientMediaAccess(shared,client);
    expect(client.from).toHaveBeenCalledWith("mc_patients");
    expect(query.select).toHaveBeenCalledWith("id_number,therapist_id,allowed_therapists");
    expect(query.eq).toHaveBeenCalledWith("id_number",shared.idNumber);
  });
  it.each([{data:null},{data:{...granted,allowed_therapists:[]}},{data:{...granted,id_number:"other"}},{error:{code:"42501"}}])("rejects missing or revoked shared access: %j",async result=>{
    query.maybeSingle.mockResolvedValue(result);
    await expect(requirePatientMediaAccess(shared,client)).rejects.toThrow("not verified");
  });
  it("does not reuse a shared grant offline; preserves own local access",async()=>{
    vi.stubGlobal("navigator",{onLine:false});
    await expect(requirePatientMediaAccess(shared,client)).rejects.toThrow();
    await expect(requirePatientMediaAccess({...shared,therapistId:a.therapistId},client)).resolves.toBeUndefined();
    expect(client.from).not.toHaveBeenCalled();
  });
  it("retains clinical admin access and denies directory-only admin",async()=>{
    f.identity={...a,role:"admin",isAdmin:true};
    await expect(requirePatientMediaAccess(shared,client)).resolves.toBeUndefined();
    f.identity={...a,role:"system_admin",isAdmin:false};
    await expect(requirePatientMediaAccess(shared,client)).rejects.toThrow();
    expect(client.from).not.toHaveBeenCalled();
  });
  it("rejects a delayed response even after re-login to the same account",async()=>{
    query.maybeSingle.mockImplementation(async()=>{f.epoch+=2;return {data:granted};});
    await expect(requirePatientMediaAccess(shared,client)).rejects.toThrow("session changed");
  });
});
