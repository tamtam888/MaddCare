// Candidate server-only adapter for the official Supabase Auth Admin SDK.
// createClient is injected by trusted server configuration, never by a caller.
import { PilotAdminError } from "./pilotAccountAdmin.js";

const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const ROLE=new Set(["therapist","admin","system_admin"]);
const fields=["medicalcare_therapist_id","medicalcare_role","medicalcare_active","medicalcare_request_id"];
const check=(condition,code="INVITATION_RECONCILIATION_REQUIRED")=>{if(!condition)throw new PilotAdminError(code);};
const validUuid=value=>typeof value==="string"&&UUID.test(value);
const validEmail=value=>typeof value==="string"&&value.length<=254&&/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
const noMedicalcareClaims=user=>fields.every(key=>!Object.hasOwn(user?.app_metadata??{},key));

export function createPilotInviteProvider({enabled=false, projectRef, secretKey, pilotOrigin, redirectTo, createClient, fetchImpl=globalThis.fetch}={}) {
  check(enabled===true,"DISABLED");
  check(typeof projectRef==="string"&&/^[a-z0-9]{20}$/.test(projectRef)&&
    typeof secretKey==="string"&&typeof createClient==="function"&&typeof fetchImpl==="function"&&
    typeof pilotOrigin==="string"&&/^https:\/\/[a-z0-9.-]+(?::[0-9]+)?$/i.test(pilotOrigin)&&
    redirectTo===pilotOrigin+"/auth/accept-invite","INVALID_CONFIGURATION");
  if (!secretKey.startsWith("sb_secret_")) {
    let claims;
    try { claims=JSON.parse(Buffer.from(secretKey.split(".")[1],"base64url").toString("utf8")); }
    catch { throw new PilotAdminError("INVALID_CONFIGURATION"); }
    check(claims?.role==="service_role"&&claims.ref===projectRef,"INVALID_CONFIGURATION");
  }
  const authOrigin=`https://${projectRef}.supabase.co`;
  const guardedFetch=(input,options={})=>{
    const url=new URL(typeof input==="string"?input:input.url);
    check(url.origin===authOrigin&&url.pathname.startsWith("/auth/v1/"),"INVALID_CONFIGURATION");
    return fetchImpl(input,{...options,redirect:"error",cache:"no-store",signal:AbortSignal.timeout(10000)});
  };
  let admin;
  try {
    admin=createClient(authOrigin,secretKey,{
      auth:{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false},global:{fetch:guardedFetch},
    }).auth.admin;
    check(typeof admin.inviteUserByEmail==="function"&&typeof admin.getUserById==="function"&&typeof admin.updateUserById==="function","INVALID_CONFIGURATION");
  } catch { throw new PilotAdminError("INVALID_CONFIGURATION"); }

  // No automatic retry, no raw error bodies, no logs of addresses or tokens.
  async function safeCall(callback) {
    try {
      const result=await callback();
      check(!result?.error&&result?.data?.user);
      return result.data.user;
    } catch { throw new PilotAdminError("INVITATION_RECONCILIATION_REQUIRED"); }
  }
  async function invite(email) {
    check(validEmail(email),"INVALID_REQUEST");
    const normalized=email.trim().toLowerCase();
    // No role/therapist ID in user-editable user_metadata.
    const user=await safeCall(()=>admin.inviteUserByEmail(normalized,{redirectTo}));
    check(validUuid(user.id)&&user.email?.toLowerCase()===normalized&&user.is_anonymous===false&&!user.email_confirmed_at&&noMedicalcareClaims(user));
    return {uid:user.id};
  }
  async function markInactive({uid,email,requestId,targetId,requestedRole}) {
    check(validUuid(uid)&&validUuid(requestId)&&validEmail(email)&&typeof targetId==="string"&&/^[0-9]{9}$/.test(targetId)&&ROLE.has(requestedRole),"INVALID_REQUEST");
    const user=await safeCall(()=>admin.getUserById(uid));
    check(user.id===uid&&user.email?.toLowerCase()===email.toLowerCase()&&user.is_anonymous===false&&!user.email_confirmed_at&&noMedicalcareClaims(user));
    const metadata={medicalcare_therapist_id:targetId,medicalcare_role:requestedRole,medicalcare_active:false,medicalcare_request_id:requestId};
    const updated=await safeCall(()=>admin.updateUserById(uid,{app_metadata:metadata}));
    check(updated.id===uid&&updated.email?.toLowerCase()===email.toLowerCase()&&fields.every(key=>updated.app_metadata?.[key]===metadata[key]));
    return {state:"inactive_metadata_verified"};
  }
  // Only invoked after a durable reviewed claim. No role/ID changes, no
  // activation retry and no user-supplied Auth identifier.
  async function markActive({uid,email,requestId,targetId,requestedRole}) {
    check(validUuid(uid)&&validUuid(requestId)&&validEmail(email)&&typeof targetId==="string"&&/^[0-9]{9}$/.test(targetId)&&ROLE.has(requestedRole),"INVALID_REQUEST");
    const expected={medicalcare_therapist_id:targetId,medicalcare_role:requestedRole,medicalcare_active:false,medicalcare_request_id:requestId};
    const matches=user=>user.id===uid&&user.email?.toLowerCase()===email.toLowerCase()&&user.is_anonymous===false&&!!user.email_confirmed_at&&
      fields.every(key=>user.app_metadata?.[key]===expected[key]);
    check(matches(await safeCall(()=>admin.getUserById(uid))));
    expected.medicalcare_active=true;
    const updated=await safeCall(()=>admin.updateUserById(uid,{app_metadata:{medicalcare_active:true}}));
    check(matches(updated));
    return {state:"active_metadata_verified"};
  }
  // The SQL stage has frozen the linked existing profile before this
  // operation. Do not change email, password, UID or clinical records.
  async function markRolePending({uid,email,requestId,targetId,expectedRole,requestedRole}){
    check(validUuid(uid)&&validUuid(requestId)&&validEmail(email)&&typeof targetId==="string"&&/^\d{9}$/.test(targetId)&&
      ROLE.has(expectedRole)&&ROLE.has(requestedRole)&&expectedRole!==requestedRole,"INVALID_REQUEST");
    const matchesUser=user=>user.id===uid&&user.email?.toLowerCase()===email.toLowerCase()&&user.is_anonymous===false&&!!user.email_confirmed_at;
    const current=await safeCall(()=>admin.getUserById(uid));
    check(matchesUser(current)&&current.app_metadata?.medicalcare_therapist_id===targetId&&
      current.app_metadata?.medicalcare_role===expectedRole&&current.app_metadata?.medicalcare_active===true);
    const metadata={medicalcare_therapist_id:targetId,medicalcare_role:requestedRole,medicalcare_active:false,medicalcare_request_id:requestId};
    const updated=await safeCall(()=>admin.updateUserById(uid,{app_metadata:metadata}));
    check(matchesUser(updated)&&fields.every(key=>updated.app_metadata?.[key]===metadata[key]));
    return {state:"role_pending_metadata_verified"};
  }
  return Object.freeze({projectRef,invite,markInactive,markActive,markRolePending});
}
