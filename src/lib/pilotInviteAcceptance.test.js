import {describe,it,expect,vi} from "vitest";
import {createInviteAcceptance,createInviteClient,readInviteHash,passwordIsValid} from "./pilotInviteAcceptance";

const token="synthetic_token_hash_for_test";
const uid="00000000-0000-4000-8000-000000000001";
const requestId="00000000-0000-4000-a000-000000000001";
const now=()=>1760000000000;
const user={id:uid,is_anonymous:false,email_confirmed_at:"2026-01-01",app_metadata:{
  medicalcare_active:false,medicalcare_request_id:requestId,medicalcare_role:"therapist",medicalcare_therapist_id:"100000001"}};
const session={user,access_token:"synthetic-session-token",expires_at:now()/1000+300};
const password="synthetic-long-password";
function fixture(){
  const auth={verifyOtp:vi.fn(async()=>({data:{session}})),getUser:vi.fn(async()=>({data:{user}})),
    getSession:vi.fn(async()=>({data:{session}})),updateUser:vi.fn(async()=>({data:{user}})),
    signOut:vi.fn(async()=>({error:null}))};
  const factory=vi.fn(()=>({auth}));
  return {auth,factory,flow:createInviteAcceptance({factory,now})};
}
const location=(hash,search="")=>({pathname:"/auth/accept-invite",search,hash});
describe("invite callback and isolated Auth session",()=>{
  it("only accepts the exact invite fragment, not query or implicit bearer tokens",()=>{
    expect(readInviteHash(location("#token_hash="+token+"&type=invite"))).toBe(token);
    for(const hash of ["","#access_token=synthetic&refresh_token=synthetic&type=invite","#token_hash="+token+"&type=recovery",
      "#token_hash="+token+"&type=invite&type=invite","#token_hash="+token+"&type=invite&next=/patients","#token_hash=short&type=invite"]){
      expect(readInviteHash(location(hash))).toBeNull();
    }
    expect(readInviteHash(location("#token_hash="+token+"&type=invite","?code=synthetic"))).toBeNull();
    expect(readInviteHash({...location("#token_hash="+token+"&type=invite"),pathname:"/login"})).toBeNull();
  });
  it("uses separate nonpersistent SDK configuration and refuses secret/foreign project keys",()=>{
    const factory=vi.fn(()=>({}));
    const url="https://syntheticproject0001.supabase.co";
    createInviteClient({url,key:"sb_publishable_synthetic",factory});
    expect(factory).toHaveBeenCalledWith(url,"sb_publishable_synthetic",{auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false,storageKey:"mc-isolated-invitation-v1"}});
    expect(()=>createInviteClient({url,key:"sb_secret_synthetic",factory})).toThrow("INVITE_UNAVAILABLE");
    expect(()=>createInviteClient({url:"https://else.example.invalid",key:"sb_publishable_synthetic",factory})).toThrow("INVITE_UNAVAILABLE");
  });
  it("does not contact Auth before explicit verify; only accepts one verification attempt",async()=>{
    const f=fixture();
    expect(f.factory).not.toHaveBeenCalled();
    expect(await f.flow.begin(token)).toBe("verified");
    expect(f.auth.verifyOtp).toHaveBeenCalledWith({token_hash:token,type:"invite"});
    expect(f.auth.getUser).toHaveBeenCalledWith(session.access_token);
    expect(await f.flow.begin(token)).toBe("invalid");
    expect(f.auth.verifyOtp).toHaveBeenCalledTimes(1);
    await f.flow.close();
  });
  it.each([
    {...user,app_metadata:{...user.app_metadata,medicalcare_active:true}},
    {...user,app_metadata:{...user.app_metadata,medicalcare_role:"unknown"}},
    {...user,app_metadata:{} ,user_metadata:user.app_metadata},
    {...user,email_confirmed_at:null},
    {...user,is_anonymous:true},
    {...user,id:"00000000-0000-4000-8000-000000000002"},
  ])("denies unverified or incompatible provider identity",async changed=>{
    const f=fixture();f.auth.getUser.mockResolvedValueOnce({data:{user:changed}});
    expect(await f.flow.begin(token)).toBe("invalid");
    expect(await f.flow.setPassword(password,password)).toBe("invalid");
    expect(f.auth.updateUser).not.toHaveBeenCalled();
    expect(f.auth.signOut).toHaveBeenCalledWith({scope:"local"});
  });
  it("rejects an expired or failed verification",async()=>{
    const f=fixture();f.auth.verifyOtp.mockResolvedValueOnce({data:{session:{...session,expires_at:now()/1000-1}}});
    expect(await f.flow.begin(token)).toBe("invalid");
    const g=fixture();g.auth.verifyOtp.mockResolvedValueOnce({error:new Error("private provider failure")});
    expect(await g.flow.begin(token)).toBe("invalid");
  });
  it("validates matching password by minimum length and maximum UTF8 bytes",()=>{
    expect(passwordIsValid("short","short")).toBe(false);
    expect(passwordIsValid(password,"different")).toBe(false);
    expect(passwordIsValid("א".repeat(37),"א".repeat(37))).toBe(false);
    expect(passwordIsValid("א".repeat(12),"א".repeat(12))).toBe(true);
  });
  it("updates only invited user's own password and signs out isolated session",async()=>{
    const f=fixture();await f.flow.begin(token);
    expect(await f.flow.setPassword("short","short")).toBe("password_invalid");
    expect(f.auth.updateUser).not.toHaveBeenCalled();
    expect(await f.flow.setPassword(password,password)).toBe("password_saved_pending_activation");
    expect(f.auth.updateUser).toHaveBeenCalledExactlyOnceWith({password});
    expect(f.auth.signOut).toHaveBeenCalledExactlyOnceWith({scope:"local"});
    expect(await f.flow.setPassword(password,password)).toBe("invalid");
  });
  it("rechecks uncancelled current identity and refuses role changes during setup",async()=>{
    const f=fixture();await f.flow.begin(token);
    f.auth.getUser.mockResolvedValueOnce({data:{user:{...user,app_metadata:{...user.app_metadata,medicalcare_role:"admin"}}}});
    expect(await f.flow.setPassword(password,password)).toBe("reconciliation_required");
    expect(f.auth.updateUser).not.toHaveBeenCalled();
  });
  it("refuses a current session switch",async()=>{
    const f=fixture();await f.flow.begin(token);
    f.auth.getSession.mockResolvedValueOnce({data:{session}}).mockResolvedValueOnce({data:{session:{...session,access_token:"different"}}});
    expect(await f.flow.setPassword(password,password)).toBe("reconciliation_required");
    expect(f.auth.updateUser).not.toHaveBeenCalled();
  });
  it("uncertain password result never retries",async()=>{
    const f=fixture();await f.flow.begin(token);
    f.auth.updateUser.mockRejectedValueOnce(Error("sensitive server error"));
    expect(await f.flow.setPassword(password,password)).toBe("reconciliation_required");
    expect(await f.flow.setPassword(password,password)).toBe("invalid");
    expect(f.auth.updateUser).toHaveBeenCalledTimes(1);
    expect(f.auth.signOut).toHaveBeenCalledTimes(1);
  });
  it("closes a pending callback without exposing an identity",async()=>{
    const f=fixture();let deliver;
    f.auth.verifyOtp.mockReturnValueOnce(new Promise(resolve=>{deliver=resolve;}));
    const pending=f.flow.begin(token);
    await f.flow.close();deliver({data:{session}});
    expect(await pending).toBe("invalid");
    expect(f.auth.updateUser).not.toHaveBeenCalled();
    expect(f.auth.signOut).toHaveBeenCalledTimes(1);
  });
});
