import { describe, expect, it, vi } from "vitest";
import { createMediaAuthorizer } from "./mediaAuthorization";

const A="100000001", B="100000002", P="synthetic-patient";
const TOKEN="synthetic.header.signature";
const config={authUrl:"https://izuowmxsmpaxodookqib.supabase.co",publishableKey:"sb_publishable_fixture",reviewedRls:true};
function fixture({role="therapist", actor=A, owner=A, shared=[], user={}, profile={}, patient={}, authError=null, profileError=null, patientError=null}={}) {
  const values={
    profiles:{national_id:actor,role,active:true,...profile},
    mc_patients:{id_number:P,therapist_id:owner,allowed_therapists:shared,video_consent:true,video_consent_date:"2026-01-01T00:00:00Z",...patient},
  };
  const makeQuery=table=>({
    select:vi.fn(function(){return this;}),
    eq:vi.fn(function(){return this;}),
    maybeSingle:vi.fn(async()=>({data:values[table],error:table==="profiles"?profileError:patientError})),
  });
  const client={
    auth:{getUser:vi.fn(async()=>({data:{user:{id:"synthetic-user",email_confirmed_at:"2026-01-01",is_anonymous:false,app_metadata:{medicalcare_therapist_id:actor,medicalcare_role:role,medicalcare_active:true},...user}},error:authError}))},
    from:vi.fn(makeQuery),
  };
  const createClient=vi.fn(()=>client);
  return {client,createClient,authorize:createMediaAuthorizer({...config,createClient})};
}
const request={authorization:`Bearer ${TOKEN}`,patientId:P,operation:"list"};

describe("MaddVideo server authorization (synthetic review)",()=>{
  it("fails closed before RLS rollout or with the wrong project or privileged key",async()=>{
    const createClient=vi.fn();
    for(const overrides of [{reviewedRls:false},{reviewedRls:"false"},{authUrl:"https://other.supabase.co"},{publishableKey:"sb_secret_fixture"}]) {
      expect(await createMediaAuthorizer({...config,createClient,...overrides})(request)).toEqual({ok:false,status:503});
    }
    expect(createClient).not.toHaveBeenCalled();
  });
  it("rejects missing authorization or forged URL identity and does not query",async()=>{
    const f=fixture();
    expect(await f.authorize({patientId:P,tid:A,role:"admin",token:TOKEN})).toEqual({ok:false,status:401});
    expect(f.createClient).not.toHaveBeenCalled();
  });
  it("rejects invalid patient paths without network",async()=>{
    const f=fixture();
    expect(await f.authorize({...request,patientId:"../other-patient"})).toEqual({ok:false,status:400});
    expect(f.createClient).not.toHaveBeenCalled();
  });
  it("verifies the token and checks both profile and patient using a scoped client",async()=>{
    const f=fixture();
    expect(await f.authorize(request)).toEqual({ok:true,patientId:P,actor:{userId:"synthetic-user",therapistId:A,role:"therapist"}});
    expect(f.client.auth.getUser).toHaveBeenCalledWith(TOKEN);
    expect(f.createClient).toHaveBeenCalledWith(config.authUrl,config.publishableKey,expect.objectContaining({global:{headers:{Authorization:`Bearer ${TOKEN}`}}}));
    expect(f.client.from.mock.calls).toEqual([["profiles"],["mc_patients"]]);
    expect(f.client.from.mock.results[1].value.eq).toHaveBeenCalledWith("id_number",P);
  });
  it("denies another therapist even if a legacy response accidentally contains the patient",async()=>{
    const f=fixture({owner:B});
    expect(await f.authorize({...request,tid:B,role:"admin",activePatients:[P]})).toEqual({ok:false,status:403});
  });
  it("permits only explicitly shared patients and the verified clinical admin",async()=>{
    expect((await fixture({owner:B,shared:[A]}).authorize(request)).ok).toBe(true);
    expect((await fixture({owner:B,role:"admin"}).authorize(request)).ok).toBe(true);
  });
  it("denies operational admin even when listed as patient owner",async()=>{
    const f=fixture({role:"system_admin"});
    expect(await f.authorize(request)).toEqual({ok:false,status:403});
    expect(f.client.from).not.toHaveBeenCalled();
  });
  it.each([
    {authError:{message:"invalid token"}},
    {user:{is_anonymous:true}},
    {user:{email_confirmed_at:null}},
    {user:{app_metadata:{},user_metadata:{medicalcare_therapist_id:A,medicalcare_role:"admin",medicalcare_active:true}}},
    {profile:{active:false}},
    {profile:{role:"admin"}},
    {profileError:{code:"42501"}},
    {patientError:{code:"42501"}},
    {patient:{id_number:"other-patient"}},
  ])("fails closed on invalid identity, membership or record: %j",async options=>{
    expect((await fixture(options).authorize(request)).ok).toBe(false);
  });
  it("requires an explicit recognized media operation",async()=>{
    const f=fixture();
    expect(await f.authorize({...request,operation:undefined})).toEqual({ok:false,status:400});
    expect(f.createClient).not.toHaveBeenCalled();
  });
  it.each(["capture","upload"])("requires current dated consent for %s",async operation=>{
    expect((await fixture().authorize({...request,operation})).ok).toBe(true);
    for (const patient of [
      {video_consent:false}, {video_consent:"true"}, {video_consent:null},
      {video_consent_date:null}, {video_consent_date:"invalid"},
      {video_consent_date:"2999-01-01T00:00:00Z"},
    ]) {
      expect(await fixture({patient}).authorize({...request,operation})).toEqual({ok:false,status:403});
    }
    expect((await fixture({role:"admin",patient:{video_consent:false}}).authorize({...request,operation})).ok).toBe(false);
  });
  it("does not expose internal errors or credentials",async()=>{
    const createClient=vi.fn(()=>{throw new Error("secret upstream error")});
    expect(await createMediaAuthorizer({...config,createClient})(request)).toEqual({ok:false,status:503});
  });
});
