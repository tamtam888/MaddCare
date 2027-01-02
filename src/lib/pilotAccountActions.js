import { supabase } from "./supabase";
import { requirePilotIdentity, syntheticAuth, verifyPilotSession } from "./pilotSession";

const DEACTIVATE_PATH="/api/pilot/accounts/deactivate";
const INVITE_PATH="/api/pilot/accounts/invite";
const REVIEW_PATH="/api/pilot/accounts/invitation-review";
const ACTIVATE_PATH="/api/pilot/accounts/activate";
const ROLE_STAGE_PATH="/api/pilot/accounts/role-change";
const ROLE_REVIEW_PATH="/api/pilot/accounts/role-change-review";
const ROLE_RECOVER_PATH="/api/pilot/accounts/role-change-recover";
const ROLE_ACTIVATE_PATH="/api/pilot/accounts/role-change-activate";
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const ROLES=["therapist","admin","system_admin"];
const knownErrors=["INVALID_REQUEST","AUTH_REQUIRED","FORBIDDEN","REAUTH_REQUIRED","OUTCOME_UNKNOWN","INVITATION_RECONCILIATION_REQUIRED","ACTIVATION_RECONCILIATION_REQUIRED","AUTH_UNAVAILABLE","DATABASE_UNAVAILABLE","DISABLED"];
export const pilotAccountActionsEnabled=()=>!syntheticAuth&&import.meta.env.VITE_PILOT_ACCOUNT_ADMIN_ENABLED==="true";
export const pilotInvitationsEnabled=()=>pilotAccountActionsEnabled()&&import.meta.env.VITE_PILOT_INVITES_ENABLED==="true";
export const pilotActivationReviewEnabled=()=>pilotAccountActionsEnabled()&&import.meta.env.VITE_PILOT_ACTIVATION_REVIEW_ENABLED==="true";
export const pilotActivationEnabled=()=>pilotActivationReviewEnabled()&&import.meta.env.VITE_PILOT_ACTIVATION_ENABLED==="true";
export const pilotRoleChangesEnabled=()=>pilotAccountActionsEnabled()&&import.meta.env.VITE_PILOT_ROLE_CHANGES_ENABLED==="true";
export const pilotRoleActivationEnabled=()=>pilotRoleChangesEnabled()&&import.meta.env.VITE_PILOT_ROLE_ACTIVATION_ENABLED==="true";
export const pilotRoleRecoveryEnabled=()=>pilotRoleChangesEnabled()&&import.meta.env.VITE_PILOT_ROLE_RECOVERY_ENABLED==="true";
const roleTarget=(actor,target)=>Boolean(actor?.role==="admin"&&target&&typeof target.idNumber==="string"&&/^\d{9}$/.test(target.idNumber)&&
  target.idNumber!==actor.therapistId&&ROLES.includes(target.role));
export const mayChangeRole=(actor,target)=>roleTarget(actor,target)&&target.active===true;
export const mayReviewRole=(actor,target)=>roleTarget(actor,target)&&target.active===false;
export const mayReview=(actor,target)=>Boolean(actor&&target&&target.active===false&&typeof target.idNumber==="string"&&/^\d{9}$/.test(target.idNumber)&&target.idNumber!==actor.therapistId&&mayInvite(actor,target.role));
export const mayInvite=(actor,requestedRole)=>Boolean(actor&&ROLES.includes(requestedRole)&&(actor.role==="admin"||(actor.role==="system_admin"&&requestedRole==="therapist")));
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
  return sendAccountAction(actor,DEACTIVATE_PATH,{requestId,targetId:target.idNumber,expectedRole:target.role},["deactivated","already_applied"]);
}

export async function invitePilotAccount({requestId,targetId,requestedRole,email,displayName}){
  if(!pilotInvitationsEnabled())fail("DISABLED");
  if(typeof requestId!=="string"||!UUID.test(requestId)||typeof targetId!=="string"||!/^\d{9}$/.test(targetId)||
    typeof email!=="string"||email.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||
    typeof displayName!=="string"||displayName.trim().length<1||displayName.trim().length>120)fail("INVALID_REQUEST");
  const actor=requirePilotIdentity();
  if(targetId===actor.therapistId||!mayInvite(actor,requestedRole))fail("FORBIDDEN");
  return sendAccountAction(actor,INVITE_PATH,{requestId,targetId,requestedRole,email:email.toLowerCase(),displayName:displayName.trim()},["linked_inactive","reconciliation_required"]);
}

export async function reviewPilotInvitation(target){
  if(!pilotActivationReviewEnabled())fail("DISABLED");
  const actor=requirePilotIdentity();
  if(!mayReview(actor,target))fail("FORBIDDEN");
  return sendAccountAction(actor,REVIEW_PATH,{targetId:target.idNumber,requestedRole:target.role},
    ["not_eligible","awaiting_confirmation","awaiting_password_proof","awaiting_session_revocation","ready_for_review","reconciliation_required"],true);
}
export async function activatePilotInvitation({requestId,target}){
  if(!pilotActivationEnabled())fail("DISABLED");
  if(typeof requestId!=="string"||!UUID.test(requestId))fail("INVALID_REQUEST");
  const actor=requirePilotIdentity();
  if(!mayReview(actor,target))fail("FORBIDDEN");
  return sendAccountAction(actor,ACTIVATE_PATH,{requestId,targetId:target.idNumber,requestedRole:target.role},
    ["activated","already_activated","reconciliation_required"]);
}

export async function stagePilotRoleChange({requestId,target,requestedRole}){
  if(!pilotRoleChangesEnabled())fail("DISABLED");
  if(typeof requestId!=="string"||!UUID.test(requestId)||!ROLES.includes(requestedRole)||requestedRole===target?.role)fail("INVALID_REQUEST");
  const actor=requirePilotIdentity();
  if(!mayChangeRole(actor,target))fail("FORBIDDEN");
  return sendAccountAction(actor,ROLE_STAGE_PATH,{requestId,targetId:target.idNumber,expectedRole:target.role,requestedRole},
    ["role_staged_pending_signout","reconciliation_required","already_role_changed"]);
}

export async function reviewPilotRoleChange(target){
  if(!pilotRoleChangesEnabled())fail("DISABLED");
  const actor=requirePilotIdentity();
  if(!mayReviewRole(actor,target))fail("FORBIDDEN");
  return sendAccountAction(actor,ROLE_REVIEW_PATH,{targetId:target.idNumber,currentRole:target.role},
    ["not_eligible","awaiting_session_revocation","ready_for_review","reconciliation_required","ready_for_recovery","awaiting_recovery_signout"],"role");
}

export async function activatePilotRoleChange({requestId,target,requestedRole}){
  if(!pilotRoleActivationEnabled())fail("DISABLED");
  if(typeof requestId!=="string"||!UUID.test(requestId)||!ROLES.includes(requestedRole))fail("INVALID_REQUEST");
  const actor=requirePilotIdentity();
  if(!mayReviewRole(actor,target))fail("FORBIDDEN");
  return sendAccountAction(actor,ROLE_ACTIVATE_PATH,{requestId,targetId:target.idNumber,requestedRole},
    ["role_activated","already_role_changed","reconciliation_required"]);
}

export async function recoverPilotRoleChange({requestId,target,requestedRole}){
  if(!pilotRoleRecoveryEnabled())fail("DISABLED");
  if(typeof requestId!=="string"||!UUID.test(requestId)||!ROLES.includes(requestedRole))fail("INVALID_REQUEST");
  const actor=requirePilotIdentity();
  if(!mayReviewRole(actor,target)||target.role!==requestedRole)fail("FORBIDDEN");
  return sendAccountAction(actor,ROLE_RECOVER_PATH,{requestId,targetId:target.idNumber,requestedRole},
    ["role_activated","already_role_changed"]);
}

// All operations reuse the single verified session/HTTP boundary.
async function sendAccountAction(actor,path,payload,states,withReference=false){
  const initial=await supabase.auth.getSession();
  const session=initial?.data?.session;
  if(initial?.error||!session?.access_token||session?.user?.id!==actor.userId)fail("AUTH_REQUIRED");
  const verified=await verifyPilotSession();
  const latest=await supabase.auth.getSession();
  if(!same(actor,verified)||!same(actor,requirePilotIdentity())||latest?.error||
    latest?.data?.session?.access_token!==session.access_token||latest?.data?.session?.user?.id!==actor.userId)fail("AUTH_REQUIRED");
  let response, body;
  try{
    response=await fetch(path,{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+session.access_token},
      credentials:"omit",redirect:"error",cache:"no-store",signal:AbortSignal.timeout(15000),
      body:JSON.stringify(payload)});
    if(!response.headers.get("content-type")?.startsWith("application/json"))fail("OUTCOME_UNKNOWN");
    body=await response.json();
  }catch{fail("OUTCOME_UNKNOWN");}
  // Never apply a response to a different account session.
  if(!same(actor,requirePilotIdentity()))fail("OUTCOME_UNKNOWN");
  const end=await supabase.auth.getSession();
  if(end?.error||end?.data?.session?.access_token!==session.access_token||
    end?.data?.session?.user?.id!==actor.userId||!same(actor,requirePilotIdentity()))fail("OUTCOME_UNKNOWN");
  if(response.ok&&states.includes(body?.state)){
    if(!withReference)return body.state;
    if(body.state==="not_eligible")return {state:body.state};
    if(typeof body.requestId==="string"&&UUID.test(body.requestId)){
      if(withReference==="role"){
        if(!ROLES.includes(body.previousRole)||!ROLES.includes(body.requestedRole)||body.previousRole===body.requestedRole||
          ![body.previousRole,body.requestedRole].includes(payload.currentRole)||Object.keys(body).length!==4)fail("OUTCOME_UNKNOWN");
        return {state:body.state,requestId:body.requestId,previousRole:body.previousRole,requestedRole:body.requestedRole};
      }
      return {state:body.state,requestId:body.requestId};
    }
    fail("OUTCOME_UNKNOWN");
  }
  if(!response.ok&&knownErrors.includes(body?.error))fail(body.error);
  fail("OUTCOME_UNKNOWN");
}
