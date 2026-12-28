import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { createPilotAccountAdmin } from '../../server/pilotAccountAdmin.js';
import {createPilotAccountHttp,DEACTIVATE_PATH} from '../../server/pilotAccountHttp.js';

const db = new PGlite();
const file = name => readFile(new URL(name, import.meta.url),'utf8');
const A='100000001', B='100000002', M='100000003', S='100000004', N='100000005';
const roles = {[A]:'therapist',[B]:'therapist',[M]:'admin',[S]:'system_admin',[N]:'admin'};
const uid=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const sid=n=>`00000000-0000-4000-9000-${String(n).padStart(12,'0')}`;
const request=n=>`00000000-0000-4000-a000-${String(n).padStart(12,'0')}`;
const ids=new Map(Object.keys(roles).map((id,i)=>[id,{uid:uid(i+1),sid:sid(i+1)}]));
const meta=id=>({medicalcare_therapist_id:id,medicalcare_role:roles[id],medicalcare_active:true});
const q=(sql,args=[])=>db.query(sql,args);
const rows=async(sql,args=[]) => (await q(sql,args)).rows;
const projectRef='syntheticproject0001', issuer=`https://${projectRef}.supabase.co/auth/v1`, origin='https://pilot.example.invalid';
const t=Math.floor(Date.now()/1000);
function payload(id,extra={}) {
  return {iss:issuer,aud:'authenticated',role:'authenticated',is_anonymous:false,sub:ids.get(id).uid,
    session_id:ids.get(id).sid,exp:t+900,iat:t,amr:[{method:'password',timestamp:t-20}],
    app_metadata:meta(id),...extra};
}
const encode=object=>Buffer.from(JSON.stringify(object)).toString('base64url');
const token=claims=>`${encode({alg:'HS256',typ:'JWT'})}.${encode(claims)}.syntheticSignature`;
const user=id=>({id:ids.get(id).uid,is_anonymous:false,email_confirmed_at:'2026-01-01',app_metadata:meta(id),user_metadata:{medicalcare_role:'admin'}});
let allowedTokens=new Map(), requests=[], released=[], connections=0, failCommit=false;
const fetchImpl=async(url,options)=>{
  requests.push({url,options});
  assert.equal(url,issuer+'/user');assert.equal(options.redirect,'error');
  assert.equal(options.headers.apikey,'sb_publishable_synthetic');
  const response=allowedTokens.get(options.headers.Authorization);
  if (!response) return {ok:false,status:401};
  if (response instanceof Error) throw response;
  return response;
};
const register=(id,extra={},data=user(id))=>{
  const authorization='Bearer '+token(payload(id,extra));
  allowedTokens.set(authorization,{ok:true,status:200,json:async()=>data});
  return authorization;
};
// PGlite connection fixture models the transaction contract. Its root
// connection is deliberately synthetic; live dedicated-login grants untested.
const pool={connect:async()=>{
  connections++;
  return {query:async(sql,args)=>{
    const result=await q(sql,args);
    if(sql==='COMMIT'&&failCommit){failCommit=false;throw Error('Synthetic lost commit reply');}
    return result;
  },release:destroy=>released.push(destroy)};
}};
const config={enabled:true,projectRef,publicKey:'sb_publishable_synthetic',allowedOrigin:origin,pool,fetchImpl,now:()=>t};
let count=0;
const test=async(name,fn)=>{await fn();count++;console.log('PASS '+name);};
const code=(fn,value)=>assert.rejects(fn,e=>e.code===value&&e.message===value);
const op=(operation,n,targetId,roles={})=>({operation,requestId:request(n),targetId,...roles});
const active=async id=>(await rows('select active from public.profiles where national_id=$1',[id]))[0].active;
try {
  await db.exec(await file('fixture.sql'));
  await db.exec("set medicalcare.review_synthetic='1'");
  await db.exec(await file('proposed-policy.sql'));
  await db.exec(await file('proposed-account-deactivation.sql'));
  await db.exec(await file('proposed-account-changes.sql'));
  await db.exec(await file('proposed-account-transport.sql'));
  for(const [id,x] of ids){
    await q('insert into auth.users(id,raw_app_meta_data,email_confirmed_at,is_anonymous) values($1,$2,now(),false)',[x.uid,meta(id)]);
    await q('insert into auth.sessions(id,user_id) values($1,$2)',[x.sid,x.uid]);
    await q('insert into public.profiles(national_id,role,active,full_name,auth_user_id) values($1,$2,true,$3,$4)',[id,roles[id],'Synthetic',x.uid]);
  }
  await q('insert into public.mc_patients(id_number,data,therapist_id) values($1,$2,$3)',['synthetic-patient',{idNumber:'synthetic-patient',therapistId:B,allowedTherapists:[]},B]);
  await test('transport disabled by default',()=>assert.throws(()=>createPilotAccountAdmin(),/DISABLED/));
  await test('rejects secret and service-role keys or wildcard origin',()=>{
    assert.throws(()=>createPilotAccountAdmin({...config,publicKey:'sb_secret_synthetic'}),/INVALID_CONFIGURATION/);
    assert.throws(()=>createPilotAccountAdmin({...config,publicKey:token({role:'service_role'})}),/INVALID_CONFIGURATION/);
    assert.throws(()=>createPilotAccountAdmin({...config,allowedOrigin:'*'}),/INVALID_CONFIGURATION/);
  });
  const service=createPilotAccountAdmin(config);
  const admin=register(M), system=register(S), therapist=register(A);
  const execute=(authorization,body,source=origin)=>service.execute({origin:source,authorization,body});
  const deactivate=op('deactivate',1,B,{expectedRole:'therapist'});
  await test('origin mismatch denied before auth',()=>code(()=>execute(admin,deactivate,'https://other.example.invalid'),'FORBIDDEN'));
  await test('invalid operation or extra target UID/identity rejected',async()=>{
    await code(()=>execute(admin,{...deactivate,actor_uid:ids.get(M).uid}),'INVALID_REQUEST');
    await code(()=>execute(admin,{...deactivate,targetUid:ids.get(B).uid}),'INVALID_REQUEST');
    await code(()=>execute(admin,{...deactivate,operation:'link_invited_account'}),'INVALID_REQUEST');
  });
  await test('malformed and cross-project tokens rejected',async()=>{
    await code(()=>execute('Bearer invalid',deactivate),'AUTH_REQUIRED');
    await code(()=>execute(register(M,{iss:'https://other.supabase.co/auth/v1'}),deactivate),'AUTH_REQUIRED');
    await code(()=>execute(register(M,{exp:t-1}),deactivate),'AUTH_REQUIRED');
  });
  await test('early rejections never contacted Auth or database',()=>{assert.equal(requests.length,0);assert.equal(connections,0);});
  await test('forged but well-formed token cannot pass Auth',()=>code(()=>execute('Bearer '+token(payload(M,{amr:[{method:'password',timestamp:t-10}]})),deactivate),'AUTH_REQUIRED'));
  await test('provider unavailable fails closed without connecting to database',async()=>{
    const bad='Bearer '+token(payload(M,{iat:t-1}));
    allowedTokens.set(bad,Error('Synthetic private upstream error'));
    await code(()=>execute(bad,deactivate),'AUTH_UNAVAILABLE');
  });
  await test('verified provider user must match subject and trusted claims',async()=>{
    await code(()=>execute(register(M,{iat:t-2},user(S)),deactivate),'FORBIDDEN');
    await code(()=>execute(register(M,{iat:t-3},{...user(M),app_metadata:meta(S)}),deactivate),'FORBIDDEN');
    await code(()=>execute(register(M,{iat:t-4},{...user(M),email_confirmed_at:null}),deactivate),'FORBIDDEN');
  });
  await test('token refresh does not count as recent login',()=>code(()=>execute(register(M,{amr:[{method:'password',timestamp:t-700},{method:'token_refresh',timestamp:t}]}),deactivate),'REAUTH_REQUIRED'));
  await test('therapists and operational administrator privilege escalation denied',async()=>{
    await code(()=>execute(therapist,deactivate),'FORBIDDEN');
    await code(()=>execute(system,op('reserve_invitation',2,'100000009',{requestedRole:'admin'})),'FORBIDDEN');
    await code(()=>execute(system,op('stage_role_change',3,A,{expectedRole:'therapist',requestedRole:'admin'})),'FORBIDDEN');
  });
  await test('self modification denied before DB connect',()=>code(()=>execute(admin,op('deactivate',4,M,{expectedRole:'admin'})),'FORBIDDEN'));
  await test('all these denials made zero database connections',()=>assert.equal(connections,0));
  await test('stale expected role rejected by SQL resolver',()=>code(()=>execute(admin,op('deactivate',5,B,{expectedRole:'admin'})),'FORBIDDEN'));
  await test('rollback restores role and leaves account active',async()=>{
    assert.equal((await rows('select current_user as u'))[0].u,'postgres');
    assert.equal(await active(B),true);
  });
  await test('valid operational administrator deactivates therapist using directory ID',async()=>assert.deepEqual(await execute(system,deactivate),{state:'deactivated'}));
  await test('exact retry returns prior outcome',async()=>assert.deepEqual(await execute(system,deactivate),{state:'already_applied'}));
  await test('old authenticated therapist token denied after commit',async()=>{
    await q("select set_config('request.jwt.claims',$1,false)",[JSON.stringify(payload(B))]);
    await db.exec('set role authenticated');
    assert.deepEqual(await rows('select id_number from public.mc_patients'),[]);
    await assert.rejects(q('select medicalcare_private.resolve_account_admin_target($1,$2)',[A,'therapist']),e=>e.code==='42501');
    await db.exec('reset role');
    await q("select set_config('request.jwt.claims','',false)");
  });
  await test('reservation creates no Auth account or active profile',async()=>{
    assert.deepEqual(await execute(system,op('reserve_invitation',6,'100000007',{requestedRole:'therapist'})),{state:'reserved'});
    assert.equal((await rows('select count(*)::int n from auth.users'))[0].n,5);
    assert.deepEqual(await rows("select national_id from public.profiles where national_id='100000007'"),[]);
  });
  await test('clinical administrator stages role change without granting role',async()=>{
    assert.deepEqual(await execute(admin,op('stage_role_change',7,N,{expectedRole:'admin',requestedRole:'therapist'})),{state:'role_staged'});
    assert.deepEqual(await rows('select role,active from public.profiles where national_id=$1',[N]),[{role:'admin',active:false}]);
  });
  await test('transaction does not leak verified claims or operator role',async()=>{
    assert.equal((await rows('select current_user as u'))[0].u,'postgres');
    assert.equal((await rows("select current_setting('request.jwt.claims',true) as c"))[0].c,'');
  });
  await test('provider verified user with revoked database membership is denied',async()=>{
    await q('update public.profiles set active=false where national_id=$1',[S]);
    await code(()=>execute(system,op('reserve_invitation',8,'100000008',{requestedRole:'therapist'})),'FORBIDDEN');
  });
  await test('lost commit reply is ambiguous, not an automatic retry',async()=>{
    failCommit=true;
    await code(()=>execute(admin,op('reserve_invitation',9,'100000009',{requestedRole:'therapist'})),'OUTCOME_UNKNOWN');
    assert.equal(released.at(-1),true);
    assert.equal((await rows("select count(*)::int n from medicalcare_private.account_change_requests where request_id=$1",[request(9)]))[0].n,1);
  });
  const http=createPilotAccountHttp({enabled:true,allowedOrigin:origin,service:createPilotAccountAdmin(config)});
  const httpBody={requestId:request(12),targetId:A,expectedRole:'therapist'};
  const httpCall=(authorization=admin,body=httpBody,headers={},method='POST',url=origin+DEACTIVATE_PATH,handler=http)=>handler(new Request(url,{
    method,headers:{origin,authorization,'content-type':'application/json',...headers},...(method==='POST'?{body:typeof body==='string'?body:JSON.stringify(body)}:{})
  }));
  await test('HTTP disabled, wrong origin/method/path/type and extra operation rejected before Auth',async()=>{
    const before=requests.length;
    for(const [args,status] of [
      [[admin,httpBody,{},'POST',origin+DEACTIVATE_PATH,createPilotAccountHttp()],503],
      [[admin,httpBody,{origin:'https://other.example.invalid'}],403],
      [[admin,httpBody,{},'GET'],405],
      [[admin,httpBody,{},'POST',origin+DEACTIVATE_PATH+'?retry=1'],404],
      [[admin,httpBody,{'content-type':'text/plain'}],415],
      [[admin,{...httpBody,operation:'reserve_invitation'}],400],
      [[admin,'x'.repeat(2050)],400],
      [['Bearer invalid'],401],
    ])assert.equal((await httpCall(...args)).status,status);
    assert.equal(requests.length,before);
  });
  await test('HTTP uses actual private transport and cannot bypass therapist or stale role restrictions',async()=>{
    assert.equal((await httpCall(therapist)).status,403);
    assert.equal((await httpCall(admin,{...httpBody,expectedRole:'admin'})).status,403);
    assert.equal(await active(A),true);
  });
  await test('HTTP deactivation returns only committed state; exact retry does not delete patient records',async()=>{
    const r=await httpCall();
    assert.equal(r.status,200);
    assert.equal(r.headers.get('cache-control'),'no-store');
    assert.deepEqual(await r.json(),{state:'deactivated'});
    assert.equal(await active(A),false);
    assert.deepEqual(await (await httpCall()).json(),{state:'already_applied'});
    assert.equal((await rows('select count(*)::int n from public.mc_patients'))[0].n,1);
  });
  await test('HTTP suppresses raw error details and reports uncertain commit without automatic retry',async()=>{
    const fake=createPilotAccountHttp({enabled:true,allowedOrigin:origin,service:{execute:async()=>{throw Error('synthetic sensitive detail');}}});
    const r=await httpCall(admin,httpBody,{},'POST',origin+DEACTIVATE_PATH,fake);
    assert.equal(r.status,409);
    assert.deepEqual(await r.json(),{error:'OUTCOME_UNKNOWN'});
  });
  await test('all database connections were released',()=>assert.equal(released.length,connections));
  console.log(`${count} synthetic account-transport assertions passed.`);
} finally {await db.close();}
