import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import {createPilotAccountAdmin} from '../../server/pilotAccountAdmin.js';
import {createPilotInviteProvider} from '../../server/pilotInviteProvider.js';
import {createPilotAccountHttp,INVITE_PATH,REVIEW_PATH,ACTIVATE_PATH,PROOF_PATH,ROLE_STAGE_PATH,ROLE_ACTIVATE_PATH,ROLE_REVIEW_PATH,ROLE_SIGNOUT_PATH,ROLE_RECOVER_PATH} from '../../server/pilotAccountHttp.js';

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
let activationSessionSeq=180;
let next=20, invites=0, updates=0, activationUpdates=0, behavior='normal', getCalls=0, configSeen;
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
    assert.equal(Object.keys(attributes).join(','),'app_metadata');
    if(attributes.app_metadata.medicalcare_active===true){
      activationUpdates++;
      assert.deepEqual(attributes,{app_metadata:{medicalcare_active:true}});
      await q("update auth.users set raw_app_meta_data=raw_app_meta_data || $1::jsonb where id=$2",[attributes.app_metadata,n]);
      if(behavior==='activation_lost')throw Error('synthetic lost provider acknowledgement');
      if(behavior==='activation_session')await q('insert into auth.sessions(id,user_id) values($1,$2)',[sid(activationSessionSeq++),n]);
      if(behavior==='activation_password')await q("update auth.users set encrypted_password='synthetic-changed-hash-placeholder' where id=$1",[n]);
      if(behavior==='activation_revoke')await q('update public.profiles set active=false where national_id=$1',[id(2)]);
      return {data:{user:await user(n)}};
    }
    updates++;
    assert.equal(attributes.app_metadata.medicalcare_active,false);
    if(behavior==='metadata_error')return {error:{message:'Synthetic sensitive error'}};
    await q('update auth.users set raw_app_meta_data=$1 where id=$2',[attributes.app_metadata,n]);
    if(behavior==='metadata_lost')throw Error('Synthetic lost pending metadata acknowledgement');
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
  await db.exec("alter table auth.users add column email text, add column created_at timestamptz, add column invited_at timestamptz, add column encrypted_password text");
  await db.exec("alter table auth.sessions add column created_at timestamptz default clock_timestamp()");
  await db.exec("set medicalcare.review_synthetic='1'");
  for(const sql of ['proposed-policy.sql','proposed-account-deactivation.sql','proposed-account-changes.sql','proposed-account-transport.sql','proposed-invitation-dispatch.sql','proposed-invitation-activation-review.sql','proposed-invitation-finalization.sql','proposed-role-change-finalization.sql'])await db.exec(await file(sql));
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
  await q("update auth.users set email_confirmed_at=now()-interval '1 minute',encrypted_password='synthetic-hash-placeholder' where id=$1",[target]);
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
  const proofHttp=createPilotAccountHttp({enabled:true,enableActivationReview:true,enablePasswordProof:true,allowedOrigin:origin,service:review});
  const callProof=(authorization,b={},handler=proofHttp,requestOrigin=origin)=>handler(new Request(origin+PROOF_PATH,{
    method:'POST',headers:{origin:requestOrigin,authorization,'content-type':'application/json'},body:JSON.stringify(b)
  }));
  await test('password-proof HTTP is opt-in and refuses identity, password, foreign origins or unverified sessions',async()=>{
    const disabled=createPilotAccountHttp({enabled:true,enableActivationReview:true,allowedOrigin:origin,service:review});
    assert.equal((await callProof(pendingToken(),{},disabled)).status,503);
    assert.equal((await callProof(pendingToken(),{password:'synthetic'})).status,400);
    assert.equal((await callProof(pendingToken(),{requestId:targetRequest})).status,400);
    assert.equal((await callProof(pendingToken(),{},proofHttp,'https://other.example.invalid')).status,403);
    assert.equal((await callProof(m)).status,403);
    assert.equal((await callProof(pendingToken({method:'otp'}))).status,403);
    assert.equal((await callProof(pendingToken({session:sid(99)}))).status,403);
    assert.deepEqual(await inspect(),{state:'awaiting_password_proof'});
  });
  await q("insert into public.mc_patients(id_number,therapist_id,data) values('888888888',$1,'{}')",[id(3)]);
  await test('verified fresh password login records proof but grants no clinical access',async()=>{
    const verified=await callProof(pendingToken());
    assert.equal(verified.status,200);
    assert.deepEqual(await verified.json(),{state:'password_proof_recorded'});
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
  await test('changed password hash invalidates earlier proof without reading it to the browser',async()=>{
    await q("update auth.users set encrypted_password='synthetic-changed-hash-placeholder' where id=$1",[target]);
    assert.deepEqual(await inspect(),{state:'awaiting_password_proof'});
    await q("update auth.users set encrypted_password='synthetic-hash-placeholder' where id=$1",[target]);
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
  await q('update public.profiles set active=true where national_id=$1',[id(2)]);
  const activation=createPilotAccountAdmin({...serviceConfig,enableActivationReview:true,enableActivation:true,inviteProvider:provider});
  const activate=(authorization=s,b=reviewBody,svc=activation)=>svc.activateInvitation({origin,authorization,body:b});
  const activeProfile=async u=>(await rows('select active from public.profiles where auth_user_id=$1',[u]))[0].active;
  await test('activation disabled by default; mismatched provider configuration blocked',async()=>{
    await code(()=>activate(s,reviewBody,review),'DISABLED');
    assert.throws(()=>createPilotAccountAdmin({...serviceConfig,enableActivation:true,inviteProvider:provider}),/INVALID_CONFIGURATION/);
    assert.throws(()=>createPilotAccountAdmin({...serviceConfig,enableActivationReview:true,enableActivation:true,inviteProvider:{...provider,projectRef:'wrongproject00000000'}}),/INVALID_CONFIGURATION/);
  });
  await test('activation requires matching administrator, exact request and fresh proof',async()=>{
    await code(()=>activate(a),'FORBIDDEN');
    await code(()=>activate(m),'FORBIDDEN');
    await code(()=>activate(s,{...reviewBody,requestedRole:'admin'}),'FORBIDDEN');
    await code(()=>activate(s,{...reviewBody,uid:target}),'INVALID_REQUEST');
    await code(()=>activate(),'FORBIDDEN');
    assert.equal(activationUpdates,0);
  });
  await q('insert into auth.sessions(id,user_id) values($1,$2)',[sid(20),target]);
  await proof(pendingToken());
  await test('active session blocks activation and browser cannot claim/finalize',async()=>{
    await code(()=>activate(),'FORBIDDEN');
    await q("select set_config('request.jwt.claims',$1,false)",[JSON.stringify({sub:uid(2),session_id:sid(2),app_metadata:meta(2)})]);
    await db.exec('set role authenticated');
    for(const fn of ['claim_invitation_activation','finish_invitation_activation'])await assert.rejects(q('select medicalcare_private.'+fn+'($1,$2,$3)',[targetRequest,targetId,'therapist']),e=>e.code==='42501');
    await assert.rejects(q('select * from medicalcare_private.invitation_activation'),e=>e.code==='42501');
    await db.exec('reset role');await q("select set_config('request.jwt.claims','',false)");
  });
  await q('delete from auth.sessions where user_id=$1',[target]);
  await test('durable claim and provider success activate only the approved profile',async()=>{
    assert.deepEqual(await activate(),{state:'activated'});
    assert.equal(activationUpdates,1);
    assert.equal(await activeProfile(target),true);
    assert.equal((await user(target)).app_metadata.medicalcare_active,true);
    assert.deepEqual(await activate(),{state:'already_activated'});
    assert.equal(activationUpdates,1);
    assert.equal(await activeProfile(uid(3)),true);
  });
  // Fixture timestamps are derived from the recorded cutoff, not the wall
  // clock. PGlite executions in fast CI can share the same millisecond.
  // Never change the production candidate's strict comparison to fix a test.
  const sessionAtCutoff=async(session,u,offset)=>{
    assert.ok([-1,0,1].includes(offset));
    const result=await q(`insert into auth.sessions(id,user_id,created_at)
      select $1,target_uid,activated_at+($3::int * interval '1 millisecond')
      from medicalcare_private.invitation_activation where target_uid=$2 and activated_at is not null
      returning id`,[session,u,offset]);
    assert.equal(result.rows.length,1);
  };
  await test('pre-activation or exact-cutoff sessions denied, strictly newer session sees only own synthetic patient',async()=>{
    await q("insert into public.mc_patients(id_number,therapist_id,data) values('777777777',$1,'{}')",[targetId]);
    await sessionAtCutoff(sid(25),target,-1);
    await sessionAtCutoff(sid(26),target,1);
    await sessionAtCutoff(sid(27),target,0);
    await q('insert into auth.sessions(id,user_id,created_at) values($1,$2,null)',[sid(28),target]);
    const readAs=async(session,app_metadata)=>{
      await q("select set_config('request.jwt.claims',$1,false)",[JSON.stringify({sub:target,session_id:session,app_metadata})]);
      await db.exec('set role authenticated');
      const result=await rows('select id_number from public.mc_patients order by id_number');
      await db.exec('reset role');await q("select set_config('request.jwt.claims','',false)");
      return result;
    };
    const activeMeta={...pendingMeta,medicalcare_active:true};
    assert.deepEqual(await readAs(sid(25),activeMeta),[]);
    assert.deepEqual(await readAs(sid(27),activeMeta),[]);
    assert.deepEqual(await readAs(sid(28),activeMeta),[]);
    assert.deepEqual(await readAs(sid(26),pendingMeta),[]);
    assert.deepEqual(await readAs(sid(26),activeMeta),[{id_number:'777777777'}]);
  });
  async function freshCandidate(n,role='therapist',actor=s){
    const b=body(n,30+n,role);
    await send(actor,b);
    const [p]=await rows('select auth_user_id from public.profiles where national_id=$1',[b.targetId]);
    const u=p.auth_user_id, session=sid(40+n), metadata=(await user(u)).app_metadata;
    await q("update auth.users set email_confirmed_at=now()-interval '1 minute',encrypted_password='synthetic-hash-placeholder' where id=$1",[u]);
    await q('insert into auth.sessions(id,user_id) values($1,$2)',[session,u]);
    const claims={iss:issuer,aud:'authenticated',role:'authenticated',is_anonymous:false,sub:u,session_id:session,exp:t+900,iat:t,amr:[{method:'password',timestamp:t-10}],app_metadata:metadata};
    const token='Bearer '+enc({alg:'HS256'})+'.'+enc(claims)+'.synthetic';
    allowed.set(token,{id:u,is_anonymous:false,email_confirmed_at:'2026-01-01',app_metadata:metadata});
    await proof(token);
    await q('delete from auth.sessions where user_id=$1',[u]);
    return {u,b:{requestId:b.requestId,targetId:b.targetId,requestedRole:b.requestedRole}};
  }
  for(const [i,mode] of ['activation_lost','activation_session','activation_revoke','activation_password'].entries()){
    const {u,b}=await freshCandidate(10+i);
    await test(mode+' leaves profile inactive and never repeats provider mutation',async()=>{
      behavior=mode;
      const before=activationUpdates;
      await code(()=>activate(s,b),'ACTIVATION_RECONCILIATION_REQUIRED');
      behavior='normal';
      assert.equal(await activeProfile(u),false);
      assert.equal((await user(u)).app_metadata.medicalcare_active,true);
      await q('update public.profiles set active=true where national_id=$1',[id(2)]);
      assert.deepEqual(await activate(s,b),{state:'reconciliation_required'});
      assert.equal(activationUpdates,before+1);
      assert.equal(await activeProfile(u),false);
    });
  }
  const {u:lostUid,b:lostBody}=await freshCandidate(14);
  await test('lost claim commit acknowledgement prevents provider mutation',async()=>{
    failCommit=true;
    const before=activationUpdates;
    await code(()=>activate(s,lostBody),'OUTCOME_UNKNOWN');
    assert.equal(await activeProfile(lostUid),false);
    assert.equal((await user(lostUid)).app_metadata.medicalcare_active,false);
    assert.deepEqual(await activate(s,lostBody),{state:'reconciliation_required'});
    assert.equal(activationUpdates,before);
  });
  for(const [i,role] of ['admin','system_admin'].entries()){
    const {u,b}=await freshCandidate(15+i,role,m);
    await test('activated '+role+' retains distinct clinical boundary',async()=>{
      assert.deepEqual(await activate(m,b),{state:'activated'});
      const session=sid(70+i);
      await sessionAtCutoff(session,u,1);
      await q("select set_config('request.jwt.claims',$1,false)",[JSON.stringify({sub:u,session_id:session,app_metadata:(await user(u)).app_metadata})]);
      await db.exec('set role authenticated');
      const result=await rows('select id_number from public.mc_patients order by id_number');
      assert.deepEqual(result,role==='admin'?[{id_number:'777777777'},{id_number:'888888888'}]:[]);
      assert.ok((await rows('select national_id from public.profiles')).length>1);
      await db.exec('reset role');await q("select set_config('request.jwt.claims','',false)");
    });
  }
  await test('deactivation after invitation activation cannot be undone by repeated activation',async()=>{
    assert.deepEqual(await activation.execute({origin,authorization:s,body:{operation:'deactivate',requestId:request(90),targetId,expectedRole:'therapist'}}),{state:'deactivated'});
    assert.deepEqual(await activate(),{state:'already_activated'});
    assert.equal(await activeProfile(target),false);
  });
  const http=createPilotAccountHttp({enabled:true,enableInvites:true,allowedOrigin:origin,service});
  const callInvite=(authorization,b,handler=http,requestOrigin=origin)=>handler(new Request(origin+INVITE_PATH,{
    method:'POST',headers:{origin:requestOrigin,authorization,'content-type':'application/json'},body:JSON.stringify(b)
  }));
  const inviteBody=body(40,90);
  await test('invitation HTTP requires independent opt-in and exact fields and verified role',async()=>{
    const before=invites;
    assert.equal((await callInvite(s,inviteBody,createPilotAccountHttp({enabled:true,allowedOrigin:origin,service}))).status,503);
    assert.equal((await callInvite(s,inviteBody,http,'https://other.example.invalid')).status,403);
    assert.equal((await callInvite(s,{...inviteBody,password:'synthetic'})).status,400);
    assert.equal((await callInvite(a,inviteBody)).status,403);
    assert.equal((await callInvite(s,{...inviteBody,requestedRole:'admin'})).status,403);
    assert.equal(invites,before);
  });
  await test('HTTP invitation links inactive account, never returns UID or sends duplicate',async()=>{
    const before=invites;
    const r=await callInvite(s,inviteBody);
    assert.equal(r.status,200);
    assert.deepEqual(await r.json(),{state:'linked_inactive'});
    const [p]=await rows('select active,password,role,auth_user_id from public.profiles where national_id=$1',[inviteBody.targetId]);
    assert.equal(p.active,false);assert.equal(p.password,null);assert.equal(p.role,'therapist');
    assert.equal((await user(p.auth_user_id)).app_metadata.medicalcare_active,false);
    assert.deepEqual(await (await callInvite(s,inviteBody)).json(),{state:'linked_inactive'});
    assert.equal(invites,before+1);
  });
  await test('HTTP uncertain invitation outcome exposes only fixed reconciliation state and never resends',async()=>{
    const b=body(41,91);const before=invites;
    behavior='lost';
    const r=await callInvite(s,b);behavior='normal';
    assert.equal(r.status,409);
    assert.deepEqual(await r.json(),{error:'INVITATION_RECONCILIATION_REQUIRED'});
    assert.deepEqual(await (await callInvite(s,b)).json(),{state:'reconciliation_required'});
    assert.equal(invites,before+1);
    assert.deepEqual(await rows('select active from public.profiles where national_id=$1',[b.targetId]),[]);
  });
  const reviewHttp=createPilotAccountHttp({enabled:true,enableActivationReview:true,enableActivation:true,allowedOrigin:origin,service:activation});
  const callActivation=(path,authorization,b,handler=reviewHttp)=>handler(new Request(origin+path,{
    method:'POST',headers:{origin,authorization,'content-type':'application/json'},body:JSON.stringify(b)
  }));
  const pendingTarget={targetId:inviteBody.targetId,requestedRole:inviteBody.requestedRole};
  await test('directory recovers only original authorized administrator invitation after reload',async()=>{
    const r=await callActivation(REVIEW_PATH,s,pendingTarget);
    assert.deepEqual(await r.json(),{state:'awaiting_confirmation',requestId:inviteBody.requestId});
    assert.deepEqual(await (await callActivation(REVIEW_PATH,m,pendingTarget)).json(),{state:'not_eligible'});
    assert.equal((await callActivation(REVIEW_PATH,a,pendingTarget)).status,403);
    assert.equal((await callActivation(REVIEW_PATH,s,{...pendingTarget,requestedRole:'admin'})).status,403);
    assert.equal((await callActivation(REVIEW_PATH,s,{...pendingTarget,requestId:inviteBody.requestId})).status,400);
    assert.deepEqual(await (await callActivation(REVIEW_PATH,s,{targetId:id(3),requestedRole:'therapist'})).json(),{state:'not_eligible'});
    await db.exec('set role authenticated');
    await assert.rejects(q('select medicalcare_private.review_directory_invitation($1,$2)',[pendingTarget.targetId,'therapist']),e=>e.code==='42501');
    await db.exec('reset role');
  });
  await test('activation stays independently disabled; unconfirmed or mismatched request rejected',async()=>{
    const disabled=createPilotAccountHttp({enabled:true,enableActivationReview:true,allowedOrigin:origin,service:activation});
    const before=activationUpdates;
    assert.equal((await callActivation(ACTIVATE_PATH,s,{...pendingTarget,requestId:inviteBody.requestId},disabled)).status,503);
    assert.equal((await callActivation(ACTIVATE_PATH,s,{...pendingTarget,requestId:inviteBody.requestId})).status,403);
    assert.equal((await callActivation(ACTIVATE_PATH,s,{...pendingTarget,requestId:request(99)})).status,403);
    assert.equal(activationUpdates,before);
  });
  const {u:reviewUid,b:reviewRequest}=await freshCandidate(42);
  const reviewTarget={targetId:reviewRequest.targetId,requestedRole:reviewRequest.requestedRole};
  await test('directory ready state is not authorization: new session after status blocks final activation',async()=>{
    const before=activationUpdates;
    assert.deepEqual(await (await callActivation(REVIEW_PATH,s,reviewTarget)).json(),{state:'ready_for_review',requestId:reviewRequest.requestId});
    await q('insert into auth.sessions(id,user_id) values($1,$2)',[sid(95),reviewUid]);
    assert.equal((await callActivation(ACTIVATE_PATH,s,reviewRequest)).status,403);
    assert.equal(activationUpdates,before);
    assert.equal(await activeProfile(reviewUid),false);
    assert.deepEqual(await (await callActivation(REVIEW_PATH,s,reviewTarget)).json(),{state:'awaiting_session_revocation',requestId:reviewRequest.requestId});
    await q('delete from auth.sessions where user_id=$1',[reviewUid]);
  });
  await test('HTTP confirmation activates verified account; subsequent review cannot reactivate it',async()=>{
    const r=await callActivation(ACTIVATE_PATH,s,reviewRequest);
    assert.deepEqual(await r.json(),{state:'activated'});
    assert.equal(await activeProfile(reviewUid),true);
    assert.deepEqual(await (await callActivation(REVIEW_PATH,s,reviewTarget)).json(),{state:'not_eligible'});
    assert.deepEqual(await (await callActivation(REVIEW_PATH,s,{targetId:id(40),requestedRole:'therapist'})).json(),{state:'reconciliation_required',requestId:request(10)});
  });
  const rolesService=createPilotAccountAdmin({...serviceConfig,enableRoleActivation:true,enableRolePreparation:true,enableRoleReview:true,inviteProvider:provider});
  const roleBody={requestId:request(110),targetId:id(3),requestedRole:'system_admin'};
  const roleHttp=createPilotAccountHttp({enabled:true,enableRoleChanges:true,enableRoleReview:true,allowedOrigin:origin,service:rolesService});
  const recoveryService=createPilotAccountAdmin({...serviceConfig,enableRoleRecovery:true,enableRoleSignout:true,now:()=>Math.floor(Date.now()/1000)});
  const recoveryHttp=createPilotAccountHttp({enabled:true,enableRoleRecovery:true,enableRoleSignout:true,allowedOrigin:origin,service:recoveryService});
  const recover=(authorization,b,handler=recoveryHttp)=>callActivation(ROLE_RECOVER_PATH,authorization,b,handler);
  const callRole=(path,authorization,b,handler=roleHttp)=>callActivation(path,authorization,b,handler);
  const roleStage=(authorization=m,b=roleBody,expectedRole='therapist')=>rolesService.execute({origin,authorization,body:{operation:'stage_role_change',...b,expectedRole}});
  const roleActivate=(authorization=m,b=roleBody,svc=rolesService)=>svc.activateRoleChange({origin,authorization,body:b});
  const prepareRole=(authorization=m,b=roleBody,expectedRole='therapist',svc=rolesService)=>svc.stageRoleChange({origin,authorization,body:{...b,expectedRole}});
  const stageMetadata=async (n,b)=>{
    const details=(await user(n)).app_metadata;
    await q('update auth.users set raw_app_meta_data=$1 where id=$2',[{...details,medicalcare_role:b.requestedRole,medicalcare_active:false,medicalcare_request_id:b.requestId},n]);
  };
  await test('role activation is disabled by default and only clinical admin may stage or finalize',async()=>{
    await code(()=>roleActivate(m,roleBody,activation),'DISABLED');
    await code(()=>prepareRole(m,roleBody,'therapist',activation),'DISABLED');
    await code(()=>prepareRole(s),'FORBIDDEN');
    await code(()=>roleStage(s),'FORBIDDEN');
    await code(()=>roleActivate(s),'FORBIDDEN');
    await code(()=>roleActivate(a),'FORBIDDEN');
    await code(()=>roleActivate(m,{...roleBody,uid:uid(3)}),'INVALID_REQUEST');
    await code(()=>roleActivate(),'FORBIDDEN');
  });
  await test('role HTTP routes are disabled by default and reject self elevation, extra fields and nonclinical admins',async()=>{
    const b={...roleBody,expectedRole:'therapist'};
    assert.equal((await callRole(ROLE_STAGE_PATH,m,b,reviewHttp)).status,503);
    assert.equal((await callRole(ROLE_STAGE_PATH,m,{...b,targetUid:uid(3)})).status,400);
    assert.equal((await callRole(ROLE_STAGE_PATH,m,{...b,requestedRole:'therapist'})).status,400);
    assert.equal((await callRole(ROLE_STAGE_PATH,s,b)).status,403);
    assert.equal((await callRole(ROLE_STAGE_PATH,m,{...b,targetId:id(1),expectedRole:'admin'})).status,403);
    assert.equal((await callRole(ROLE_ACTIVATE_PATH,m,{...roleBody,expectedRole:'therapist'})).status,400);
    assert.equal(await activeProfile(uid(3)),true);
  });
  await test('staging a role change immediately freezes clinical access and preserves ownership',async()=>{
    assert.deepEqual(await roleStage(),{state:'role_staged'});
    assert.equal(await activeProfile(uid(3)),false);
    await q("select set_config('request.jwt.claims',$1,false)",[JSON.stringify({sub:uid(3),session_id:sid(3),app_metadata:meta(3)})]);
    await db.exec('set role authenticated');
    assert.deepEqual(await rows('select id_number from public.mc_patients'),[]);
    await assert.rejects(q('select medicalcare_private.claim_role_change_activation($1,$2,$3)',[roleBody.requestId,roleBody.targetId,roleBody.requestedRole]),e=>e.code==='42501');
    await db.exec('reset role');await q("select set_config('request.jwt.claims','',false)");
    assert.deepEqual(await rows("select therapist_id from public.mc_patients where id_number='888888888'"),[{therapist_id:id(3)}]);
  });
  await test('role activation blocks stale metadata, old sessions and mismatched target before provider write',async()=>{
    const before=activationUpdates;
    await code(()=>roleActivate(),'FORBIDDEN');
    await stageMetadata(uid(3),roleBody);
    await code(()=>roleActivate(),'FORBIDDEN');
    await q('delete from auth.sessions where user_id=$1',[uid(3)]);
    await code(()=>roleActivate(m,{...roleBody,targetId:id(99)}),'FORBIDDEN');
    assert.equal(activationUpdates,before);
    assert.equal(await activeProfile(uid(3)),false);
  });
  await test('two-phase role activation keeps patient data, blocks old sessions and grants directory-only role',async()=>{
    const before=activationUpdates;
    assert.deepEqual(await roleActivate(),{state:'role_activated'});
    assert.equal(activationUpdates,before+1);
    assert.deepEqual(await roleActivate(),{state:'already_role_changed'});
    assert.equal(activationUpdates,before+1);
    const u=uid(3),metadata=(await user(u)).app_metadata;
    for(const [n,offset] of [[150,-1],[151,0],[152,1]]){
      await q("insert into auth.sessions(id,user_id,created_at) select $1,target_uid,completed_at+($3::int*interval '1 millisecond') from medicalcare_private.account_change_requests where request_id=$2",[sid(n),roleBody.requestId,offset]);
      await q("select set_config('request.jwt.claims',$1,false)",[JSON.stringify({sub:u,session_id:sid(n),app_metadata:metadata})]);
      await db.exec('set role authenticated');
      assert.deepEqual(await rows('select id_number from public.mc_patients'),[]);
      const directory=await rows('select national_id from public.profiles');
      assert.equal(directory.length>0,offset===1);
      await db.exec('reset role');await q("select set_config('request.jwt.claims','',false)");
    }
    assert.deepEqual(await rows("select therapist_id from public.mc_patients where id_number='888888888'"),[{therapist_id:id(3)}]);
    // Ownerless/reference reconciliation remains conservative.
    await code(()=>roleStage(m,{...roleBody,requestId:request(111),requestedRole:'therapist'},'system_admin'),'FORBIDDEN');
  });
  await test('role status is read-only, independently gated, original admin only and does not expose other identity fields',async()=>{
    const {u,b:inv}=await freshCandidate(47);
    assert.deepEqual(await activate(s,inv),{state:'activated'});
    const b={requestId:request(119),targetId:inv.targetId,requestedRole:'system_admin'};
    const before=activationUpdates;
    assert.deepEqual(await prepareRole(m,b),{state:'role_staged_pending_signout'});
    const input={targetId:b.targetId,currentRole:'therapist'};
    assert.equal((await callRole(ROLE_REVIEW_PATH,m,input,reviewHttp)).status,503);
    assert.equal((await callRole(ROLE_REVIEW_PATH,s,input)).status,403);
    assert.equal((await callRole(ROLE_REVIEW_PATH,m,{...input,targetUid:u})).status,400);
    assert.deepEqual(await (await callRole(ROLE_REVIEW_PATH,m,{...input,currentRole:'admin'})).json(),{state:'not_eligible'});
    await q('insert into auth.sessions(id,user_id) values($1,$2)',[sid(190),u]);
    const details={requestId:b.requestId,previousRole:'therapist',requestedRole:'system_admin'};
    assert.deepEqual(await (await callRole(ROLE_REVIEW_PATH,m,input)).json(),{state:'awaiting_session_revocation',...details});
    await q('delete from auth.sessions where user_id=$1',[u]);
    assert.deepEqual(await (await callRole(ROLE_REVIEW_PATH,m,input)).json(),{state:'ready_for_review',...details});
    assert.equal(await activeProfile(u),false);
    assert.equal(activationUpdates,before);
    await db.exec('set role authenticated');
    await assert.rejects(q('select medicalcare_private.review_directory_role_change($1,$2)',[input.targetId,input.currentRole]),e=>e.code==='42501');
    await db.exec('reset role');
    await q('insert into auth.sessions(id,user_id) values($1,$2)',[sid(191),u]);
    assert.equal((await callRole(ROLE_ACTIVATE_PATH,m,b)).status,403);
    assert.equal(activationUpdates,before);
    await q('delete from auth.sessions where user_id=$1',[u]);
    assert.deepEqual(await roleActivate(m,b),{state:'role_activated'});
    assert.deepEqual(await (await callRole(ROLE_REVIEW_PATH,m,{...input,currentRole:'system_admin'})).json(),{state:'not_eligible'});
  });
  await test('pending role signout verifies only own fresh linked session; no mutation or readiness shortcut',async()=>{
    const {u,b:inv}=await freshCandidate(48);
    await activate(s,inv);
    const b={requestId:request(120),targetId:inv.targetId,requestedRole:'admin'};
    await prepareRole(m,b);
    const metadata=(await user(u)).app_metadata;
    const service=createPilotAccountAdmin({...serviceConfig,enableRoleSignout:true,now:()=>Math.floor(Date.now()/1000)});
    const handler=createPilotAccountHttp({enabled:true,enableRoleSignout:true,allowedOrigin:origin,service});
    const tokenFor=(session,method='password',timestamp=Math.floor(Date.now()/1000),claimsMeta=metadata)=>{
      const now=Math.floor(Date.now()/1000);
      const claims={iss:issuer,aud:'authenticated',role:'authenticated',is_anonymous:false,sub:u,session_id:session,
        exp:now+900,iat:now,amr:[{method,timestamp}],app_metadata:claimsMeta};
      const token='Bearer '+enc({alg:'HS256'})+'.'+enc(claims)+'.synthetic';
      allowed.set(token,{id:u,is_anonymous:false,email_confirmed_at:'2026-01-01',app_metadata:metadata});
      return token;
    };
    const fresh=sid(201),old=sid(202),foreign=sid(203);
    await q('insert into auth.sessions(id,user_id) values($1,$2),($3,$4)',[fresh,u,foreign,uid(1)]);
    await q("insert into auth.sessions(id,user_id,created_at) values($1,$2,now()-interval '1 day')",[old,u]);
    const token=tokenFor(fresh),run=(authorization=token,input={},h=handler)=>callRole(ROLE_SIGNOUT_PATH,authorization,input,h);
    const before=await rows('select * from medicalcare_private.account_change_requests where request_id=$1',[b.requestId]);
    assert.equal((await run(token,{},roleHttp)).status,503);
    await code(()=>rolesService.authorizeRoleChangeSignout({origin,authorization:token}),'DISABLED');
    assert.equal((await run(token,{targetUid:uid(1)})).status,400);
    assert.equal((await run(m)).status,403);
    assert.equal((await run(tokenFor(fresh,'otp'))).status,403);
    assert.equal((await run(tokenFor(old))).status,403);
    assert.equal((await run(tokenFor(foreign))).status,403);
    assert.equal((await run(tokenFor(fresh,'password',Math.floor(Date.now()/1000)-601))).status,403);
    assert.equal((await run(tokenFor(fresh,'password',Math.floor(Date.now()/1000),{...metadata,medicalcare_request_id:inv.requestId}))).status,403);
    assert.deepEqual(await (await run()).json(),{state:'role_signout_verified'});
    assert.deepEqual(await rows('select * from medicalcare_private.account_change_requests where request_id=$1',[b.requestId]),before);
    assert.equal(await activeProfile(u),false);
    assert.equal((await rows('select count(*)::int n from auth.sessions where user_id=$1',[u]))[0].n,2);
    assert.equal((await callRole(ROLE_ACTIVATE_PATH,m,b)).status,403);
    await db.exec('set role authenticated');
    await assert.rejects(q('select medicalcare_private.authorize_role_change_signout()'),e=>e.code==='42501');
    await db.exec('reset role');
    // Synthetic simulation of the provider's global signout, not a real API call.
    await q('delete from auth.sessions where user_id=$1',[u]);
    assert.equal((await run()).status,403);
    assert.equal((await rows('select count(*)::int n from auth.sessions where id=$1',[foreign]))[0].n,1);
    assert.deepEqual(await roleActivate(m,b),{state:'role_activated'});
    assert.equal((await run()).status,403);
  });
  await test('previously activated invite can change role without erasing its invitation history',async()=>{
    const b={requestId:request(112),targetId:reviewRequest.targetId,requestedRole:'admin'};
    const before=updates;
    const response=await callRole(ROLE_STAGE_PATH,m,{...b,expectedRole:'therapist'});
    assert.equal(response.status,200);
    assert.deepEqual(await response.json(),{state:'role_staged_pending_signout'});
    assert.equal(updates,before+1);
    assert.equal(await activeProfile(reviewUid),false);
    assert.deepEqual(await prepareRole(m,b),{state:'reconciliation_required'});
    assert.equal(updates,before+1);
    const activationResponse=await callRole(ROLE_ACTIVATE_PATH,m,b);
    assert.equal(activationResponse.status,200);
    assert.deepEqual(await activationResponse.json(),{state:'role_activated'});
    assert.equal((await rows('select count(*)::int n from medicalcare_private.account_change_requests where national_id=$1 and completed_at is not null',[b.targetId]))[0].n,2);
    const next={...b,requestId:request(113),requestedRole:'therapist'};
    assert.deepEqual(await prepareRole(m,next,'admin'),{state:'role_staged_pending_signout'});
    assert.deepEqual(await roleActivate(m,next),{state:'role_activated'});
    assert.deepEqual(await roleActivate(m,b),{state:'already_role_changed'});
    assert.equal((await rows('select role from public.profiles where auth_user_id=$1',[reviewUid]))[0].role,'therapist');
  });
  await test('lost provider reply leaves role inactive, blocks replay and new requests',async()=>{
    const {u,b:inv}=await freshCandidate(43);
    assert.deepEqual(await activate(s,inv),{state:'activated'});
    const b={requestId:request(114),targetId:inv.targetId,requestedRole:'admin'};
    assert.deepEqual(await prepareRole(m,b),{state:'role_staged_pending_signout'});
    behavior='activation_lost';
    await code(()=>roleActivate(m,b),'ACTIVATION_RECONCILIATION_REQUIRED');behavior='normal';
    assert.equal(await activeProfile(u),false);
    const before=activationUpdates;
    assert.deepEqual(await roleActivate(m,b),{state:'reconciliation_required'});
    assert.equal(activationUpdates,before);
    await code(()=>roleStage(m,{...b,requestId:request(115),requestedRole:'system_admin'},'admin'),'FORBIDDEN');
    // The confirmed provider write can be reconciled even after the normal
    // claim window, only with a fresh explicit admin approval.
    await q("update medicalcare_private.account_change_requests set activation_claimed_at=now()-interval '20 minutes' where request_id=$1",[b.requestId]);
    assert.deepEqual(await (await callRole(ROLE_REVIEW_PATH,m,{targetId:b.targetId,currentRole:'admin'})).json(),
      {state:'ready_for_recovery',requestId:b.requestId,previousRole:'therapist',requestedRole:'admin'});
    assert.equal((await recover(m,b,roleHttp)).status,503);
    assert.equal((await recover(s,b)).status,403);
    assert.equal((await recover(m,{...b,targetId:id(99)})).status,403);
    assert.equal((await recover(m,{...b,requestedRole:'system_admin'})).status,403);
    assert.equal((await recover(m,{...b,targetUid:u})).status,400);
    await db.exec('set role authenticated');
    await assert.rejects(q('select medicalcare_private.recover_role_change_activation($1,$2,$3)',[b.requestId,b.targetId,b.requestedRole]),e=>e.code==='42501');
    await db.exec('reset role');
    assert.deepEqual(await (await recover(m,b)).json(),{state:'role_activated'});
    assert.equal(await activeProfile(u),true);
    assert.equal(activationUpdates,before);
    assert.equal((await rows('select recovery_completed_at=completed_at as logged from medicalcare_private.account_change_requests where request_id=$1',[b.requestId]))[0].logged,true);
    assert.deepEqual(await (await recover(m,b)).json(),{state:'already_role_changed'});

  });
  await test('lost preparation claim commit freezes the account but never calls the provider',async()=>{
    const {u,b:inv}=await freshCandidate(44);
    assert.deepEqual(await activate(s,inv),{state:'activated'});
    const b={requestId:request(116),targetId:inv.targetId,requestedRole:'admin'};
    const before=updates;failCommit=true;
    await code(()=>prepareRole(m,b),'OUTCOME_UNKNOWN');
    assert.equal(await activeProfile(u),false);
    assert.equal(updates,before);
    assert.deepEqual(await prepareRole(m,b),{state:'reconciliation_required'});
    assert.equal(updates,before);
    assert.equal((await recover(m,b)).status,403);
    assert.equal(await activeProfile(u),false);
  });
  await test('lost pending metadata reply never repeats the write or activates the profile',async()=>{
    const {u,b:inv}=await freshCandidate(45);
    assert.deepEqual(await activate(s,inv),{state:'activated'});
    const b={requestId:request(117),targetId:inv.targetId,requestedRole:'admin'};
    const before=updates;behavior='metadata_lost';
    await code(()=>prepareRole(m,b),'ACTIVATION_RECONCILIATION_REQUIRED');behavior='normal';
    assert.equal(await activeProfile(u),false);
    assert.equal(updates,before+1);
    assert.deepEqual(await prepareRole(m,b),{state:'reconciliation_required'});
    assert.equal(updates,before+1);
    assert.equal((await user(u)).app_metadata.medicalcare_active,false);
  });
  await test('a new target session during provider activation blocks role finalization',async()=>{
    const {u,b:inv}=await freshCandidate(46);
    assert.deepEqual(await activate(s,inv),{state:'activated'});
    const b={requestId:request(118),targetId:inv.targetId,requestedRole:'admin'};
    assert.deepEqual(await prepareRole(m,b),{state:'role_staged_pending_signout'});
    behavior='activation_session';
    await code(()=>roleActivate(m,b),'ACTIVATION_RECONCILIATION_REQUIRED');behavior='normal';
    assert.equal(await activeProfile(u),false);
    const before=activationUpdates;
    assert.deepEqual(await roleActivate(m,b),{state:'reconciliation_required'});
    assert.equal(activationUpdates,before);
    const input={targetId:b.targetId,currentRole:'admin'};
    assert.deepEqual(await (await callRole(ROLE_REVIEW_PATH,m,input)).json(),{state:'awaiting_recovery_signout',requestId:b.requestId,previousRole:'therapist',requestedRole:'admin'});
    assert.equal((await recover(m,b)).status,403);
    const metadata=(await user(u)).app_metadata;
    const session=sid(230);
    await q('insert into auth.sessions(id,user_id) values($1,$2)',[session,u]);
    const now=Math.floor(Date.now()/1000);
    const claims={iss:issuer,aud:'authenticated',role:'authenticated',is_anonymous:false,sub:u,session_id:session,exp:now+900,iat:now,amr:[{method:'password',timestamp:now}],app_metadata:metadata};
    const token='Bearer '+enc({alg:'HS256'})+'.'+enc(claims)+'.synthetic';
    allowed.set(token,{id:u,is_anonymous:false,email_confirmed_at:'2026-01-01',app_metadata:metadata});
    assert.deepEqual(await (await callRole(ROLE_SIGNOUT_PATH,token,{},recoveryHttp)).json(),{state:'role_signout_verified'});
    assert.equal((await recover(m,b)).status,403);
    await q('delete from auth.sessions where user_id=$1',[u]);
    assert.deepEqual(await (await callRole(ROLE_REVIEW_PATH,m,input)).json(),{state:'ready_for_recovery',requestId:b.requestId,previousRole:'therapist',requestedRole:'admin'});
    await q('update auth.users set raw_app_meta_data=$1 where id=$2',[{...metadata,medicalcare_active:false},u]);
    assert.equal((await recover(m,b)).status,403);
    await q('update auth.users set raw_app_meta_data=$1 where id=$2',[metadata,u]);
    assert.deepEqual(await (await recover(m,b)).json(),{state:'role_activated'});
    assert.equal(activationUpdates,before);
    await q('insert into auth.sessions(id,user_id) values($1,$2)',[session,u]);
    assert.equal((await callRole(ROLE_SIGNOUT_PATH,token,{},recoveryHttp)).status,403);
  });
  await test('recovery never changes a completed normal activation or its audit record',async()=>{
    const {u,b:inv}=await freshCandidate(49);
    await activate(s,inv);
    const b={requestId:request(121),targetId:inv.targetId,requestedRole:'system_admin'};
    await prepareRole(m,b);
    assert.deepEqual(await roleActivate(m,b),{state:'role_activated'});
    const before=activationUpdates;
    const history=await rows('select * from medicalcare_private.account_change_requests where request_id=$1',[b.requestId]);
    assert.equal(history[0].recovery_completed_at,null);
    assert.deepEqual(await (await recover(m,b)).json(),{state:'already_role_changed'});
    assert.deepEqual(await rows('select * from medicalcare_private.account_change_requests where request_id=$1',[b.requestId]),history);
    assert.equal(await activeProfile(u),true);
    assert.equal(activationUpdates,before);
  });
  console.log(`${count} synthetic invitation-dispatch, readiness and finalization assertions passed.`);
} finally {await db.close();}
