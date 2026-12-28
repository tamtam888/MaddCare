// Review transport for the existing private pilot SQL operations.
// Not mounted in server.js. No credentials, mail delivery or activation here.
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
function sameMetadata(a,b) {
  return a && b && a.medicalcare_role === b.medicalcare_role &&
    a.medicalcare_therapist_id === b.medicalcare_therapist_id;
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
  pool, fetchImpl = globalThis.fetch, now = () => Math.floor(Date.now()/1000) } = {}) {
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

  async function verify(authorization) {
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
    const trusted = currentMetadata(user?.app_metadata);
    require(user?.id === claims.sub && user.is_anonymous === false && user.email_confirmed_at &&
      sameMetadata(trusted,currentMetadata(claims.app_metadata)), "FORBIDDEN");
    require(recent(claims,now()),"REAUTH_REQUIRED");
    // Pass only the claims required by medicalcare_private.actor(), not the
    // JWT itself, email, password, user_metadata or arbitrary app metadata.
    return { claims: { sub: claims.sub, session_id: claims.session_id, app_metadata: trusted },
      expires: claims.exp, amr: claims.amr };
  }

  async function execute({ origin, authorization, body } = {}) {
    require(origin === allowedOrigin,"FORBIDDEN");
    const operation = validateBody(body);
    const identity = await verify(authorization);
    const actorRole = identity.claims.app_metadata.medicalcare_role;
    // Defence in depth; the SQL also rechecks the live profile, Auth and session.
    if (actorRole === "system_admin") {
      require(operation.operation !== "stage_role_change" &&
        (operation.requestedRole === undefined || operation.requestedRole === "therapist") &&
        (operation.expectedRole === undefined || operation.expectedRole === "therapist"),"FORBIDDEN");
    }
    require(operation.targetId !== identity.claims.app_metadata.medicalcare_therapist_id,"FORBIDDEN");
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
      require(identity.expires > now() + 5 && recent(identity,now()),"REAUTH_REQUIRED");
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
        require(identity.expires > now() + 5 && recent(identity,now()),"REAUTH_REQUIRED");
        result = operation.operation === "deactivate"
          ? await client.query("select medicalcare_private.deactivate_account($1,$2,$3) as state",
              [operation.requestId,target,operation.expectedRole])
          : await client.query("select medicalcare_private.stage_account_role_change($1,$2,$3,$4) as state",
              [operation.requestId,target,operation.expectedRole,operation.requestedRole]);
      }
      const state = result.rows?.[0]?.state;
      const allowedStates = { deactivate: ["deactivated","already_applied"], reserve_invitation: ["reserved","linked_inactive"],
        stage_role_change: ["role_staged","role_prepared_inactive"] };
      require(allowedStates[operation.operation].includes(state),"INVALID_DATABASE_RESPONSE");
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
      if (committing) { destroy = true; throw new PilotAdminError("OUTCOME_UNKNOWN"); }
      if (error instanceof PilotAdminError) throw error;
      if (error?.code === "42501") throw new PilotAdminError("FORBIDDEN");
      if (error?.code === "22023") throw new PilotAdminError("INVALID_REQUEST");
      throw new PilotAdminError("DATABASE_UNAVAILABLE");
    } finally {
      if (client) client.release(destroy);
    }
  }
  return Object.freeze({ execute });
}
