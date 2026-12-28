import { supabase } from "./supabase";
import { requirePilotIdentity, syntheticAuth, verifyPilotSession } from "./pilotSession";

const PATH="/api/pilot/accounts/deactivate";
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const ROLES=["therapist","admin","system_admin"];
const knownErrors=["INVALID_REQUEST","AUTH_REQUIRED","FORBIDDEN","REAUTH_REQUIRED","OUTCOME_UNKNOWN","AUTH_UNAVAILABLE","DATABASE_UNAVAILABLE","DISABLED"];
export const pilotAccountActionsEnabled=()=>!syntheticAuth&&import.meta.env.VITE_PILOT_ACCOUNT_ADMIN_ENABLED==="true";
export const mayDeactivate=(actor,target)=>Boolean(actor&&target&&target.active===true&&
  typeof target.idNumber==="string"&&/^\d{9}$/.test(target.idNumber)&&target.idNumber!==actor.therapistId&&ROLES.includes(target.role)&&
  (actor.role==="admin"||(actor.role==="system_admin"&&target.role==="therapist")));
const same=(a,b)=>Boolean(a&&b&&a.userId===b.userId&&a.therapistId===b.therapistId&&a.role===b.role);
const fail=code=>{throw Error(code);};

export async function deactivatePilotAccount({requestId,target}){
  if(!pilotAccountActionsEnabled())fail("DISABLED");
  if(typeof requestId!=="string"||!UUID.test(requestId))fail("INVALID_REQUEST");
  const actor=requirePilotIdentity();
  if(!mayDeactivate(actor,target))fail("FORBIDDEN");
  const initial=await supabase.auth.getSession();
  const session=initial?.data?.session;
  if(initial?.error||!session?.access_token||session?.user?.id!==actor.userId)fail("AUTH_REQUIRED");
  const verified=await verifyPilotSession();
  const latest=await supabase.auth.getSession();
  if(!same(actor,verified)||!same(actor,requirePilotIdentity())||latest?.error||
    latest?.data?.session?.access_token!==session.access_token||latest?.data?.session?.user?.id!==actor.userId)fail("AUTH_REQUIRED");
  let response, body;
  try{
    response=await fetch(PATH,{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+session.access_token},
      credentials:"omit",redirect:"error",cache:"no-store",signal:AbortSignal.timeout(15000),
      body:JSON.stringify({requestId,targetId:target.idNumber,expectedRole:target.role})});
    if(!response.headers.get("content-type")?.startsWith("application/json"))fail("OUTCOME_UNKNOWN");
    body=await response.json();
  }catch{fail("OUTCOME_UNKNOWN");}
  // Never apply a response to a different account session.
  if(!same(actor,requirePilotIdentity()))fail("OUTCOME_UNKNOWN");
  const end=await supabase.auth.getSession();
  if(end?.error||end?.data?.session?.access_token!==session.access_token||
    end?.data?.session?.user?.id!==actor.userId||!same(actor,requirePilotIdentity()))fail("OUTCOME_UNKNOWN");
  if(response.ok&&["deactivated","already_applied"].includes(body?.state))return body.state;
  if(!response.ok&&knownErrors.includes(body?.error))fail(body.error);
  fail("OUTCOME_UNKNOWN");
}
