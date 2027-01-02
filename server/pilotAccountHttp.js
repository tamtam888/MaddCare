// Candidate HTTP boundary, intentionally not mounted in server.js.
// Same-origin pilot only; no public AI-proxy route or live configuration.
import { PilotAdminError } from "./pilotAccountAdmin.js";

export const DEACTIVATE_PATH="/api/pilot/accounts/deactivate";
export const INVITE_PATH="/api/pilot/accounts/invite";
export const REVIEW_PATH="/api/pilot/accounts/invitation-review";
export const ACTIVATE_PATH="/api/pilot/accounts/activate";
export const PROOF_PATH="/api/pilot/accounts/invitation-password-proof";
export const ROLE_SIGNOUT_PATH="/api/pilot/accounts/role-change-signout";
export const ROLE_STAGE_PATH="/api/pilot/accounts/role-change";
export const ROLE_REVIEW_PATH="/api/pilot/accounts/role-change-review";
export const ROLE_RECOVER_PATH="/api/pilot/accounts/role-change-recover";
export const ROLE_ACTIVATE_PATH="/api/pilot/accounts/role-change-activate";
const MAX_BYTES=2048;
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const ROLES=new Set(["therapist","admin","system_admin"]);
const STATUS={INVALID_REQUEST:400,AUTH_REQUIRED:401,FORBIDDEN:403,REAUTH_REQUIRED:403,
  OUTCOME_UNKNOWN:409,INVITATION_RECONCILIATION_REQUIRED:409,ACTIVATION_RECONCILIATION_REQUIRED:409,AUTH_UNAVAILABLE:503,DATABASE_UNAVAILABLE:503,DISABLED:503};
const reply=(status,body)=>new Response(JSON.stringify(body),{status,headers:{
  "Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store",
  "X-Content-Type-Options":"nosniff","Referrer-Policy":"no-referrer",
}});

async function readLimited(request){
  const length=request.headers.get("content-length");
  if(length!==null&&(!/^\d+$/.test(length)||Number(length)>MAX_BYTES))throw new PilotAdminError("INVALID_REQUEST");
  if(!request.body)throw new PilotAdminError("INVALID_REQUEST");
  const reader=request.body.getReader();
  let size=0, text="";
  const decoder=new TextDecoder("utf-8",{fatal:true});
  try{
    while(true){
      const {value,done}=await reader.read();
      if(done)break;
      size+=value.byteLength;
      if(size>MAX_BYTES){void reader.cancel().catch(()=>{});throw Error();}
      text+=decoder.decode(value,{stream:true});
    }
    return JSON.parse(text+decoder.decode());
  }catch{throw new PilotAdminError("INVALID_REQUEST");}
  finally{reader.releaseLock();}
}

export function createPilotAccountHttp({enabled=false,enableInvites=false,enableActivationReview=false,enableActivation=false,enablePasswordProof=false,enableRoleChanges=false,enableRoleReview=false,enableRoleSignout=false,enableRoleRecovery=false,allowedOrigin,service}={}){
  if(enabled!==true)return async()=>reply(503,{error:"DISABLED"});
  if(typeof allowedOrigin!=="string"||!/^https:\/\/[a-z0-9.-]+(?::[0-9]+)?$/i.test(allowedOrigin)||
    typeof service?.execute!=="function"||(enableInvites===true&&typeof service?.sendInvitation!=="function")||
    (enableActivationReview===true&&typeof service?.reviewDirectoryInvitation!=="function")||
    (enablePasswordProof===true&&(enableActivationReview!==true||typeof service?.recordInvitationPasswordProof!=="function"))||
    (enableRoleReview===true&&typeof service?.reviewDirectoryRoleChange!=="function")||
    (enableRoleSignout===true&&typeof service?.authorizeRoleChangeSignout!=="function")||
    (enableRoleRecovery===true&&typeof service?.recoverRoleChange!=="function")||
    (enableRoleChanges===true&&(typeof service?.stageRoleChange!=="function"||typeof service?.activateRoleChange!=="function"))||
    (enableActivation===true&&(enableActivationReview!==true||typeof service?.activateInvitation!=="function")))throw new PilotAdminError("INVALID_CONFIGURATION");
  return async request=>{
    try{
      const url=new URL(request.url);
      if(url.origin!==allowedOrigin||![DEACTIVATE_PATH,INVITE_PATH,REVIEW_PATH,ACTIVATE_PATH,PROOF_PATH,ROLE_STAGE_PATH,ROLE_ACTIVATE_PATH,ROLE_REVIEW_PATH,ROLE_SIGNOUT_PATH,ROLE_RECOVER_PATH].includes(url.pathname)||url.search||url.hash)return reply(404,{error:"NOT_FOUND"});
      const inviting=url.pathname===INVITE_PATH, reviewing=url.pathname===REVIEW_PATH, activating=url.pathname===ACTIVATE_PATH, proving=url.pathname===PROOF_PATH;
      const roleStage=url.pathname===ROLE_STAGE_PATH,roleActivate=url.pathname===ROLE_ACTIVATE_PATH,roleRecover=url.pathname===ROLE_RECOVER_PATH;
      if(roleRecover&&enableRoleRecovery!==true)return reply(503,{error:"DISABLED"});
      const roleReview=url.pathname===ROLE_REVIEW_PATH,roleSignout=url.pathname===ROLE_SIGNOUT_PATH;
      if(roleSignout&&enableRoleSignout!==true)return reply(503,{error:"DISABLED"});
      if(roleReview&&enableRoleReview!==true)return reply(503,{error:"DISABLED"});
      if((roleStage||roleActivate)&&enableRoleChanges!==true)return reply(503,{error:"DISABLED"});
      if(proving&&enablePasswordProof!==true)return reply(503,{error:"DISABLED"});
      if((reviewing&&enableActivationReview!==true)||(activating&&enableActivation!==true))return reply(503,{error:"DISABLED"});
      if(inviting&&enableInvites!==true)return reply(503,{error:"DISABLED"});
      if(request.method!=="POST")return reply(405,{error:"METHOD_NOT_ALLOWED"});
      if(request.headers.get("origin")!==allowedOrigin)return reply(403,{error:"FORBIDDEN"});
      if(!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers.get("content-type")||""))return reply(415,{error:"INVALID_REQUEST"});
      const authorization=request.headers.get("authorization");
      if(typeof authorization!=="string"||!/^Bearer [A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(authorization)||authorization.length>16400)return reply(401,{error:"AUTH_REQUIRED"});
      const input=await readLimited(request);
      // The invited user's verified token supplies all identity fields.
      // Never accept a password, target UID, request ID or asserted role.
      if(proving||roleSignout){
        if(!input||typeof input!=="object"||Array.isArray(input)||Object.keys(input).length!==0)return reply(400,{error:"INVALID_REQUEST"});
        const result=roleSignout?await service.authorizeRoleChangeSignout({origin:allowedOrigin,authorization}):
          await service.recordInvitationPasswordProof({origin:allowedOrigin,authorization});
        return result?.state===(roleSignout?"role_signout_verified":"password_proof_recorded")
          ?reply(200,{state:result.state}):reply(503,{error:"OUTCOME_UNKNOWN"});
      }
      if(roleReview){
        if(!input||typeof input!=="object"||Array.isArray(input)||Object.keys(input).length!==2||
          !Object.hasOwn(input,"targetId")||!Object.hasOwn(input,"currentRole")||
          typeof input.targetId!=="string"||!/^\d{9}$/.test(input.targetId)||!ROLES.has(input.currentRole))return reply(400,{error:"INVALID_REQUEST"});
        const result=await service.reviewDirectoryRoleChange({origin:allowedOrigin,authorization,body:input});
        if(result?.state==="not_eligible")return reply(200,{state:result.state});
        if(!["awaiting_session_revocation","ready_for_review","reconciliation_required","ready_for_recovery","awaiting_recovery_signout"].includes(result?.state)||
          typeof result.requestId!=="string"||!UUID.test(result.requestId)||!ROLES.has(result.previousRole)||!ROLES.has(result.requestedRole)||
          result.previousRole===result.requestedRole||![result.previousRole,result.requestedRole].includes(input.currentRole))return reply(503,{error:"OUTCOME_UNKNOWN"});
        return reply(200,{state:result.state,requestId:result.requestId,previousRole:result.previousRole,requestedRole:result.requestedRole});
      }
      if(roleStage||roleActivate||roleRecover){
        const fields=roleStage?["requestId","targetId","expectedRole","requestedRole"]:["requestId","targetId","requestedRole"];
        if(!input||typeof input!=="object"||Array.isArray(input)||Object.keys(input).length!==fields.length||
          !fields.every(k=>Object.hasOwn(input,k))||typeof input.requestId!=="string"||!UUID.test(input.requestId)||
          typeof input.targetId!=="string"||!/^\d{9}$/.test(input.targetId)||!ROLES.has(input.requestedRole)||
          (roleStage&&(!ROLES.has(input.expectedRole)||input.expectedRole===input.requestedRole)))return reply(400,{error:"INVALID_REQUEST"});
        const result=roleStage?await service.stageRoleChange({origin:allowedOrigin,authorization,body:input}):
          roleRecover?await service.recoverRoleChange({origin:allowedOrigin,authorization,body:input}):await service.activateRoleChange({origin:allowedOrigin,authorization,body:input});
        const states=roleStage?["role_staged_pending_signout","reconciliation_required","already_role_changed"]:
          ["role_activated","reconciliation_required","already_role_changed"];
        return states.includes(result?.state)?reply(200,{state:result.state}):reply(503,{error:"OUTCOME_UNKNOWN"});
      }
      const keys=inviting?["requestId","targetId","requestedRole","email","displayName"]:reviewing?["targetId","requestedRole"]:activating?["requestId","targetId","requestedRole"]:["requestId","targetId","expectedRole"];
      if(!input||typeof input!=="object"||Array.isArray(input)||Object.keys(input).length!==keys.length||
        !keys.every(k=>Object.hasOwn(input,k))||(!reviewing&&(typeof input.requestId!=="string"||!UUID.test(input.requestId)))||
        typeof input.targetId!=="string"||!/^\d{9}$/.test(input.targetId)||!ROLES.has(input[inviting||reviewing||activating?"requestedRole":"expectedRole"]))return reply(400,{error:"INVALID_REQUEST"});
      if(inviting&&(typeof input.email!=="string"||input.email.length>254||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email)||typeof input.displayName!=="string"||
        input.displayName.trim().length<1||input.displayName.trim().length>120))return reply(400,{error:"INVALID_REQUEST"});
      const result=inviting
        ?await service.sendInvitation({origin:allowedOrigin,authorization,body:input})
        :reviewing?await service.reviewDirectoryInvitation({origin:allowedOrigin,authorization,body:input})
        :activating?await service.activateInvitation({origin:allowedOrigin,authorization,body:input})
        :await service.execute({origin:allowedOrigin,authorization,body:{operation:"deactivate",...input}});
      const states=inviting?["linked_inactive","reconciliation_required"]:reviewing?["not_eligible","awaiting_confirmation","awaiting_password_proof","awaiting_session_revocation","ready_for_review","reconciliation_required"]:activating?["activated","already_activated","reconciliation_required"]:["deactivated","already_applied"];
      if(!states.includes(result?.state))return reply(503,{error:"OUTCOME_UNKNOWN"});
      if(reviewing&&result.state!=="not_eligible"){
        if(typeof result.requestId!=="string"||!UUID.test(result.requestId))return reply(503,{error:"OUTCOME_UNKNOWN"});
        return reply(200,{state:result.state,requestId:result.requestId});
      }
      return reply(200,{state:result.state});
    }catch(error){
      // Only reviewed codes; never forward upstream responses, stack traces or IDs.
      const code=error instanceof PilotAdminError&&Object.hasOwn(STATUS,error.code)?error.code:"OUTCOME_UNKNOWN";
      return reply(STATUS[code],{error:code});
    }
  };
}
