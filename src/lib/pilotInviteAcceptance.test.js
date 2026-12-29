import {describe,it,expect,vi} from "vitest";
import {createInviteAcceptance,createInvitePasswordProof,createInviteClient,readInviteHash,passwordIsValid} from "./pilotInviteAcceptance";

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

describe("pending invitation fresh password proof",()=>{
  const email="pending@example.invalid";
  const pending={...user,email};
  const proofSession={...session,user:pending};
  const success=()=>new Response(JSON.stringify({state:"password_proof_recorded"}),{headers:{"content-type":"application/json"}});
  function proofFixture(roleChange=false,allowRoleRecovery=false){
    const auth={signInWithPassword:vi.fn(async()=>({data:{session:proofSession}})),getUser:vi.fn(async()=>({data:{user:pending}})),
      getSession:vi.fn(async()=>({data:{session:proofSession}})),signOut:vi.fn(async()=>({error:null}))};
    const factory=vi.fn(()=>({auth})),fetcher=vi.fn(async()=>roleChange?new Response(JSON.stringify({state:"role_signout_verified"}),{headers:{"content-type":"application/json"}}):success());
    return {auth,factory,fetcher,flow:createInvitePasswordProof({factory,fetcher,now,roleChange,allowRoleRecovery})};
  }
  it("sends only the new isolated bearer and empty body, then requests global sign-out",async()=>{
    const f=proofFixture();
    expect(f.factory).not.toHaveBeenCalled();
    expect(await f.flow.submit(email,password)).toBe("proof_recorded_pending_review");
    expect(f.auth.signInWithPassword).toHaveBeenCalledExactlyOnceWith({email,password});
    expect(f.fetcher).toHaveBeenCalledExactlyOnceWith("/api/pilot/accounts/invitation-password-proof",expect.objectContaining({
      method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+session.access_token},
      body:"{}",credentials:"omit",redirect:"error",cache:"no-store"}));
    expect(f.auth.signOut).toHaveBeenCalledExactlyOnceWith({scope:"global"});
    expect(await f.flow.submit(email,password)).toBe("invalid");
  });
  it("role-change verification accepts an existing password, uses its own endpoint, then signs out only that isolated account",async()=>{
    const f=proofFixture(true);
    expect(await f.flow.submit(email,"existing")).toBe("proof_recorded_pending_review");
    expect(f.auth.signInWithPassword).toHaveBeenCalledExactlyOnceWith({email,password:"existing"});
    expect(f.fetcher).toHaveBeenCalledExactlyOnceWith("/api/pilot/accounts/role-change-signout",expect.objectContaining({body:"{}",headers:{"Content-Type":"application/json",Authorization:"Bearer "+session.access_token}}));
    expect(f.auth.signOut).toHaveBeenCalledExactlyOnceWith({scope:"global"});
  });
  it("recovery signout accepts active provider metadata only after separate server verification",async()=>{
    const f=proofFixture(true,true);
    const active={...pending,app_metadata:{...pending.app_metadata,medicalcare_active:true}};
    f.auth.getUser.mockResolvedValue({data:{user:active}});
    expect(await f.flow.submit(email,password)).toBe("proof_recorded_pending_review");
    expect(f.auth.signOut).toHaveBeenCalledExactlyOnceWith({scope:"global"});
    const denied=proofFixture(true,true);denied.auth.getUser.mockResolvedValue({data:{user:active}});
    denied.fetcher.mockResolvedValueOnce(new Response("{}",{status:403,headers:{"content-type":"application/json"}}));
    expect(await denied.flow.submit(email,password)).toBe("reconciliation_required");
    expect(denied.auth.signOut).toHaveBeenCalledExactlyOnceWith({scope:"local"});
  });
  it("role-change signout never accepts an invitation proof or an uncertain server response",async()=>{
    const f=proofFixture(true);f.fetcher.mockResolvedValueOnce(success());
    expect(await f.flow.submit(email,password)).toBe("reconciliation_required");
    expect(f.auth.signOut).toHaveBeenCalledExactlyOnceWith({scope:"local"});
    expect(await f.flow.submit(email,password)).toBe("invalid");
  });
  it("role-change signout denies an active identity and a failed global logout",async()=>{
    const f=proofFixture(true);
    f.auth.getUser.mockResolvedValueOnce({data:{user:{...pending,app_metadata:{...pending.app_metadata,medicalcare_active:true}}}});
    expect(await f.flow.submit(email,password)).toBe("invalid");
    expect(f.fetcher).not.toHaveBeenCalled();
    const g=proofFixture(true);g.auth.signOut.mockResolvedValueOnce({error:Error("synthetic")});
    expect(await g.flow.submit(email,password)).toBe("reconciliation_required");
    expect(g.auth.signOut.mock.calls).toEqual([[{scope:"global"}],[{scope:"local"}]]);
  });
  it.each([
    {...pending,app_metadata:{...pending.app_metadata,medicalcare_active:true}},
    {...pending,email:"different@example.invalid"},
    {...pending,app_metadata:{}},
    {...pending,id:"00000000-0000-4000-8000-000000000009"},
  ])("never submits or globally signs out an active, mismatched or unverified user",async invalid=>{
    const f=proofFixture();f.auth.getUser.mockResolvedValueOnce({data:{user:invalid}});
    expect(await f.flow.submit(email,password)).toBe("invalid");
    expect(f.fetcher).not.toHaveBeenCalled();
    expect(f.auth.signOut).toHaveBeenCalledExactlyOnceWith({scope:"local"});
  });
  it("refuses a changed isolated session before sending proof",async()=>{
    const f=proofFixture();f.auth.getSession.mockResolvedValueOnce({data:{session:{...session,access_token:"changed"}}});
    expect(await f.flow.submit(email,password)).toBe("invalid");
    expect(f.fetcher).not.toHaveBeenCalled();
  });
  it("rejects a changed pending identity after proof without global signout",async()=>{
    const f=proofFixture();f.auth.getUser.mockResolvedValueOnce({data:{user:pending}}).mockResolvedValueOnce({data:{user:{...pending,app_metadata:{...pending.app_metadata,medicalcare_active:true}}}});
    expect(await f.flow.submit(email,password)).toBe("reconciliation_required");
    expect(f.auth.signOut).toHaveBeenCalledExactlyOnceWith({scope:"local"});
  });
  it("ambiguous proof never retries or claims readiness",async()=>{
    const f=proofFixture();f.fetcher.mockRejectedValueOnce(Error("synthetic private error"));
    expect(await f.flow.submit(email,password)).toBe("reconciliation_required");
    expect(await f.flow.submit(email,password)).toBe("invalid");
    expect(f.fetcher).toHaveBeenCalledTimes(1);
    expect(f.auth.signOut).toHaveBeenCalledExactlyOnceWith({scope:"local"});
  });
  it("global logout failure requires review and local cleanup",async()=>{
    const f=proofFixture();f.auth.signOut.mockResolvedValueOnce({error:Error("synthetic")});
    expect(await f.flow.submit(email,password)).toBe("reconciliation_required");
    expect(f.auth.signOut.mock.calls).toEqual([[{scope:"global"}],[{scope:"local"}]]);
  });
  it("cancel during password login never submits any proof",async()=>{
    const f=proofFixture();let deliver;
    f.auth.signInWithPassword.mockReturnValueOnce(new Promise(resolve=>{deliver=resolve;}));
    const result=f.flow.submit(email,password);f.flow.close();deliver({data:{session:proofSession}});
    expect(await result).toBe("invalid");
    expect(f.fetcher).not.toHaveBeenCalled();
    expect(f.auth.signOut).toHaveBeenCalledExactlyOnceWith({scope:"local"});
  });
});
