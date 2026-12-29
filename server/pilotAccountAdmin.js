// Review transport for the existing private pilot SQL operations.
// Not mounted in server.js. No live credentials or enabled routes.
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const ID = /^[0-9]{9}$/;
const ROLES = new Set(["therapist", "admin", "system_admin"]);
const ADMIN = new Set(["admin", "system_admin"]);
const FRESH_SECONDS = 600;
const ACTIVE_METHODS = new Set(["password", "otp", "totp"]);
const validUuid = value => typeof value === "string" && UUID.test(value);
const validId = value => typeof value === "string" && ID.test(value);
const validRole = value => typeof value === "string" && ROLES.has(value);

export class PilotAdminError extends Error {
  constructor(code) { super(code); this.name = "PilotAdminError"; this.code = code; }
}
const require = (condition, code) => { if (!condition) throw new PilotAdminError(code); };

function validateBody(body) {
  require(body && typeof body === "object" && !Array.isArray(body), "INVALID_REQUEST");
  const fields = {
    deactivate: ["operation", "requestId", "targetId", "expectedRole"],
    reserve_invitation: ["operation", "requestId", "targetId", "requestedRole"],
    stage_role_change: ["operation", "requestId", "targetId", "expectedRole", "requestedRole"],
  };
  const keys = Object.hasOwn(fields, body.operation) ? fields[body.operation] : null;
  require(keys && Object.keys(body).length === keys.length && keys.every(key => Object.hasOwn(body,key)), "INVALID_REQUEST");
  require(validUuid(body.requestId) && validId(body.targetId), "INVALID_REQUEST");
  if (keys.includes("expectedRole")) require(validRole(body.expectedRole), "INVALID_REQUEST");
  if (keys.includes("requestedRole")) require(validRole(body.requestedRole), "INVALID_REQUEST");
  if (body.operation === "stage_role_change") require(body.expectedRole !== body.requestedRole, "INVALID_REQUEST");
  // Copy allowlisted scalars, never a client-supplied role/UID, SQL or claims.
  return Object.fromEntries(keys.map(key => [key,body[key]]));
}

function recent(claims, now) {
  return Array.isArray(claims.amr) && claims.amr.some(entry =>
    ACTIVE_METHODS.has(entry?.method) && Number.isSafeInteger(entry.timestamp) &&
    entry.timestamp <= now && entry.timestamp >= now - FRESH_SECONDS);
}
function currentMetadata(value) {
  if (!value || !ADMIN.has(value.medicalcare_role) || !validId(value.medicalcare_therapist_id) ||
      value.medicalcare_active !== true) return null;
  return { medicalcare_role: value.medicalcare_role, medicalcare_therapist_id: value.medicalcare_therapist_id, medicalcare_active: true };
}
function pendingMetadata(value,allowActive=false) {
  if (!value || !validRole(value.medicalcare_role) || !validId(value.medicalcare_therapist_id) ||
      (value.medicalcare_active !== false && !(allowActive&&value.medicalcare_active===true)) || !validUuid(value.medicalcare_request_id)) return null;
  return { medicalcare_role:value.medicalcare_role, medicalcare_therapist_id:value.medicalcare_therapist_id,
    medicalcare_active:value.medicalcare_active, medicalcare_request_id:value.medicalcare_request_id };
}
function sameMetadata(a,b) {
  return a && b && a.medicalcare_role === b.medicalcare_role &&
    a.medicalcare_therapist_id === b.medicalcare_therapist_id &&
    a.medicalcare_active === b.medicalcare_active && a.medicalcare_request_id === b.medicalcare_request_id;
}
function decodeClaims(token) {
  require(typeof token === "string" && token.length <= 16384 &&
    /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token), "AUTH_REQUIRED");
  try {
    const claims = JSON.parse(Buffer.from(token.split(".")[1],"base64url").toString("utf8"));
    require(claims && typeof claims === "object" && !Array.isArray(claims),"AUTH_REQUIRED");
    return claims;
  } catch { throw new PilotAdminError("AUTH_REQUIRED"); }
}

export function createPilotAccountAdmin({ enabled = false, projectRef, publicKey, allowedOrigin,
  pool, inviteProvider, enableInvites = false, enableActivationReview = false, enableActivation = false, enableRoleActivation = false, enableRolePreparation = false, enableRoleReview = false, enableRoleSignout = false, enableRoleRecovery = false, fetchImpl = globalThis.fetch, now = () => Math.floor(Date.now()/1000) } = {}) {
  // Explicit opt-in plus exact project and origin. Never infer configuration
  // from a browser URL, cookies or the AI proxy's permissive CORS default.
  require(enabled === true,"DISABLED");
  require(typeof projectRef === "string" && /^[a-z0-9]{20}$/.test(projectRef) &&
    typeof publicKey === "string" && publicKey.length > 0 &&
    typeof allowedOrigin === "string" && /^https:\/\/[a-z0-9.-]+(?::[0-9]+)?$/i.test(allowedOrigin)
    && pool && typeof pool.connect === "function" && typeof fetchImpl === "function","INVALID_CONFIGURATION");
  require(!publicKey.startsWith("sb_secret_"),"INVALID_CONFIGURATION");
  // Guard against loading a legacy service-role JWT into the public-key slot.
  if (publicKey.includes(".")) {
    let keyClaims;
    try { keyClaims = JSON.parse(Buffer.from(publicKey.split(".")[1],"base64url").toString("utf8")); }
    catch { throw new PilotAdminError("INVALID_CONFIGURATION"); }
    require(keyClaims?.role === "anon","INVALID_CONFIGURATION");
  } else require(publicKey.startsWith("sb_publishable_"),"INVALID_CONFIGURATION");
  const issuer = `https://${projectRef}.supabase.co/auth/v1`;
  if (enableInvites) require(inviteProvider?.projectRef === projectRef &&
    typeof inviteProvider.invite === "function" && typeof inviteProvider.markInactive === "function","INVALID_CONFIGURATION");

  if (enableActivation) require(enableActivationReview===true&&inviteProvider?.projectRef===projectRef&&
    typeof inviteProvider.markActive==="function","INVALID_CONFIGURATION");

  if(enableRolePreparation)require(inviteProvider?.projectRef===projectRef&&typeof inviteProvider.markRolePending==="function","INVALID_CONFIGURATION");
  if(enableRoleActivation)require(inviteProvider?.projectRef===projectRef&&
    typeof inviteProvider.markActive==="function","INVALID_CONFIGURATION");

  async function verify(authorization, pending = false, allowActive = false) {
    require(typeof authorization === "string" && authorization.startsWith("Bearer "), "AUTH_REQUIRED");
    const token = authorization.slice(7);
    const claims = decodeClaims(token);
    const t = now();
    // Reading the JWT is NOT authentication. This first pass only rejects
    // malformed/foreign tokens before contacting the fixed Auth endpoint.
    require(claims.iss === issuer && (claims.aud === "authenticated" ||
        (Array.isArray(claims.aud) && claims.aud.length === 1 && claims.aud[0] === "authenticated")) &&
      claims.role === "authenticated" && claims.is_anonymous === false &&
      validUuid(claims.sub) && validUuid(claims.session_id) &&
      Number.isSafeInteger(claims.exp) && claims.exp > t + 10 &&
      Number.isSafeInteger(claims.iat) && claims.iat <= t &&
      (claims.nbf === undefined || (Number.isSafeInteger(claims.nbf) && claims.nbf <= t)), "AUTH_REQUIRED");
    // Supabase Auth validates the exact access token; do not rely on decoded
    // JWT alone, on user_metadata or on unverified session information.
    let response, user;
    try {
      response = await fetchImpl(issuer + "/user", {
        method: "GET", headers: { apikey: publicKey, Authorization: "Bearer " + token },
        redirect: "error", cache: "no-store", signal: AbortSignal.timeout(5000),
      });
      if (response.ok) user = await response.json();
    } catch { throw new PilotAdminError("AUTH_UNAVAILABLE"); }
    if (!response.ok) throw new PilotAdminError(response.status === 401 || response.status === 403 ? "AUTH_REQUIRED" : "AUTH_UNAVAILABLE");
    const extract = pending ? value=>pendingMetadata(value,allowActive) : currentMetadata;
    const trusted = extract(user?.app_metadata);
    require(user?.id === claims.sub && user.is_anonymous === false && user.email_confirmed_at &&
      sameMetadata(trusted,extract(claims.app_metadata)), "FORBIDDEN");
    const passwordAt = pending && Array.isArray(claims.amr) ? claims.amr.filter(entry => entry?.method === "password" &&
      Number.isSafeInteger(entry.timestamp) && entry.timestamp <= now() && entry.timestamp >= now()-FRESH_SECONDS) : null;
    if (pending) require(Array.isArray(claims.amr) && passwordAt?.length,"REAUTH_REQUIRED");
    require(recent(claims,now()),"REAUTH_REQUIRED");
    // Pass only the claims required by medicalcare_private.actor(), not the
    // JWT itself, email, password, user_metadata or arbitrary app metadata.
    return { claims: { sub: claims.sub, session_id: claims.session_id, app_metadata: trusted, ...(pending ? {password_verified_at:Math.max(...passwordAt.map(entry=>entry.timestamp))} : {}) },
      expires: claims.exp, amr: claims.amr };
  }

  async function authorize(origin, authorization, operation) {
    require(origin === allowedOrigin,"FORBIDDEN");
    const identity = await verify(authorization);
    const actorRole = identity.claims.app_metadata.medicalcare_role;
    // Defence in depth; the SQL also rechecks the live profile, Auth and session.
    if (actorRole === "system_admin") {
      require(operation.operation !== "stage_role_change" &&
        (operation.requestedRole === undefined || operation.requestedRole === "therapist") &&
        (operation.expectedRole === undefined || operation.expectedRole === "therapist"),"FORBIDDEN");
    }
    require(operation.targetId !== identity.claims.app_metadata.medicalcare_therapist_id,"FORBIDDEN");
    return identity;
  }

  const assertFresh = identity => require(identity.expires > now() + 5 && recent(identity,now()),"REAUTH_REQUIRED");
  async function transaction(identity, work) {
    let client, began = false, committing = false, destroy = false;
    try {
      // Pool must use a dedicated login with permission to SET ROLE only to
      // the reviewed no-login operator, not a service-role/superuser connection.
      client = await pool.connect();
      await client.query("BEGIN");
      began = true;
      await client.query("SET LOCAL ROLE medicalcare_account_operator");
      await client.query("SET LOCAL statement_timeout = '5000ms'");
      await client.query("SET LOCAL lock_timeout = '3000ms'");
      await client.query("select set_config('request.jwt.claims',$1,true)",[JSON.stringify(identity.claims)]);
      assertFresh(identity);
      const state = await work(client);
      committing = true;
      await client.query("COMMIT");
      began = false;
      return { state };
    } catch (error) {
      if (began) {
        try { await client.query("ROLLBACK"); }
        catch { destroy = true; }
      }
      // A lost COMMIT response is ambiguous. Never blindly retry or report a
      // success. Reconcile the same request ID through a reviewed operator.
      if (client && !began) destroy = true;
      if (committing) { destroy = true; throw new PilotAdminError("OUTCOME_UNKNOWN"); }
      if (error instanceof PilotAdminError) throw error;
      if (error?.code === "42501") throw new PilotAdminError("FORBIDDEN");
      if (error?.code === "22023") throw new PilotAdminError("INVALID_REQUEST");
      throw new PilotAdminError("DATABASE_UNAVAILABLE");
    } finally {
      if (client) client.release(destroy);
    }
  }
  async function execute({origin,authorization,body}={}) {
    const operation = validateBody(body);
    const identity = await authorize(origin,authorization,operation);
    return transaction(identity,async client => {
      assertFresh(identity);
      let result;
      if (operation.operation === "reserve_invitation") {
        result = await client.query("select medicalcare_private.reserve_account_invitation($1,$2,$3) as state",
          [operation.requestId,operation.targetId,operation.requestedRole]);
      } else {
        // Resolve the linked UID in the same transaction using the directory
        // identity + expected role. No auth UID is accepted from the browser.
        const resolved = await client.query("select medicalcare_private.resolve_account_admin_target($1,$2) as uid",
          [operation.targetId,operation.expectedRole]);
        const target = resolved.rows?.[0]?.uid;
        require(validUuid(target),"FORBIDDEN");
        assertFresh(identity);
        result = operation.operation === "deactivate"
          ? await client.query("select medicalcare_private.deactivate_account($1,$2,$3) as state",
              [operation.requestId,target,operation.expectedRole])
          : await client.query("select medicalcare_private.stage_account_role_change($1,$2,$3,$4) as state",
              [operation.requestId,target,operation.expectedRole,operation.requestedRole]);
      }
      const state = result.rows?.[0]?.state;
      const allowedStates = { deactivate: ["deactivated","already_applied"], reserve_invitation: ["reserved","linked_inactive"],
        stage_role_change: ["role_staged","role_prepared_inactive","role_activated"] };
      require(allowedStates[operation.operation].includes(state),"INVALID_DATABASE_RESPONSE");
      return state;
    });
  }
  // Not an HTTP route. A durable SQL claim is committed before any provider
  // side effect. Uncertain delivery/metadata/link outcomes are never retried.
  async function sendInvitation({origin,authorization,body}={}) {
    require(enableInvites === true,"DISABLED");
    const keys=["requestId","targetId","requestedRole","email","displayName"];
    require(body && typeof body==="object" && !Array.isArray(body) && Object.keys(body).length===keys.length &&
      keys.every(key=>Object.hasOwn(body,key)) && validUuid(body.requestId) && validId(body.targetId) &&
      validRole(body.requestedRole) && typeof body.email==="string" && body.email.length<=254 &&
      /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(body.email) && typeof body.displayName==="string" &&
      body.displayName.trim().length>=1 && body.displayName.trim().length<=120,"INVALID_REQUEST");
    const op={operation:"reserve_invitation",requestId:body.requestId,targetId:body.targetId,
      requestedRole:body.requestedRole,email:body.email.toLowerCase(),displayName:body.displayName.trim()};
    const identity=await authorize(origin,authorization,op);
    const result=await transaction(identity,async client=>{
      const reserved=await client.query("select medicalcare_private.reserve_account_invitation($1,$2,$3) as state",
        [op.requestId,op.targetId,op.requestedRole]);
      require(["reserved","linked_inactive"].includes(reserved.rows?.[0]?.state),"INVALID_DATABASE_RESPONSE");
      const claim=await client.query("select medicalcare_private.claim_invitation_dispatch($1,$2,$3) as state",
        [op.requestId,op.email,op.displayName]);
      const state=claim.rows?.[0]?.state;
      require(["dispatch_claimed","reconciliation_required","linked_inactive"].includes(state),"INVALID_DATABASE_RESPONSE");
      return state;
    });
    if (result.state!=="dispatch_claimed") return result;
    try {
      assertFresh(identity);
      const {uid}=await inviteProvider.invite(op.email);
      require(validUuid(uid),"INVALID_DATABASE_RESPONSE");
      await transaction(identity,async client=>{
        const record=await client.query("select medicalcare_private.record_invitation_provider($1,$2) as state",[op.requestId,uid]);
        require(record.rows?.[0]?.state==="provider_recorded","INVALID_DATABASE_RESPONSE");
        return "provider_recorded";
      });
      assertFresh(identity);
      const marked=await inviteProvider.markInactive({uid,email:op.email,requestId:op.requestId,
        targetId:op.targetId,requestedRole:op.requestedRole});
      require(marked?.state==="inactive_metadata_verified","INVALID_DATABASE_RESPONSE");
      return await transaction(identity,async client=>{
        const finished=await client.query("select medicalcare_private.finish_invitation_dispatch($1) as state",[op.requestId]);
        require(finished.rows?.[0]?.state==="linked_inactive","INVALID_DATABASE_RESPONSE");
        return "linked_inactive";
      });
    } catch { throw new PilotAdminError("INVITATION_RECONCILIATION_REQUIRED"); }
  }
  // The pending account authenticates itself with a fresh password login.
  // No password, raw JWT, caller-supplied ID or activation mutation is accepted.
  async function recordInvitationPasswordProof({origin,authorization}={}) {
    require(enableActivationReview === true,"DISABLED");
    require(origin === allowedOrigin,"FORBIDDEN");
    const identity=await verify(authorization,true);
    return transaction(identity,async client=>{
      const result=await client.query("select medicalcare_private.record_invitation_password_proof() as state");
      require(result.rows?.[0]?.state==="password_proof_recorded","INVALID_DATABASE_RESPONSE");
      return "password_proof_recorded";
    });
  }
  // Only the pending account's own freshly verified password session can
  // obtain this read-only authorization; no user or request ID is accepted.
  async function authorizeRoleChangeSignout({origin,authorization}={}){
    require(enableRoleSignout===true,"DISABLED");
    require(origin===allowedOrigin,"FORBIDDEN");
    const identity=await verify(authorization,true,enableRoleRecovery===true);
    return transaction(identity,async client=>{
      const result=await client.query("select medicalcare_private.authorize_role_change_signout() as state");
      require(result.rows?.[0]?.state==="role_signout_verified","INVALID_DATABASE_RESPONSE");
      return "role_signout_verified";
    });
  }
  async function inspectInvitationActivation({origin,authorization,body}={}) {
    require(enableActivationReview === true,"DISABLED");
    require(body && typeof body==="object" && !Array.isArray(body) && Object.keys(body).length===3 &&
      ["requestId","targetId","requestedRole"].every(key=>Object.hasOwn(body,key)) && validUuid(body.requestId) && validId(body.targetId) && validRole(body.requestedRole),"INVALID_REQUEST");
    const identity=await authorize(origin,authorization,{operation:"reserve_invitation",targetId:body.targetId,requestedRole:body.requestedRole});
    return transaction(identity,async client=>{
      const result=await client.query("select medicalcare_private.inspect_invitation_activation($1,$2,$3) as state",
        [body.requestId,body.targetId,body.requestedRole]);
      const state=result.rows?.[0]?.state;
      require(["awaiting_confirmation","awaiting_password_proof","awaiting_session_revocation","ready_for_review"].includes(state),"INVALID_DATABASE_RESPONSE");
      return state;
    });
  }
  // Resolve a reference after a directory reload, never by email or Auth UID.
  async function reviewDirectoryInvitation({origin,authorization,body}={}) {
    require(enableActivationReview===true,"DISABLED");
    require(body&&typeof body==="object"&&!Array.isArray(body)&&Object.keys(body).length===2&&
      ["targetId","requestedRole"].every(k=>Object.hasOwn(body,k))&&validId(body.targetId)&&validRole(body.requestedRole),"INVALID_REQUEST");
    const identity=await authorize(origin,authorization,{operation:"reserve_invitation",targetId:body.targetId,requestedRole:body.requestedRole});
    let reference;
    const result=await transaction(identity,async client=>{
      const response=await client.query("select medicalcare_private.review_directory_invitation($1,$2) as result",[body.targetId,body.requestedRole]);
      const value=response.rows?.[0]?.result;
      require(value&&["not_eligible","awaiting_confirmation","awaiting_password_proof","awaiting_session_revocation","ready_for_review","reconciliation_required"].includes(value.state),"INVALID_DATABASE_RESPONSE");
      if(value.state!=="not_eligible"){
        require(validUuid(value.requestId),"INVALID_DATABASE_RESPONSE");reference=value.requestId;
      }
      return value.state;
    });
    return reference?{state:result.state,requestId:reference}:result;
  }
  // The claim transaction commits before the Auth side effect. Only a
  // successful recheck can open the profile. Never blindly retry the provider.
  async function activateInvitation({origin,authorization,body}={}) {
    require(enableActivation===true,"DISABLED");
    require(body&&typeof body==="object"&&!Array.isArray(body)&&Object.keys(body).length===3&&
      ["requestId","targetId","requestedRole"].every(k=>Object.hasOwn(body,k))&&
      validUuid(body.requestId)&&validId(body.targetId)&&validRole(body.requestedRole),"INVALID_REQUEST");
    const {requestId,targetId,requestedRole}=body;
    const identity=await authorize(origin,authorization,{operation:"reserve_invitation",targetId,requestedRole});
    let claimed;
    const result=await transaction(identity,async client=>{
      const response=await client.query("select medicalcare_private.claim_invitation_activation($1,$2,$3) as result",[requestId,targetId,requestedRole]);
      const value=response.rows?.[0]?.result;
      require(value&&["activation_claimed","reconciliation_required","already_activated"].includes(value.state),"INVALID_DATABASE_RESPONSE");
      if(value.state==="activation_claimed"){
        require(validUuid(value.uid)&&typeof value.email==="string","INVALID_DATABASE_RESPONSE");
        claimed={uid:value.uid,email:value.email,requestId,targetId,requestedRole};
      }
      return value.state;
    });
    if(result.state!=="activation_claimed")return result;
    try {
      assertFresh(identity);
      const updated=await inviteProvider.markActive(claimed);
      require(updated?.state==="active_metadata_verified","INVALID_DATABASE_RESPONSE");
      return await transaction(identity,async client=>{
        const response=await client.query("select medicalcare_private.finish_invitation_activation($1,$2,$3) as state",[requestId,targetId,requestedRole]);
        require(response.rows?.[0]?.state==="activated","INVALID_DATABASE_RESPONSE");
        return "activated";
      });
    } catch { throw new PilotAdminError("ACTIVATION_RECONCILIATION_REQUIRED"); }
  }
  // Stage and claim in a single transaction; the Auth write follows the
  // committed freeze. Any ambiguous result is held, never blindly retried.
  async function stageRoleChange({origin,authorization,body}={}){
    require(enableRolePreparation===true,"DISABLED");
    require(body&&typeof body==="object"&&!Array.isArray(body)&&Object.keys(body).length===4&&
      ["requestId","targetId","expectedRole","requestedRole"].every(k=>Object.hasOwn(body,k)),"INVALID_REQUEST");
    const op=validateBody({operation:"stage_role_change",...body});
    const identity=await authorize(origin,authorization,op);
    let claimed;
    const result=await transaction(identity,async client=>{
      const resolved=await client.query("select medicalcare_private.resolve_account_admin_target($1,$2) as uid",[op.targetId,op.expectedRole]);
      const uid=resolved.rows?.[0]?.uid;
      require(validUuid(uid),"FORBIDDEN");
      const staged=await client.query("select medicalcare_private.stage_account_role_change($1,$2,$3,$4) as state",[op.requestId,uid,op.expectedRole,op.requestedRole]);
      require(["role_staged","role_prepared_inactive","role_activated"].includes(staged.rows?.[0]?.state),"INVALID_DATABASE_RESPONSE");
      const response=await client.query("select medicalcare_private.claim_role_change_preparation($1,$2,$3,$4) as result",[op.requestId,op.targetId,op.expectedRole,op.requestedRole]);
      const value=response.rows?.[0]?.result;
      require(value&&["role_preparation_claimed","reconciliation_required","already_role_changed"].includes(value.state),"INVALID_DATABASE_RESPONSE");
      if(value.state==="role_preparation_claimed"){
        require(validUuid(value.uid)&&value.uid===uid&&typeof value.email==="string","INVALID_DATABASE_RESPONSE");
        claimed={uid,email:value.email,requestId:op.requestId,targetId:op.targetId,expectedRole:op.expectedRole,requestedRole:op.requestedRole};
      }
      return value.state;
    });
    if(result.state!=="role_preparation_claimed")return result;
    try{
      assertFresh(identity);
      const updated=await inviteProvider.markRolePending(claimed);
      require(updated?.state==="role_pending_metadata_verified","INVALID_DATABASE_RESPONSE");
      return {state:"role_staged_pending_signout"};
    }catch{throw new PilotAdminError("ACTIVATION_RECONCILIATION_REQUIRED");}
  }

  async function reviewDirectoryRoleChange({origin,authorization,body}={}){
    require(enableRoleReview===true,"DISABLED");
    require(body&&typeof body==="object"&&!Array.isArray(body)&&Object.keys(body).length===2&&
      ["targetId","currentRole"].every(k=>Object.hasOwn(body,k))&&validId(body.targetId)&&validRole(body.currentRole),"INVALID_REQUEST");
    const identity=await authorize(origin,authorization,{operation:"stage_role_change",targetId:body.targetId,expectedRole:body.currentRole});
    let details;
    const result=await transaction(identity,async client=>{
      const response=await client.query("select medicalcare_private.review_directory_role_change($1,$2) as result",[body.targetId,body.currentRole]);
      const value=response.rows?.[0]?.result;
      require(value&&["not_eligible","awaiting_session_revocation","ready_for_review","reconciliation_required","ready_for_recovery","awaiting_recovery_signout"].includes(value.state),"INVALID_DATABASE_RESPONSE");
      if(value.state!=="not_eligible"){
        require(validUuid(value.requestId)&&validRole(value.previousRole)&&validRole(value.requestedRole)&&
          value.previousRole!==value.requestedRole&&[value.previousRole,value.requestedRole].includes(body.currentRole),"INVALID_DATABASE_RESPONSE");
        details={requestId:value.requestId,previousRole:value.previousRole,requestedRole:value.requestedRole};
      }
      return value.state;
    });
    return details?{state:result.state,...details}:result;
  }
  // Finalize only after the independently verified provider transition and
  // session revocation. A durable claim precedes the provider mutation.
  async function activateRoleChange({origin,authorization,body}={}){
    require(enableRoleActivation===true,"DISABLED");
    require(body&&typeof body==="object"&&!Array.isArray(body)&&Object.keys(body).length===3&&
      ["requestId","targetId","requestedRole"].every(k=>Object.hasOwn(body,k))&&
      validUuid(body.requestId)&&validId(body.targetId)&&validRole(body.requestedRole),"INVALID_REQUEST");
    const {requestId,targetId,requestedRole}=body;
    const identity=await authorize(origin,authorization,{operation:"stage_role_change",targetId,requestedRole});
    let claimed;
    const result=await transaction(identity,async client=>{
      const prepared=await client.query("select medicalcare_private.prepare_account_role_change($1) as state",[requestId]);
      require(["role_prepared_inactive","role_activated"].includes(prepared.rows?.[0]?.state),"INVALID_DATABASE_RESPONSE");
      const response=await client.query("select medicalcare_private.claim_role_change_activation($1,$2,$3) as result",[requestId,targetId,requestedRole]);
      const value=response.rows?.[0]?.result;
      require(value&&["role_activation_claimed","reconciliation_required","already_role_changed"].includes(value.state),"INVALID_DATABASE_RESPONSE");
      if(value.state==="role_activation_claimed"){
        require(validUuid(value.uid)&&typeof value.email==="string","INVALID_DATABASE_RESPONSE");
        claimed={uid:value.uid,email:value.email,requestId,targetId,requestedRole};
      }
      return value.state;
    });
    if(result.state!=="role_activation_claimed")return result;
    try{
      assertFresh(identity);
      const updated=await inviteProvider.markActive(claimed);
      require(updated?.state==="active_metadata_verified","INVALID_DATABASE_RESPONSE");
      return await transaction(identity,async client=>{
        const response=await client.query("select medicalcare_private.finish_role_change_activation($1,$2,$3) as state",[requestId,targetId,requestedRole]);
        require(response.rows?.[0]?.state==="role_activated","INVALID_DATABASE_RESPONSE");
        return "role_activated";
      });
    }catch{throw new PilotAdminError("ACTIVATION_RECONCILIATION_REQUIRED");}
  }
  async function recoverRoleChange({origin,authorization,body}={}){
    require(enableRoleRecovery===true,"DISABLED");
    require(body&&typeof body==="object"&&!Array.isArray(body)&&Object.keys(body).length===3&&
      ["requestId","targetId","requestedRole"].every(k=>Object.hasOwn(body,k))&&
      validUuid(body.requestId)&&validId(body.targetId)&&validRole(body.requestedRole),"INVALID_REQUEST");
    const {requestId,targetId,requestedRole}=body;
    const identity=await authorize(origin,authorization,{operation:"stage_role_change",targetId,requestedRole});
    return transaction(identity,async client=>{
      const result=await client.query("select medicalcare_private.recover_role_change_activation($1,$2,$3) as state",[requestId,targetId,requestedRole]);
      require(["role_activated","already_role_changed"].includes(result.rows?.[0]?.state),"INVALID_DATABASE_RESPONSE");
      return result.rows[0].state;
    });
  }
  return Object.freeze({execute,sendInvitation,recordInvitationPasswordProof,authorizeRoleChangeSignout,inspectInvitationActivation,reviewDirectoryInvitation,activateInvitation,stageRoleChange,reviewDirectoryRoleChange,activateRoleChange,recoverRoleChange});
}
