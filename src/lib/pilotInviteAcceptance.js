import { createClient } from "@supabase/supabase-js";

const PATH = "/auth/accept-invite";
export const INVITE_PROOF_PATH = "/auth/verify-invite-password";
export const ROLE_SIGNOUT_PATH = "/auth/verify-role-change";
const ROLE_SIGNOUT_API = "/api/pilot/accounts/role-change-signout";
const PROOF_API = "/api/pilot/accounts/invitation-password-proof";
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const ROLES = ["therapist","admin","system_admin"];
export const isInvitePath = pathname => pathname === PATH || pathname === PATH + "/";
export const isInviteProofPath = pathname => pathname === INVITE_PROOF_PATH || pathname === INVITE_PROOF_PATH + "/";
export const isRoleSignoutPath = pathname => pathname === ROLE_SIGNOUT_PATH || pathname === ROLE_SIGNOUT_PATH + "/";
export const roleSignoutEnabled = synthetic => !synthetic && import.meta.env.VITE_PILOT_ROLE_SIGNOUT_ENABLED === "true";
export const inviteAcceptanceEnabled = synthetic => !synthetic && import.meta.env.VITE_PILOT_INVITE_ACCEPT_ENABLED === "true";
export const inviteProofEnabled = synthetic => inviteAcceptanceEnabled(synthetic) && import.meta.env.VITE_PILOT_INVITE_PROOF_ENABLED === "true";

// The explicitly configured invite email uses a fragment, not a query or a
// bearer/refresh token. Nothing is exchanged until the user presses Verify.
export function readInviteHash({ pathname, search, hash }) {
  if (!isInvitePath(pathname) || search || typeof hash !== "string" || !hash.startsWith("#")) return null;
  const params = new URLSearchParams(hash.slice(1));
  if ([...params.keys()].length !== 2 || params.getAll("type").length !== 1 ||
      params.getAll("token_hash").length !== 1 || params.get("type") !== "invite") return null;
  const token = params.get("token_hash");
  return typeof token === "string" && /^[A-Za-z0-9_-]{20,512}$/.test(token) ? token : null;
}

export function passwordIsValid(password, confirmation) {
  return typeof password === "string" && password === confirmation &&
    Array.from(password).length >= 12 && new TextEncoder().encode(password).length <= 72;
}

export function createInviteClient({ url = import.meta.env.VITE_SUPABASE_URL,
  key = import.meta.env.VITE_SUPABASE_ANON_KEY, factory = createClient } = {}) {
  // This isolated client never reads or writes the normal clinical session.
  if (typeof url !== "string" || !/^https:\/\/[a-z0-9]{20}\.supabase\.co\/?$/.test(url) ||
      typeof key !== "string" || !key || key.startsWith("sb_secret_")) throw Error("INVITE_UNAVAILABLE");
  if (!key.startsWith("sb_publishable_")) {
    try {
      const encoded = key.split(".")[1].replace(/-/g,"+").replace(/_/g,"/");
      const claims = JSON.parse(atob(encoded));
      if (claims.role !== "anon" || claims.ref !== new URL(url).hostname.split(".")[0]) throw Error();
    } catch { throw Error("INVITE_UNAVAILABLE"); }
  }
  return factory(url,key,{auth:{
    persistSession:false, autoRefreshToken:false, detectSessionInUrl:false,
    storageKey:"mc-isolated-invitation-v1",
  }});
}

function verifiedIdentity(user, session, now, allowActive=false) {
  const m = user?.app_metadata;
  if (!user || !session || user.id !== session.user?.id || !UUID.test(user.id??"") ||
      user.is_anonymous !== false || !user.email_confirmed_at || (m?.medicalcare_active !== false && !(allowActive&&m?.medicalcare_active===true)) ||
      !UUID.test(m?.medicalcare_request_id??"") || typeof m.medicalcare_therapist_id !== "string" ||
      !/^\d{9}$/.test(m.medicalcare_therapist_id) || !ROLES.includes(m.medicalcare_role) ||
      typeof session.access_token !== "string" || !session.access_token ||
      !Number.isFinite(session.expires_at) || session.expires_at*1000 <= now()) return null;
  return {uid:user.id,requestId:m.medicalcare_request_id,role:m.medicalcare_role,therapistId:m.medicalcare_therapist_id,active:m.medicalcare_active};
}
const same = (a,b) => a && b && a.uid===b.uid && a.requestId===b.requestId &&
  a.role===b.role && a.therapistId===b.therapistId && a.active===b.active;

// Per-page, nonpersistent, single-use controller. The only mutation is
// setting the invited Auth user's own password. Never writes profiles,
// app_metadata, clinical state or the main client's session/latches.
export function createInviteAcceptance({ factory = createInviteClient, now = Date.now } = {}) {
  let client=null, identity=null, started=false, busy=false, closed=false;
  async function release() {
    const captured=client; client=null; identity=null;
    if (captured) {
      try { await captured.auth.signOut({scope:"local"}); }
      catch { /* Nonpersistent isolated session is discarded; never retry automatically. */ }
    }
  }
  async function close() {
    closed=true;
    // Pending Auth operations clean up in their own finally after settling.
    if (!busy) await release();
  }
  async function begin(tokenHash) {
    if (closed || busy || started || typeof tokenHash!=="string" || !/^[A-Za-z0-9_-]{20,512}$/.test(tokenHash)) return "invalid";
    started=true; busy=true;
    try {
      client=factory();
      const {data,error}=await client.auth.verifyOtp({token_hash:tokenHash,type:"invite"});
      if (error || closed || !data?.session) throw Error();
      const verified=await client.auth.getUser(data.session.access_token);
      if (verified.error || closed) throw Error();
      identity=verifiedIdentity(verified.data?.user,data.session,now);
      if (!identity) throw Error();
      return "verified";
    } catch { closed=true; return "invalid"; }
    finally { busy=false; if (closed) await release(); }
  }
  async function setPassword(password,confirmation) {
    if (closed || busy || !identity || !client) return "invalid";
    if (!passwordIsValid(password,confirmation)) return "password_invalid";
    busy=true;
    try {
      const current=await client.auth.getSession();
      const session=current.data?.session;
      if (current.error || !session || closed) throw Error();
      const verified=await client.auth.getUser(session.access_token);
      if (verified.error || closed || !same(identity,verifiedIdentity(verified.data?.user,session,now))) throw Error();
      const latest=await client.auth.getSession();
      if (latest.error || closed || latest.data?.session?.access_token!==session.access_token ||
          latest.data?.session?.user?.id!==identity.uid) throw Error();
      const result=await client.auth.updateUser({password});
      if (result.error || closed || !same(identity,verifiedIdentity(result.data?.user,session,now))) throw Error();
      return "password_saved_pending_activation";
    } catch { return "reconciliation_required"; }
    finally { closed=true; busy=false; await release(); }
  }
  return Object.freeze({begin,setPassword,close});
}

// Fresh isolated password login, followed by a server-verified pending-account
// proof. No clinical session or browser identity latch is touched.
export function pendingPasswordIsValid(password,roleChange=false){
  return roleChange?typeof password==="string"&&password.length>0&&new TextEncoder().encode(password).length<=1024:passwordIsValid(password,password);
}

export function createInvitePasswordProof({factory=createInviteClient,fetcher=globalThis.fetch,now=Date.now,roleChange=false,allowRoleRecovery=import.meta.env.VITE_PILOT_ROLE_RECOVERY_ENABLED==="true"}={}){
  let closed=false,started=false;
  function close(){closed=true;}
  async function submit(email,password){
    if(closed||started||typeof email!=="string"||email.length>254||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)||!pendingPasswordIsValid(password,roleChange))return "invalid";
    started=true;
    let client,globalDone=false,submitted=false;
    try{
      client=factory();
      const login=await client.auth.signInWithPassword({email,password});
      const session=login.data?.session;
      if(login.error||!session||closed)return "invalid";
      const verified=await client.auth.getUser(session.access_token);
      const identity=verifiedIdentity(verified.data?.user,session,now,roleChange&&allowRoleRecovery);
      if(verified.error||!identity||closed||
        verified.data.user.email?.toLowerCase()!==email.toLowerCase())return "invalid";
      const sameSession=async()=>{
        const latest=await client.auth.getSession();
        return !closed&&!latest.error&&latest.data?.session?.access_token===session.access_token&&
          latest.data?.session?.user?.id===identity.uid;
      };
      if(!await sameSession())return "invalid";
      submitted=true;
      const response=await fetcher(roleChange?ROLE_SIGNOUT_API:PROOF_API,{method:"POST",headers:{"Content-Type":"application/json",Authorization:"Bearer "+session.access_token},
        body:"{}",credentials:"omit",redirect:"error",cache:"no-store",signal:AbortSignal.timeout(15000)});
      if(!response.ok||!response.headers.get("content-type")?.startsWith("application/json"))return "reconciliation_required";
      const body=await response.json();
      if(body?.state!==(roleChange?"role_signout_verified":"password_proof_recorded")||Object.keys(body).length!==1||closed)return "reconciliation_required";
      // A successful proof is not activation. Recheck verified pending identity
      // again before requesting revocation of all of THIS account's sessions.
      const check=await client.auth.getUser(session.access_token);
      if(check.error||!same(identity,verifiedIdentity(check.data?.user,session,now,roleChange&&allowRoleRecovery))||!await sameSession())return "reconciliation_required";
      const logout=await client.auth.signOut({scope:"global"});
      if(!logout||logout.error||closed)return "reconciliation_required";
      globalDone=true;
      return "proof_recorded_pending_review";
    }catch{return submitted?"reconciliation_required":"invalid";}
    finally{
      closed=true;
      if(client&&!globalDone){
        try{await client.auth.signOut({scope:"local"});}catch{/* discard isolated session */}
      }
    }
  }
  return Object.freeze({submit,close});
}
