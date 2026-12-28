import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {createPilotAccountAdmin} from '../../server/pilotAccountAdmin.js';
import {createPilotInviteProvider} from '../../server/pilotInviteProvider.js';

const db=new PGlite();
const file=name=>readFile(new URL(name,import.meta.url),'utf8');
const q=(sql,args=[])=>db.query(sql,args);
const rows=async(sql,args=[])=>(await q(sql,args)).rows;
const ref='syntheticproject0001',origin='https://pilot.example.invalid',issuer=`https://${ref}.supabase.co/auth/v1`;
const uid=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const sid=n=>`00000000-0000-4000-9000-${String(n).padStart(12,'0')}`;
const request=n=>`00000000-0000-4000-a000-${String(n).padStart(12,'0')}`;
const id=n=>String(100000000+n);
const roles={1:'admin',2:'system_admin',3:'therapist'};
const meta=n=>({medicalcare_therapist_id:id(n),medicalcare_role:roles[n],medicalcare_active:true});
const t=Math.floor(Date.now()/1000);
const enc=x=>Buffer.from(JSON.stringify(x)).toString('base64url');
const allowed=new Map();
const auth=n=>{
  const claims={iss:issuer,aud:'authenticated',role:'authenticated',is_anonymous:false,sub:uid(n),session_id:sid(n),exp:t+900,iat:t,amr:[{method:'password',timestamp:t-10}],app_metadata:meta(n)};
  const token='Bearer '+enc({alg:'HS256'})+'.'+enc(claims)+'.synthetic';
  allowed.set(token,{id:uid(n),is_anonymous:false,email_confirmed_at:'2026-01-01',app_metadata:meta(n)});
  return token;
};
const fetchImpl=async(url,opts)=>{
  assert.equal(url,issuer+'/user');
  const user=allowed.get(opts.headers.Authorization);
  return user?{ok:true,json:async()=>user}:{ok:false,status:401};
};
let failCommit=false;
const pool={connect:async()=>({query:async(sql,args)=>{
  const result=await q(sql,args);
  if(sql==="COMMIT"&&failCommit){failCommit=false;throw Error("Synthetic lost claim acknowledgement");}
  return result;
},release(){}})};
let next=20, invites=0, updates=0, behavior='normal', getCalls=0, configSeen;
const user=async n=>(await rows("select id::text,email,is_anonymous,email_confirmed_at,raw_app_meta_data as app_metadata from auth.users where id=$1",[n]))[0];
const admin={
  async inviteUserByEmail(email,options){
    invites++;
    assert.deepEqual(options,{redirectTo:origin+'/auth/accept-invite'});
    const n=uid(next++);
    await q("insert into auth.users(id,email,is_anonymous,raw_app_meta_data,created_at,invited_at) values($1,$2,false,'{}',clock_timestamp(),clock_timestamp())",[n,email]);
    if(behavior==='lost')throw Error('Synthetic provider response lost');
    if(behavior==='wrong_uid')return {data:{user:{...await user(n),id:uid(99)}}};
    if(behavior==='revoke_actor')await q('update public.profiles set active=false where national_id=$1',[id(2)]);
    return {data:{user:await user(n)}};
  },
  async getUserById(n){getCalls++;return {data:{user:await user(n)}};},
  async updateUserById(n,attributes){
    updates++;
    assert.equal(Object.keys(attributes).join(','),'app_metadata');
    assert.equal(attributes.app_metadata.medicalcare_active,false);
    if(behavior==='metadata_error')return {error:{message:'Synthetic sensitive error'}};
    await q('update auth.users set raw_app_meta_data=$1 where id=$2',[attributes.app_metadata,n]);
    return {data:{user:await user(n)}};
  },
};
const createClient=(url,key,opts)=>{
  configSeen={url,key,opts};
  return {auth:{admin}};
};
const providerConfig={enabled:true,projectRef:ref,secretKey:'sb_secret_synthetic',pilotOrigin:origin,redirectTo:origin+'/auth/accept-invite',createClient};
const serviceConfig={enabled:true,projectRef:ref,publicKey:'sb_publishable_synthetic',allowedOrigin:origin,pool,fetchImpl,now:()=>t};
let count=0;
const test=async(name,fn)=>{await fn();count++;console.log('PASS '+name);};
const code=(fn,value)=>assert.rejects(fn,e=>e.code===value&&e.message===value);
const body=(n,target,role='therapist',email=`invite-${n}@example.invalid`)=>({requestId:request(n),targetId:id(target),requestedRole:role,email,displayName:'Synthetic Invite'});
try {
  await db.exec(await file('fixture.sql'));
  await db.exec("alter table auth.users add column email text, add column created_at timestamptz, add column invited_at timestamptz");
  await db.exec("set medicalcare.review_synthetic='1'");
  for(const sql of ['proposed-policy.sql','proposed-account-deactivation.sql','proposed-account-changes.sql','proposed-account-transport.sql','proposed-invitation-dispatch.sql','proposed-invitation-activation-review.sql'])await db.exec(await file(sql));
  for(const n of [1,2,3]){
    await q("insert into auth.users(id,email,raw_app_meta_data,email_confirmed_at,is_anonymous,created_at) values($1,$2,$3,now(),false,now()-interval '1 day')",[uid(n),`user-${n}@example.invalid`,meta(n)]);
    await q('insert into auth.sessions(id,user_id) values($1,$2)',[sid(n),uid(n)]);
    await q('insert into public.profiles(national_id,role,active,full_name,auth_user_id) values($1,$2,true,$3,$4)',[id(n),roles[n],'Synthetic',uid(n)]);
  }
  await test('provider disabled by default; redirect and secret restricted',()=>{
    assert.throws(()=>createPilotInviteProvider(),/DISABLED/);
    assert.throws(()=>createPilotInviteProvider({...providerConfig,redirectTo:'https://other.example.invalid'}),/INVALID_CONFIGURATION/);
    assert.throws(()=>createPilotInviteProvider({...providerConfig,secretKey:'sb_publishable_synthetic'}),/INVALID_CONFIGURATION/);
  });
  const provider=createPilotInviteProvider(providerConfig);
  await test('official SDK factory uses fixed project and nonpersistent session',()=>{
    assert.equal(configSeen.url,`https://${ref}.supabase.co`);
    assert.deepEqual(configSeen.opts.auth,{persistSession:false,autoRefreshToken:false,detectSessionInUrl:false});
    assert.throws(()=>configSeen.opts.global.fetch('https://other.example.invalid/auth/v1/invite'),/INVALID_CONFIGURATION/);
  });
  const service=createPilotAccountAdmin({...serviceConfig,enableInvites:true,inviteProvider:provider});
  const m=auth(1),s=auth(2),a=auth(3);
  const send=(authorization,b,svc=service)=>svc.sendInvitation({origin,authorization,body:b});
  await test('invitation sending independently disabled by default',()=>code(()=>send(m,body(1,10),createPilotAccountAdmin(serviceConfig)),'DISABLED'));
  await test('provider cannot be configured for a different project',()=>assert.throws(()=>createPilotAccountAdmin({...serviceConfig,enableInvites:true,inviteProvider:{...provider,projectRef:'anotherproject000001'}}),/INVALID_CONFIGURATION/));
  await test('therapist and operational admin privileged invitation refused',async()=>{
    await code(()=>send(a,body(1,10)),'FORBIDDEN');
    await code(()=>send(s,body(1,10,'admin')),'FORBIDDEN');
  });
  await test('client-supplied target Auth UID and invalid email refused',async()=>{
    await code(()=>send(m,{...body(1,10),uid:uid(3)}),'INVALID_REQUEST');
    await code(()=>send(m,body(1,10,'therapist','not-an-email')),'INVALID_REQUEST');
    assert.equal(invites,0);
  });
  await test('existing provider email rejected before invitation',()=>code(()=>send(m,body(2,11,'therapist','user-3@example.invalid')),'FORBIDDEN'));
  await test('reservation and dispatch guard precede provider call; creates inactive profile',async()=>{
    assert.deepEqual(await send(s,body(3,12)),{state:'linked_inactive'});
    assert.equal(invites,1);assert.equal(updates,1);
    const [p]=await rows('select active,role,password,auth_user_id from public.profiles where national_id=$1',[id(12)]);
    assert.equal(p.active,false);assert.equal(p.role,'therapist');assert.equal(p.password,null);
    assert.equal((await user(p.auth_user_id)).app_metadata.medicalcare_active,false);
  });
  await test('identical repeat and changed email cannot resend',async()=>{
    assert.deepEqual(await send(s,body(3,12)),{state:'linked_inactive'});
    await code(()=>send(s,body(3,12,'therapist','different@example.invalid')),'FORBIDDEN');
    assert.equal(invites,1);
  });
  await test('another admin cannot take over a dispatch',()=>code(()=>send(m,body(3,12)),'FORBIDDEN'));
  await test('lost delivery reply is held, not resent',async()=>{
    behavior='lost';
    await code(()=>send(s,body(4,13)),'INVITATION_RECONCILIATION_REQUIRED');
    behavior='normal';
    assert.deepEqual(await send(s,body(4,13)),{state:'reconciliation_required'});
    assert.equal(invites,2);assert.equal(updates,1);
    assert.deepEqual(await rows('select national_id from public.profiles where national_id=$1',[id(13)]),[]);
  });
  await test('metadata failure leaves provider UID held, no active profile, no resend',async()=>{
    behavior='metadata_error';
    await code(()=>send(s,body(5,14)),'INVITATION_RECONCILIATION_REQUIRED');
    behavior='normal';
    assert.deepEqual(await send(s,body(5,14)),{state:'reconciliation_required'});
    assert.equal(invites,3);assert.equal(updates,2);
    assert.deepEqual(await rows('select national_id from public.profiles where national_id=$1',[id(14)]),[]);
  });
  await test('provider returns unrelated UID: no metadata write or link',async()=>{
    behavior='wrong_uid';
    await code(()=>send(s,body(6,15)),'INVITATION_RECONCILIATION_REQUIRED');
    behavior='normal';assert.equal(updates,2);
    assert.deepEqual(await send(s,body(6,15)),{state:'reconciliation_required'});
  });
  await test('revocation after dispatch prevents provider metadata mutation or link',async()=>{
    behavior='revoke_actor';
    await code(()=>send(s,body(7,16)),'INVITATION_RECONCILIATION_REQUIRED');
    behavior='normal';assert.equal(updates,2);
    assert.deepEqual(await rows('select national_id from public.profiles where national_id=$1',[id(16)]),[]);
  });
  await test('privileged clinical administrator can invite but not activate new admin',async()=>{
    assert.deepEqual(await send(m,body(8,17,'admin')),{state:'linked_inactive'});
    assert.deepEqual(await rows('select role,active from public.profiles where national_id=$1',[id(17)]),[{role:'admin',active:false}]);
  });
  await test('browser cannot execute dispatch claim or read private delivery state',async()=>{
    await q("select set_config('request.jwt.claims',$1,false)",[JSON.stringify({sub:uid(1),session_id:sid(1),app_metadata:meta(1)})]);
    await db.exec('set role authenticated');
    await assert.rejects(q('select medicalcare_private.claim_invitation_dispatch($1,$2,$3)',[request(8),'x@example.invalid','Synthetic']),e=>e.code==='42501');
    await assert.rejects(q('select * from medicalcare_private.invitation_dispatch'),e=>e.code==='42501');
    await db.exec('reset role');await q("select set_config('request.jwt.claims','',false)");
  });
  await test('operator cannot bypass dispatch via the earlier direct link function',async()=>{
    await q("select set_config('request.jwt.claims',$1,false)",[JSON.stringify({sub:uid(1),session_id:sid(1),app_metadata:meta(1)})]);
    await db.exec('set role medicalcare_account_operator');
    await assert.rejects(q('select medicalcare_private.link_invited_account($1,$2,$3)',[request(5),uid(22),'Synthetic']),e=>e.code==='42501');
    await db.exec('reset role');await q("select set_config('request.jwt.claims','',false)");
  });
  await test('lost claim commit acknowledgement never sends an invitation',async()=>{
    const before=invites;failCommit=true;
    await code(()=>send(m,body(9,18)),'OUTCOME_UNKNOWN');
    assert.equal(invites,before);
    assert.deepEqual(await send(m,body(9,18)),{state:'reconciliation_required'});
    assert.equal(invites,before);
  });
  await test('provider failure states and successful inactive links retained',async()=>{
    assert.deepEqual((await rows('select request_id,state from medicalcare_private.invitation_dispatch order by request_id')).map(r=>[r.request_id,r.state]),
      [[request(3),'linked_inactive'],[request(4),'claimed'],[request(5),'provider_recorded'],[request(6),'claimed'],[request(7),'claimed'],[request(8),'linked_inactive'],[request(9),'claimed']]);
    assert.equal(getCalls,updates);
  });
  await q("update public.profiles set active=true where national_id=$1",[id(2)]);
  const review=createPilotAccountAdmin({...serviceConfig,enableActivationReview:true});
  const target=uid(20), targetRequest=request(3), targetId=id(12);
  const reviewBody={requestId:targetRequest,targetId,requestedRole:'therapist'};
  const inspect=(authorization=s,b=reviewBody,svc=review)=>svc.inspectInvitationActivation({origin,authorization,body:b});
  const proof=(authorization,svc=review)=>svc.recordInvitationPasswordProof({origin,authorization});
  const pendingMeta={medicalcare_therapist_id:targetId,medicalcare_role:'therapist',medicalcare_active:false,medicalcare_request_id:targetRequest};
  function pendingToken({metadata=pendingMeta,method='password',timestamp=t-10,session=sid(20),providerMeta=pendingMeta}={}){
    const claims={iss:issuer,aud:'authenticated',role:'authenticated',is_anonymous:false,sub:target,session_id:session,exp:t+900,iat:t,amr:[{method,timestamp}],app_metadata:metadata};
    const token='Bearer '+enc({alg:'HS256'})+'.'+enc(claims)+'.synthetic';
    allowed.set(token,{id:target,is_anonymous:false,email_confirmed_at:'2026-01-01',app_metadata:providerMeta});
    return token;
  }
  await test('activation review disabled by default',async()=>{
    await code(()=>inspect(s,reviewBody,service),'DISABLED');
    await code(()=>proof(pendingToken(),service),'DISABLED');
  });
  await test('only original authorized admin may inspect; target role and ID bound',async()=>{
    await code(()=>inspect(a),'FORBIDDEN');
    await code(()=>inspect(m),'FORBIDDEN');
    await code(()=>inspect(s,{...reviewBody,targetId:id(99)}),'FORBIDDEN');
    await code(()=>inspect(s,{...reviewBody,requestedRole:'admin'}),'FORBIDDEN');
    await code(()=>inspect(s,{...reviewBody,targetUid:target}),'INVALID_REQUEST');
    await code(()=>inspect(s,{requestId:request(8),targetId:id(17),requestedRole:'admin'}),'FORBIDDEN');
  });
  await test('unconfirmed linked invitation stays inactive',async()=>{
    assert.deepEqual(await inspect(),{state:'awaiting_confirmation'});
    await code(()=>proof(pendingToken()),'FORBIDDEN');
  });
  await q("update auth.users set email_confirmed_at=now()-interval '1 minute' where id=$1",[target]);
  await q('insert into auth.sessions(id,user_id) values($1,$2)',[sid(20),target]);
  await test('confirmation alone is not proof of password login',async()=>{
    assert.deepEqual(await inspect(),{state:'awaiting_password_proof'});
    await code(()=>proof(pendingToken({method:'otp'})),'REAUTH_REQUIRED');
    await code(()=>proof(pendingToken({timestamp:t-700})),'REAUTH_REQUIRED');
    await code(()=>proof(pendingToken({timestamp:t-90})),'FORBIDDEN');
    await code(()=>proof(pendingToken({session:sid(99)})),'FORBIDDEN');
    await code(()=>proof(pendingToken({metadata:{...pendingMeta,medicalcare_request_id:request(99)}})),'FORBIDDEN');
    await code(()=>proof(m),'FORBIDDEN');
  });
  await q("insert into public.mc_patients(id_number,therapist_id,data) values('888888888',$1,'{}')",[id(3)]);
  await test('verified fresh password login records proof but grants no clinical access',async()=>{
    assert.deepEqual(await proof(pendingToken()),{state:'password_proof_recorded'});
    assert.deepEqual(await inspect(),{state:'awaiting_session_revocation'});
    const [p]=await rows('select active,role from public.profiles where auth_user_id=$1',[target]);
    assert.deepEqual(p,{active:false,role:'therapist'});
    assert.equal((await user(target)).app_metadata.medicalcare_active,false);
    await q("select set_config('request.jwt.claims',$1,false)",[JSON.stringify({sub:target,session_id:sid(20),app_metadata:pendingMeta})]);
    await db.exec('set role authenticated');
    assert.deepEqual(await rows('select * from public.mc_patients'),[]);
    await assert.rejects(q('select medicalcare_private.record_invitation_password_proof()'),e=>e.code==='42501');
    await assert.rejects(q('select * from medicalcare_private.invitation_password_proof'),e=>e.code==='42501');
    await assert.rejects(q('select medicalcare_private.inspect_invitation_activation($1,$2,$3)',[targetRequest,targetId,'therapist']),e=>e.code==='42501');
    await db.exec('reset role');await q("select set_config('request.jwt.claims','',false)");
  });
  await test('all sessions must be absent; ready is observation only',async()=>{
    await q('insert into auth.sessions(id,user_id) values($1,$2)',[sid(21),target]);
    await q('delete from auth.sessions where id=$1',[sid(20)]);
    assert.deepEqual(await inspect(),{state:'awaiting_session_revocation'});
    await q('delete from auth.sessions where user_id=$1',[target]);
    assert.deepEqual(await inspect(),{state:'ready_for_review'});
    assert.equal((await rows('select active from public.profiles where auth_user_id=$1',[target]))[0].active,false);
    assert.equal((await user(target)).app_metadata.medicalcare_active,false);
    await code(()=>proof(pendingToken()),'FORBIDDEN');
  });
  await test('new session after readiness returns to waiting; no authorization granted',async()=>{
    await q('insert into auth.sessions(id,user_id) values($1,$2)',[sid(22),target]);
    assert.deepEqual(await inspect(),{state:'awaiting_session_revocation'});
    await q('delete from auth.sessions where user_id=$1',[target]);
  });
  await test('stale proof requires a new verified login',async()=>{
    await q("update medicalcare_private.invitation_password_proof set verified_at=now()-interval '2 days' where request_id=$1",[targetRequest]);
    assert.deepEqual(await inspect(),{state:'awaiting_password_proof'});
  });
  await test('unexpected clinical references, metadata and actor revocation block readiness',async()=>{
    await q("insert into public.mc_patients(id_number,therapist_id,data) values('999999999',$1,'{}')",[targetId]);
    await code(()=>inspect(),'FORBIDDEN');
    await q("delete from public.mc_patients where id_number='999999999'");
    await q("update auth.users set raw_app_meta_data=$1 where id=$2",[{...pendingMeta,medicalcare_role:"admin"},target]);
    await code(()=>inspect(),'FORBIDDEN');
    await q('update auth.users set raw_app_meta_data=$1 where id=$2',[pendingMeta,target]);
    await q('update public.profiles set active=false where national_id=$1',[id(2)]);
    await code(()=>inspect(),'FORBIDDEN');
  });
  console.log(`${count} synthetic invitation-dispatch and activation-readiness assertions passed.`);
} finally {await db.close();}
