import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const db = new PGlite(); // disposable, no live database or credentials
const file = name => readFile(new URL(name, import.meta.url), 'utf8');
const A='100000001', B='100000002', M='100000003', S='100000004', N='100000005', U='100000006';
const roles = {[A]:'therapist',[B]:'therapist',[M]:'admin',[S]:'system_admin',[N]:'admin',[U]:'therapist'};
const ids = new Map(Object.keys(roles).map((id,i)=>[id,{uid:`00000000-0000-4000-8000-00000000000${i+1}`,sid:`00000000-0000-4000-9000-00000000000${i+1}`}]));
const q = (sql,args=[])=>db.query(sql,args);
const rows = async (sql,args=[]) => (await q(sql,args)).rows;
const root=()=>db.exec('reset role');
const metadata=id=>({medicalcare_therapist_id:id,medicalcare_role:roles[id],medicalcare_active:true});
const as=async(role,id,extra={})=>{
  await root();
  const identity=ids.get(id);
  await q("select set_config('request.jwt.claims',$1,false)",[JSON.stringify(id?{sub:identity.uid,session_id:identity.sid,app_metadata:metadata(id),...extra}:extra)]);
  await db.exec(`set role ${role}`);
};
const request = n=>`00000000-0000-4000-a000-${String(n).padStart(12,'0')}`;
const call=(n,id,expected=roles[id])=>q('select medicalcare_private.deactivate_account($1,$2,$3) as status',[request(n),ids.get(id).uid,expected]);
const denied=fn=>assert.rejects(fn,e=>e.code==='42501');
const status=async(...args)=>(await call(...args)).rows[0].status;
const patients=()=>rows('select id_number from public.mc_patients order by id_number');
const audit=()=>rows('select request_id,actor_uid,target_uid,target_role,action from medicalcare_private.account_admin_events order by request_id');
let count=0;
const test=async(name,fn)=>{await fn();count++;console.log('PASS '+name);};
try {
  await db.exec(await file('fixture.sql'));
  await db.exec("set medicalcare.review_synthetic='1'");
  await db.exec(await file('proposed-policy.sql'));
  const proposal=await file('proposed-account-deactivation.sql');
  await db.exec("reset medicalcare.review_synthetic");
  await test('requires explicit synthetic review flag',async()=>{
    await assert.rejects(db.exec(proposal),/synthetic review environment required/);
    await db.exec('rollback');
  });
  await db.exec("set medicalcare.review_synthetic='1'");
  await db.exec(proposal);
  for(const [id,identity] of ids){
    await q('insert into auth.users(id,raw_app_meta_data,email_confirmed_at,is_anonymous) values($1,$2,now(),false)',[identity.uid,metadata(id)]);
    await q('insert into auth.sessions(id,user_id) values($1,$2)',[identity.sid,identity.uid]);
    await q('insert into public.profiles(national_id,role,active,full_name,auth_user_id) values($1,$2,true,$3,$4)',[id,roles[id],'Synthetic',id===U?null:identity.uid]);
  }
  for(const id of [A,B]) {
    await q('insert into public.mc_patients(id_number,data,therapist_id) values($1,$2,$3)',[`fixture-${id}`,{idNumber:`fixture-${id}`,therapistId:id,allowedTherapists:[]},id]);
    await q('insert into public.mc_intakes(id,patient_id,therapist_id) values(gen_random_uuid(),$1,$2)',[`fixture-${id}`,id]);
  }
  for(const [role,id] of [['anon',null],['authenticated',A],['authenticated',M],['authenticated',S]]){
    await as(role,id);
    await test(`${role} ${id??'anonymous'} cannot call operator function directly`,()=>denied(()=>call(1,B)));
    await test(`${role} ${id??'anonymous'} cannot read audit`,()=>denied(audit));
  }
  await as('medicalcare_account_operator',null);
  await test('trusted transport with no caller is denied',()=>denied(()=>call(2,B)));
  await as('medicalcare_account_operator',A);
  await test('verified therapist cannot deactivate accounts',()=>denied(()=>call(3,B)));
  await as('medicalcare_account_operator',S,{app_metadata:metadata(M)});
  await test('forged elevated claims do not grant permission',()=>denied(()=>call(4,M)));
  await as('medicalcare_account_operator',S);
  await test('operational admin cannot disable clinical admin',()=>denied(()=>call(5,M)));
  await test('operational admin cannot disable another administrator',()=>denied(()=>call(6,N)));
  await test('operational admin cannot disable self',()=>denied(()=>call(7,S)));
  await test('role expectation mismatch denied',()=>denied(()=>call(8,B,'admin')));
  await test('unlinked account denied',()=>denied(()=>call(9,U)));
  await test('operator has no direct profile update privilege',()=>denied(()=>q('update public.profiles set active=false')));
  await test('operator cannot read clinical data',()=>denied(patients));
  await test('operator cannot directly write audit',()=>denied(()=>q("insert into medicalcare_private.account_admin_events(request_id,actor_uid,target_uid,target_role,action) values(gen_random_uuid(),gen_random_uuid(),gen_random_uuid(),'therapist','deactivate')")));
  await root();
  await test('denied operations left profiles and audit unchanged',async()=>{
    assert.equal((await rows('select count(*)::int n from public.profiles where active=false'))[0].n,0);
    assert.deepEqual(await audit(),[]);
  });
  await as('authenticated',B);
  await test('therapist initially sees own clinical data',async()=>assert.equal((await patients()).length,1));
  await as('medicalcare_account_operator',S);
  await test('operational admin deactivates linked therapist',async()=>assert.equal(await status(10,B),'deactivated'));
  await test('repeated request is idempotent',async()=>assert.equal(await status(10,B),'already_applied'));
  await test('same request identifier cannot target another account',()=>denied(()=>call(10,A)));
  await test('different request cannot deactivate an already inactive account',()=>denied(()=>call(11,B)));
  await as('authenticated',B);
  await test('old JWT and active Auth session no longer expose patients',async()=>assert.deepEqual(await patients(),[]));
  await test('old JWT cannot read intakes or profiles',async()=>{
    assert.deepEqual(await rows('select id from public.mc_intakes'),[]);
    assert.deepEqual(await rows('select national_id from public.profiles'),[]);
  });
  await test('old JWT cannot write clinical data',async()=>assert.deepEqual(await rows("update public.mc_patients set updated_at=now() returning id_number"),[]));
  await as('medicalcare_account_operator',M);
  await test('clinical administrator cannot reuse another actor request',()=>denied(()=>call(10,B)));
  await test('clinical administrator can deactivate another clinical admin',async()=>assert.equal(await status(12,N),'deactivated'));
  await test('clinical administrator cannot deactivate self',()=>denied(()=>call(13,M)));
  await as('medicalcare_account_operator',N);
  await test('deactivated clinical admin with old JWT cannot deactivate anyone',()=>denied(()=>call(14,A)));
  await root();
  // Force an audit insertion failure. The profile update must roll back.
  await db.exec("create function medicalcare_private.synthetic_audit_failure() returns trigger language plpgsql as $$ begin raise exception 'Synthetic audit failure'; end $$; create trigger synthetic_audit_failure before insert on medicalcare_private.account_admin_events for each row execute function medicalcare_private.synthetic_audit_failure()");
  await as('medicalcare_account_operator',M);
  await test('audit failure aborts the entire deactivation',()=>assert.rejects(call(15,A),/Synthetic audit failure/));
  await root();
  await test('failed audit leaves account active',async()=>assert.equal((await rows('select active from public.profiles where national_id=$1',[A]))[0].active,true));
  await db.exec('drop trigger synthetic_audit_failure on medicalcare_private.account_admin_events; drop function medicalcare_private.synthetic_audit_failure()');
  await test('one eligible clinical admin remains',async()=>assert.equal((await rows("select count(*)::int n from public.profiles where role='admin' and active"))[0].n,1));
  await test('immutable audit records only successful operations',async()=>{
    const events=await audit();
    assert.equal(events.length,2);
    assert.deepEqual(events.map(e=>[e.request_id,e.actor_uid,e.target_uid,e.action]),[
      [request(10),ids.get(S).uid,ids.get(B).uid,'deactivate'],
      [request(12),ids.get(M).uid,ids.get(N).uid,'deactivate'],
    ]);
  });
  await test('neither patients, intakes, Auth accounts nor sessions were deleted',async()=>{
    assert.equal((await patients()).length,2);
    assert.equal((await rows('select count(*)::int n from public.mc_intakes'))[0].n,2);
    assert.equal((await rows('select count(*)::int n from auth.users'))[0].n,6);
    assert.equal((await rows('select count(*)::int n from auth.sessions'))[0].n,6);
  });
  console.log(`${count} synthetic account-deactivation assertions passed.`);
} finally {await db.close();}
