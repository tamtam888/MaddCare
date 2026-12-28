// Candidate HTTP boundary, intentionally not mounted in server.js.
// Same-origin pilot only; no public AI-proxy route or live configuration.
import { PilotAdminError } from "./pilotAccountAdmin.js";

export const DEACTIVATE_PATH="/api/pilot/accounts/deactivate";
const MAX_BYTES=2048;
const UUID=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const ROLES=new Set(["therapist","admin","system_admin"]);
const STATUS={INVALID_REQUEST:400,AUTH_REQUIRED:401,FORBIDDEN:403,REAUTH_REQUIRED:403,
  OUTCOME_UNKNOWN:409,AUTH_UNAVAILABLE:503,DATABASE_UNAVAILABLE:503,DISABLED:503};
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

export function createPilotAccountHttp({enabled=false,allowedOrigin,service}={}){
  if(enabled!==true)return async()=>reply(503,{error:"DISABLED"});
  if(typeof allowedOrigin!=="string"||!/^https:\/\/[a-z0-9.-]+(?::[0-9]+)?$/i.test(allowedOrigin)||
    typeof service?.execute!=="function")throw new PilotAdminError("INVALID_CONFIGURATION");
  return async request=>{
    try{
      const url=new URL(request.url);
      if(url.origin!==allowedOrigin||url.pathname!==DEACTIVATE_PATH||url.search||url.hash)return reply(404,{error:"NOT_FOUND"});
      if(request.method!=="POST")return reply(405,{error:"METHOD_NOT_ALLOWED"});
      if(request.headers.get("origin")!==allowedOrigin)return reply(403,{error:"FORBIDDEN"});
      if(!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers.get("content-type")||""))return reply(415,{error:"INVALID_REQUEST"});
      const authorization=request.headers.get("authorization");
      if(typeof authorization!=="string"||!/^Bearer [A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(authorization)||authorization.length>16400)return reply(401,{error:"AUTH_REQUIRED"});
      const input=await readLimited(request);
      if(!input||typeof input!=="object"||Array.isArray(input)||Object.keys(input).length!==3||
        !["requestId","targetId","expectedRole"].every(k=>Object.hasOwn(input,k))||
        typeof input.requestId!=="string"||!UUID.test(input.requestId)||typeof input.targetId!=="string"||
        !/^\d{9}$/.test(input.targetId)||!ROLES.has(input.expectedRole))return reply(400,{error:"INVALID_REQUEST"});
      const result=await service.execute({origin:allowedOrigin,authorization,body:{operation:"deactivate",...input}});
      if(!["deactivated","already_applied"].includes(result?.state))return reply(503,{error:"OUTCOME_UNKNOWN"});
      return reply(200,{state:result.state});
    }catch(error){
      // Only reviewed codes; never forward upstream responses, stack traces or IDs.
      const code=error instanceof PilotAdminError&&Object.hasOwn(STATUS,error.code)?error.code:"OUTCOME_UNKNOWN";
      return reply(STATUS[code],{error:code});
    }
  };
}
