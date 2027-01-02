import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const db=new PGlite();
const file=name=>readFile(new URL(name,import.meta.url),'utf8');
const A='100000001',M='100000002',S='100000003',N='100000004',O='100000005',U='100000006';
const I='100000007',J='100000008',L='100000009';
const roles={[A]:'therapist',[M]:'admin',[S]:'system_admin',[N]:'admin',[O]:'system_admin',[U]:'therapist'};
const uid=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const sid=n=>`00000000-0000-4000-9000-${String(n).padStart(12,'0')}`;
const request=n=>`00000000-0000-4000-a000-${String(n).padStart(12,'0')}`;
const ids=new Map(Object.keys(roles).map((id,i)=>[id,{uid:uid(i+1),sid:sid(i+1)}]));
const meta=(id,role=roles[id],active=true,req)=>({medicalcare_therapist_id:id,medicalcare_role:role,medicalcare_active:active,...(req?{medicalcare_request_id:request(req)}:{})});
const q=(sql,args=[])=>db.query(sql,args);
const rows=async(sql,args=[]) => (await q(sql,args)).rows;
const root=()=>db.exec('reset role');
const as=async(role,id,extra={})=>{
  await root();
  const identity=ids.get(id);
  await q("select set_config('request.jwt.claims',$1,false)",[JSON.stringify(id?{sub:identity.uid,session_id:identity.sid,app_metadata:meta(id),...extra}:extra)]);
  await db.exec(`set role ${role}`);
};
const call=async(fn,args)=>(await rows(`select medicalcare_private.${fn}(${args.map((_,i)=>'$'+(i+1)).join(',')}) as status`,args))[0].status;
const reserve=(n,id,role)=>call('reserve_account_invitation',[request(n),id,role]);
const link=(n,target,name='Synthetic Invite')=>call('link_invited_account',[request(n),target,name]);
const stage=(n,id,next,expected=roles[id])=>call('stage_account_role_change',[request(n),ids.get(id).uid,expected,next]);
const prepare=n=>call('prepare_account_role_change',[request(n)]);
const denied=fn=>assert.rejects(fn,e=>e.code==='42501');
const patients=()=>rows('select id_number from public.mc_patients order by id_number');
const profile=id=>rows('select national_id,role,active,auth_user_id,password from public.profiles where national_id=$1',[id]);
const requests=()=>rows('select request_id,actor_uid,action,national_id,target_uid,previous_role,requested_role,state from medicalcare_private.account_change_requests order by request_id');
let count=0;
const test=async(name,fn)=>{await fn();count++;console.log('PASS '+name);};
try {
  await db.exec(await file('fixture.sql'));
  // The shared local fixture predates this review; emulate the Auth email field.
  await db.exec('alter table auth.users add column email text');
  await db.exec("set medicalcare.review_synthetic='1'");
  await db.exec(await file('proposed-policy.sql'));
  await db.exec(await file('proposed-account-deactivation.sql'));
  const proposal=await file('proposed-account-changes.sql');
  await db.exec('reset medicalcare.review_synthetic');
  await test('requires synthetic marker',async()=>{await assert.rejects(db.exec(proposal),/synthetic review environment required/);await db.exec('rollback');});
  await db.exec("set medicalcare.review_synthetic='1'");
  await db.exec(proposal);
  for(const [id,x] of ids){
    await q('insert into auth.users(id,raw_app_meta_data,email_confirmed_at,is_anonymous,email) values($1,$2,now(),false,$3)',[x.uid,meta(id),`fixture-${id}@example.invalid`]);
    await q('insert into auth.sessions(id,user_id) values($1,$2)',[x.sid,x.uid]);
    await q('insert into public.profiles(national_id,role,active,full_name,auth_user_id) values($1,$2,true,$3,$4)',[id,roles[id],'Synthetic',id===U?null:x.uid]);
  }
  await q('insert into public.mc_patients(id_number,data,therapist_id,allowed_therapists) values($1,$2,$3,$4)',
    ['fixture-patient',{idNumber:'fixture-patient',therapistId:A,allowedTherapists:[O,L]},A,[O,L]]);
  await q('insert into public.mc_intakes(id,patient_id,therapist_id) values(gen_random_uuid(),$1,$2)',['fixture-patient',A]);
  for(const [role,id] of [['anon',null],['authenticated',A],['authenticated',M],['authenticated',S]]){
    await as(role,id);
    await test(`${role} ${id??'anonymous'} cannot directly reserve invitation`,()=>denied(()=>reserve(1,I,'therapist')));
    await test(`${role} ${id??'anonymous'} cannot directly stage role`,()=>denied(()=>stage(2,A,'admin')));
  }
  await as('medicalcare_account_operator',null);
  await test('operator without verified caller denied',()=>denied(()=>reserve(3,I,'therapist')));
  await as('medicalcare_account_operator',A);
  await test('therapist cannot invite or change roles',async()=>{await denied(()=>reserve(4,I,'therapist'));await denied(()=>stage(5,N,'therapist'));});
  await as('medicalcare_account_operator',S);
  await test('operational admin cannot invite privileged user',async()=>{await denied(()=>reserve(6,I,'admin'));await denied(()=>reserve(7,I,'system_admin'));});
  await test('operational admin cannot elevate own or another role',async()=>{await denied(()=>stage(8,S,'admin'));await denied(()=>stage(9,A,'admin'));});
  await test('legacy unlinked identity cannot be automatically adopted',()=>denied(()=>reserve(10,U,'therapist')));
  await test('existing clinical references block recycled identity',()=>denied(()=>reserve(11,L,'therapist')));
  await test('operational admin reserves ordinary invitation',async()=>assert.equal(await reserve(12,I,'therapist'),'reserved'));
  await test('exact retry does not duplicate reservation',async()=>assert.equal(await reserve(12,I,'therapist'),'reserved'));
  await test('duplicate identity and conflicting idempotency key denied',async()=>{await denied(()=>reserve(13,I,'therapist'));await denied(()=>reserve(12,J,'therapist'));});
  await test('operator cannot read private request table',()=>denied(requests));
  await test('cannot link an unrelated existing Auth account',()=>denied(()=>link(12,ids.get(U).uid)));
  await root();
  await test('reservation alone created no user profile',async()=>assert.deepEqual(await profile(I),[]));
  // Simulate trusted Auth invite + metadata response, never call provider.
  const invited=uid(7);
  await q('insert into auth.users(id,raw_app_meta_data,is_anonymous,email) values($1,$2,false,$3)',[invited,meta(I,'therapist',false,99),'invited@example.invalid']);
  await as('medicalcare_account_operator',S);
  await test('wrong invitation correlation rejected',()=>denied(()=>link(12,invited)));
  await root();
  await q('update auth.users set raw_app_meta_data=$1 where id=$2',[meta(I,'therapist',true,12),invited]);
  await as('medicalcare_account_operator',S);
  await test('active Auth metadata cannot be bound',()=>denied(()=>link(12,invited)));
  await root();
  await q('update auth.users set raw_app_meta_data=$1 where id=$2',[meta(I,'therapist',false,12),invited]);
  await as('medicalcare_account_operator',M);
  await test('another administrator cannot take over invitation request',()=>denied(()=>link(12,invited)));
  await root();
  await q("update public.profiles set email='invited@example.invalid' where national_id=$1",[A]);
  await as('medicalcare_account_operator',S);
  await test('existing directory email is not silently linked',()=>denied(()=>link(12,invited)));
  await root();
  await q('update public.profiles set email=null where national_id=$1',[A]);
  await as('medicalcare_account_operator',S);
  await test('correct provider correlation creates inactive profile only',async()=>assert.equal(await link(12,invited),'linked_inactive'));
  await test('link retry does not duplicate profile',async()=>assert.equal(await link(12,invited),'linked_inactive'));
  await root();
  await test('linked account inactive with no legacy password',async()=>assert.deepEqual(await profile(I),[{national_id:I,role:'therapist',active:false,auth_user_id:invited,password:null}]));
  await q('update auth.users set email_confirmed_at=now() where id=$1',[invited]);
  await q('insert into auth.sessions(id,user_id) values($1,$2)',[sid(7),invited]);
  ids.set(I,{uid:invited,sid:sid(7)});
  await as('authenticated',I,{app_metadata:meta(I,'therapist',true,12)});
  await test('confirmed invite with forged active claim remains blocked',async()=>{
    assert.deepEqual(await patients(),[]);
    assert.deepEqual(await rows('select national_id from public.profiles'),[]);
  });
  await as('medicalcare_account_operator',M);
  await test('clinical admin can reserve admin invitation',async()=>assert.equal(await reserve(14,J,'admin'),'reserved'));
  await test('clinical admin cannot change own role',()=>denied(()=>stage(15,M,'therapist')));
  await test('clinical access cannot be granted to legacy referenced system admin without review',()=>denied(()=>stage(16,O,'therapist')));
  await test('role stale expectation denied',()=>denied(()=>stage(17,A,'system_admin','admin')));
  await test('stage another clinical admin role change and freeze them',async()=>assert.equal(await stage(18,N,'therapist'),'role_staged'));
  await test('role request exact replay is safe',async()=>assert.equal(await stage(18,N,'therapist'),'role_staged'));
  await test('prepare cannot run before Auth change',()=>denied(()=>prepare(18)));
  await as('authenticated',N);
  await test('old clinical admin token no longer sees patients',async()=>assert.deepEqual(await patients(),[]));
  await root();
  await test('staging keeps original role but makes it inactive',async()=>{
    const [p]=await profile(N);assert.equal(p.role,'admin');assert.equal(p.active,false);
  });
  await q('update auth.users set raw_app_meta_data=$1 where id=$2',[meta(N,'therapist',false,18),ids.get(N).uid]);
  await as('medicalcare_account_operator',M);
  await test('old sessions block role preparation',()=>denied(()=>prepare(18)));
  await root();
  await q('delete from auth.sessions where user_id=$1',[ids.get(N).uid]);
  await q('update auth.users set raw_app_meta_data=$1 where id=$2',[meta(N,'therapist',false,99),ids.get(N).uid]);
  await as('medicalcare_account_operator',M);
  await test('wrong role-change request correlation denied even after session revocation',()=>denied(()=>prepare(18)));
  await root();
  await q('update auth.users set raw_app_meta_data=$1 where id=$2',[meta(N,'therapist',false,18),ids.get(N).uid]);
  await as('medicalcare_account_operator',M);
  await test('verified Auth transition prepares inactive role',async()=>assert.equal(await prepare(18),'role_prepared_inactive'));
  await test('preparation retry safe',async()=>assert.equal(await prepare(18),'role_prepared_inactive'));
  await root();
  await test('role updated but no access activated',async()=>{
    const [p]=await profile(N);assert.equal(p.role,'therapist');assert.equal(p.active,false);
  });
  await db.exec("create function medicalcare_private.synthetic_request_failure() returns trigger language plpgsql as $$ begin raise exception 'Synthetic request failure'; end $$; create trigger synthetic_request_failure before insert on medicalcare_private.account_change_requests for each row execute function medicalcare_private.synthetic_request_failure()");
  await as('medicalcare_account_operator',M);
  await test('request recording failure rolls back profile freeze',()=>assert.rejects(stage(19,A,'system_admin'),/Synthetic request failure/));
  await root();
  await test('failed request leaves original active role',async()=>{
    const [p]=await profile(A);assert.equal(p.role,'therapist');assert.equal(p.active,true);
  });
  await db.exec('drop trigger synthetic_request_failure on medicalcare_private.account_change_requests; drop function medicalcare_private.synthetic_request_failure()');
  await test('request state records progress without passwords or clinical content',async()=>{
    const result=await requests();
    assert.deepEqual(result.map(r=>[r.request_id,r.state]),[[request(12),'linked_inactive'],[request(14),'reserved'],[request(18),'role_prepared_inactive']]);
    assert.equal((await rows("select count(*)::int n from public.profiles where role='admin' and active=true"))[0].n,1);
    assert.equal((await patients()).length,1);
    assert.equal((await rows('select count(*)::int n from public.mc_intakes'))[0].n,1);
  });
  console.log(`${count} synthetic account-change assertions passed.`);
} finally {await db.close();}
