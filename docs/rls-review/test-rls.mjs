import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const db = new PGlite(); // Always an ephemeral local DB; no network or credentials.
const file = name => readFile(new URL(name, import.meta.url), 'utf8');
const A = '100000001', B = '100000002', C = '100000003', D = '100000004', M = '100000005', S = '100000006';
const ids = new Map([A,B,C,D,M,S].map((id,i)=>[id, {uid:`00000000-0000-4000-8000-00000000000${i+1}`,sid:`00000000-0000-4000-9000-00000000000${i+1}`} ]));
const roleFor = id => id===M?'admin':id===S?'system_admin':'therapist';
const metadata = (id, role='therapist', active=true) => ({medicalcare_therapist_id:id,medicalcare_role:role,medicalcare_active:active});
const query = async (sql, args=[]) => db.query(sql,args);
const rows = async (sql, args=[]) => (await query(sql,args)).rows;
const asRole = async (role, id, options={}) => {
  await db.exec('reset role');
  const identity = ids.get(id);
  const claims = id ? {sub: identity.uid,session_id:identity.sid,app_metadata:metadata(id,roleFor(id)),...options} : options;
  await query("select set_config('request.jwt.claims',$1,false)",[JSON.stringify(claims)]);
  await db.exec(`set role ${role}`);
};
const root = async () => { await db.exec('reset role'); };
let count = 0;
async function test(name, fn) {
  await fn();
  count++;
  console.log(`PASS ${name}`);
}
const denied = (sql,args=[]) => assert.rejects(query(sql,args), e=>e.code==='42501');
const patient = (id,owner,shared=[]) => ({idNumber:id,therapistId:owner,allowedTherapists:shared,note:'synthetic'});
const insertPatient = (id,owner,shared=[]) => query('insert into public.mc_patients(id_number,therapist_id,allowed_therapists,data) values($1,$2,$3,$4) returning id_number',[id,owner,shared,patient(id,owner,shared)]);
const patientIds = async () => (await rows('select id_number from public.mc_patients order by id_number')).map(x=>x.id_number);
const profileIds = async () => (await rows('select national_id from public.profiles order by national_id')).map(x=>x.national_id);
const intakeIds = async () => (await rows('select id::text from public.mc_intakes order by id')).map(x=>x.id);
const IA='00000000-0000-4000-a000-000000000001', IB='00000000-0000-4000-a000-000000000002', IS='00000000-0000-4000-a000-000000000003', IN='00000000-0000-4000-a000-000000000004';
try {
  await db.exec(await file('fixture.sql'));
  const proposal = await file('proposed-policy.sql');
  const accessPreflight = await file('preflight-access-read-only.sql');
  await test('read-only preflight detects legacy browser grants despite enabled RLS',async()=>{
    const [r]=await rows(accessPreflight);
    assert.equal(r.target_table_count,3);
    assert.ok(r.table_checks.every(t=>t.rls_enabled&&t.anon_grant&&t.anon_or_public_policies>0));
    assert.equal(r.anon_password_read,true);
    assert.equal(r.authenticated_password_read,true);
    assert.equal(r.legacy_rpc_browser_execute,true);
    assert.equal(r.auth_link_column,false);
    assert.equal(r.private_schema,false);
    assert.equal(r.auth_accounts,0);
  });
  await test('candidate refuses use without an explicit synthetic marker', async()=>{
    await assert.rejects(db.exec(proposal),/synthetic review environment required/);
    await db.exec('rollback');
  });
  await db.exec("set medicalcare.review_synthetic='1'");
  await db.exec('create policy extra_unknown on public.mc_patients for select to authenticated using(true)');
  await test('unexpected permissive policy rolls back candidate atomically', async()=>{
    await assert.rejects(db.exec(proposal),/unexpected policies/);
    await db.exec('rollback');
    assert.equal((await rows("select count(*)::int as n from pg_policies where policyname='Allow all for anon'"))[0].n,1);
    assert.equal((await rows("select count(*)::int as n from information_schema.columns where table_name='profiles' and column_name='auth_user_id'"))[0].n,0);
  });
  await db.exec('drop policy extra_unknown on public.mc_patients');
  await insertPatient('unassigned-with-share',null,[B]);
  await test('pre-existing unassigned share prevents policy rollout without data loss',async()=>{
    await assert.rejects(db.exec(proposal),/ownerless records with sharing require trusted review/);
    await db.exec('rollback');
    assert.equal((await rows("select count(*)::int as n from public.mc_patients where id_number='unassigned-with-share'"))[0].n,1);
  });
  await db.exec("delete from public.mc_patients where id_number='unassigned-with-share'");
  await db.exec(proposal);
  await test('read-only preflight confirms removal of legacy grants but does not imply provisioned Auth',async()=>{
    const [r]=await rows(accessPreflight);
    assert.equal(r.target_table_count,3);
    assert.ok(r.table_checks.every(t=>t.rls_enabled&&!t.anon_grant&&t.anon_or_public_policies===0));
    assert.equal(r.anon_password_read,false);
    assert.equal(r.authenticated_password_read,false);
    assert.equal(r.legacy_rpc_browser_execute,false);
    assert.equal(r.auth_link_column,true);
    assert.equal(r.private_schema,true);
    assert.equal(r.auth_accounts,0);
  });
  await test('existing Intake timestamp trigger has a fixed trusted search path',async()=>{
    const [fn]=await rows("select proconfig, has_function_privilege('anon',oid,'EXECUTE') as anon_exec, has_function_privilege('authenticated',oid,'EXECUTE') as authenticated_exec from pg_proc where oid='public.set_mc_intakes_updated_at()'::regprocedure");
    assert.deepEqual(fn.proconfig,['search_path=pg_catalog']);
    assert.equal(fn.anon_exec,false);
    assert.equal(fn.authenticated_exec,false);
  });
  for (const [id,identity] of ids) {
    const role=roleFor(id);
    await query('insert into auth.users(id,raw_app_meta_data,email_confirmed_at,is_anonymous) values($1,$2,now(),false)',[identity.uid,metadata(id,role)]);
    await query('insert into auth.sessions(id,user_id) values($1,$2)',[identity.sid,identity.uid]);
    // D is inactive; C is deliberately unlinked. No real patient identifiers.
    await query('insert into public.profiles(national_id,role,active,full_name,password,auth_user_id) values($1,$2,$3,$4,$5,$6)',[id,role,id!==D,'Synthetic','fixture-only',id===C?null:identity.uid]);
  }
  await insertPatient('a-private',A); await insertPatient('b-private',B); await insertPatient('shared',A,[B]);
  await insertPatient('unassigned-null',null); await insertPatient('unassigned-unknown','199999999');
  for (const [id,patientId,owner] of [[IA,'a-private',A],[IB,'b-private',B],[IS,'shared',B]]) {
    await query('insert into public.mc_intakes(id,patient_id,therapist_id) values($1,$2,$3)',[id,patientId,owner]);
  }
  await asRole('anon');
  for (const table of ['profiles','mc_patients','mc_intakes']) {
    await test(`anon cannot read ${table}`,()=>denied(`select * from public.${table}`));
    await test(`anon cannot delete ${table}`,()=>denied(`delete from public.${table}`));
  }
  await test('anon cannot insert a patient',()=>assert.rejects(insertPatient('anon',A),e=>e.code==='42501'));
  await test('anon cannot update patients',()=>denied('update public.mc_patients set data=data'));
  await test('anon cannot create profile',()=>denied("insert into public.profiles(national_id) values('100000009')"));
  await test('anon cannot update profile',()=>denied("update public.profiles set active=true"));
  await test('anon cannot create intake',()=>denied("insert into public.mc_intakes(id,patient_id,therapist_id) values(gen_random_uuid(),'a-private','100000001')"));
  await test('anon cannot update intake',()=>denied("update public.mc_intakes set status='forged'"));
  await test('anon cannot invoke private membership helper',()=>denied('select * from medicalcare_private.actor()'));
  await test('anon cannot call legacy RPC',()=>denied("select public.verify_therapist_login('fixture','fixture')"));
  await asRole('authenticated',A);
  await test('A sees own patient and explicitly shared owned row only',async()=>assert.deepEqual(await patientIds(),['a-private','shared']));
  await test('A can read own profile only',async()=>assert.deepEqual(await profileIds(),[A]));
  await test('A cannot read legacy password even with column grant previously present',()=>denied('select password from public.profiles'));
  await test('A cannot elevate own role',()=>denied("update public.profiles set role='admin'"));
  await test('A cannot create a self-approved profile',()=>denied("insert into public.profiles(national_id,role) values('100000009','admin')"));
  await test('A cannot delete profiles',()=>denied('delete from public.profiles'));
  await test('A cannot use legacy login RPC',()=>denied("select public.verify_therapist_login('fixture','fixture')"));
  await test('A can insert own patient',async()=>assert.equal((await insertPatient('a-new',A)).rows[0].id_number,'a-new'));
  await test('A cannot insert a patient owned by B',()=>assert.rejects(insertPatient('bad-owner',B),e=>e.code==='42501'));
  await test('A cannot grant access during creation',()=>assert.rejects(insertPatient('bad-sharing',A,[B]),e=>e.code==='42501'));
  await test('A cannot overwrite B private patient',async()=>assert.equal((await rows("update public.mc_patients set updated_at=now() where id_number='b-private' returning id_number")).length,0));
  await test('A cannot delete B patient',async()=>assert.equal((await rows("delete from public.mc_patients where id_number='b-private' returning id_number")).length,0));
  await test('A can update own patient',async()=>assert.equal((await rows("update public.mc_patients set data=data||'{\"note\":\"edited\"}'::jsonb where id_number='a-private' returning id_number")).length,1));
  await test('A cannot reassign own patient',()=>denied("update public.mc_patients set therapist_id=$1,data=jsonb_set(data,'{therapistId}',to_jsonb($1::text)) where id_number='a-private'",[B]));
  await test('A cannot forge owner inside JSON',()=>denied("update public.mc_patients set data=jsonb_set(data,'{therapistId}',to_jsonb($1::text)) where id_number='a-private'",[B]));
  await test('A cannot rename patient identity',()=>denied("update public.mc_patients set id_number='renamed',data=jsonb_set(data,'{idNumber}','\"renamed\"') where id_number='a-private'"));
  await test('A cannot add sharing despite ownership',()=>denied("update public.mc_patients set allowed_therapists=$1,data=jsonb_set(data,'{allowedTherapists}',to_jsonb($1::text[])) where id_number='a-private'",[[B]]));
  await test('A sees own intake only',async()=>assert.deepEqual(await intakeIds(),[IA]));
  await test('A cannot attach intake to B inaccessible patient',()=>denied('insert into public.mc_intakes(id,patient_id,therapist_id) values($1,$2,$3)',[IN,'b-private',A]));
  await test('A can create own intake for own patient',async()=>assert.equal((await rows('insert into public.mc_intakes(id,patient_id,therapist_id) values($1,$2,$3) returning id',[IN,'a-new',A])).length,1));
  await test('A cannot reassign intake identity',()=>denied('update public.mc_intakes set patient_id=$1 where id=$2',['a-private',IN]));
  await test('A can update own intake',async()=>assert.equal((await rows("update public.mc_intakes set status='complete' where id=$1 returning id",[IN])).length,1));
  await test('Intake timestamp trigger still runs for authorized therapist updates',async()=>{
    const [updated]=await rows("update public.mc_intakes set updated_at='2000-01-01T00:00:00Z' where id=$1 returning updated_at > '2000-01-01T00:00:00Z'::timestamptz as timestamp_updated",[IN]);
    assert.equal(updated.timestamp_updated,true);
  });
  await test('A cannot delete intake via browser',()=>denied('delete from public.mc_intakes where id=$1',[IN]));
  await test('A can delete own patient when no intake is linked',async()=>{await insertPatient('a-delete-test',A);assert.equal((await rows("delete from public.mc_patients where id_number='a-delete-test' returning id_number")).length,1);});
  await test('A cannot truncate patients',()=>denied('truncate public.mc_patients'));
  await asRole('authenticated',B);
  await test('B sees own and shared patient, not A private data',async()=>assert.deepEqual(await patientIds(),['b-private','shared']));
  await test('B sees own profile only',async()=>assert.deepEqual(await profileIds(),[B]));
  await test('B sees own and assigned intake only',async()=>assert.deepEqual(await intakeIds(),[IB,IS]));
  await test('B can edit a shared clinical record',async()=>assert.equal((await rows("update public.mc_patients set data=data||'{\"note\":\"shared edit\"}'::jsonb where id_number='shared' returning id_number")).length,1));
  await test('B cannot delete shared patient',async()=>assert.equal((await rows("delete from public.mc_patients where id_number='shared' returning id_number")).length,0));
  await test('B cannot rewrite shared ACL',()=>denied("update public.mc_patients set allowed_therapists=$1,data=jsonb_set(data,'{allowedTherapists}',to_jsonb($1::text[])) where id_number='shared'",[[B,C]]));
  await test('B cannot forge ACL inside JSON alone',()=>denied("update public.mc_patients set data=jsonb_set(data,'{allowedTherapists}',to_jsonb($1::text[])) where id_number='shared'",[[B,C]]));
  await test('B cannot edit A private intake',async()=>assert.equal((await rows("update public.mc_intakes set status='forged' where id=$1 returning id",[IA])).length,0));
  await test('B cannot create intake on behalf of A',()=>denied('insert into public.mc_intakes(id,patient_id,therapist_id) values(gen_random_uuid(),$1,$2)',['shared',A]));
  await asRole('authenticated',M);
  await test('verified admin retains existing patient visibility',async()=>assert.deepEqual(await patientIds(),['a-new','a-private','b-private','shared','unassigned-null','unassigned-unknown']));
  await test('verified admin retains profile directory without passwords',async()=>assert.deepEqual(await profileIds(),[A,B,C,D,M,S]));
  await test('admin cannot read legacy passwords',()=>denied('select password from public.profiles'));
  await test('admin cannot change roles directly in browser',()=>denied("update public.profiles set role='admin'"));
  await test('admin cannot share a record without an owner',()=>denied("update public.mc_patients set allowed_therapists=$1,data=jsonb_set(data,'{allowedTherapists}',to_jsonb($1::text[])) where id_number='unassigned-null'",[[B]]));
  await test('admin cannot share a record with an unknown owner',()=>denied("update public.mc_patients set allowed_therapists=$1,data=jsonb_set(data,'{allowedTherapists}',to_jsonb($1::text[])) where id_number='unassigned-unknown'",[[B]]));
  await test('unassigned legacy rows remain intact for review',async()=>assert.equal((await rows("select id_number from public.mc_patients where id_number like 'unassigned-%'")).length,2));
  await test('admin cannot transfer a patient owner from the browser',()=>denied("update public.mc_patients set therapist_id=$1,data=jsonb_set(data,'{therapistId}',to_jsonb($1::text)) where id_number='a-private'",[B]));
  await test('admin can explicitly share a patient',async()=>assert.equal((await rows("update public.mc_patients set allowed_therapists=$1,data=jsonb_set(data,'{allowedTherapists}',to_jsonb($1::text[])) where id_number='a-private' returning id_number",[[B]])).length,1));
  await asRole('authenticated',B);
  await test('new administrator-approved share grants only intended access',async()=>assert.deepEqual(await patientIds(),['a-private','b-private','shared']));
  await asRole('authenticated',M);
  await test('admin can remove newly granted share',async()=>assert.equal((await rows("update public.mc_patients set allowed_therapists='{}',data=jsonb_set(data,'{allowedTherapists}','[]') where id_number='a-private' returning id_number")).length,1));
  await test('admin can revoke explicit sharing',async()=>assert.equal((await rows("update public.mc_patients set allowed_therapists='{}',data=jsonb_set(data,'{allowedTherapists}','[]') where id_number='shared' returning id_number")).length,1));
  await asRole('authenticated',B);
  await test('revocation immediately removes B patient and associated intake visibility',async()=>{assert.deepEqual(await patientIds(),['b-private']);assert.deepEqual(await intakeIds(),[IB]);});
  await test('stale queued shared write cannot recreate permission',async()=>assert.equal((await rows("update public.mc_patients set updated_at=now() where id_number='shared' returning id_number")).length,0));
  for (const [label,id,overrides] of [['unlinked',C,{}],['inactive',D,{}],['forged user_metadata',A,{app_metadata:{},user_metadata:metadata(M,'admin')}],['mismatched signed role',A,{app_metadata:metadata(A,'admin')}],['missing session',A,{session_id:null}],['missing subject',null,{}]]) {
    await asRole('authenticated',id,overrides);
    await test(`${label} identity sees no clinical data or profile`,async()=>{assert.deepEqual(await patientIds(),[]);assert.deepEqual(await intakeIds(),[]);assert.deepEqual(await profileIds(),[]);});
  }
  await root(); await query('update auth.sessions set not_after=now()-interval \'1 day\' where id=$1',[ids.get(A).sid]);
  await asRole('authenticated',A);
  await test('expired session is denied',async()=>assert.deepEqual(await patientIds(),[]));
  await root(); await query('update auth.sessions set not_after=null where id=$1',[ids.get(A).sid]);
  await query('update public.profiles set active=false where national_id=$1',[A]);
  await asRole('authenticated',A);
  await test('deactivated membership is denied on already issued token',async()=>assert.deepEqual(await patientIds(),[]));
  await root(); await query('update public.profiles set active=true where national_id=$1',[A]);
  await query('update auth.users set raw_app_meta_data=$1 where id=$2',[metadata(A,"therapist",false),ids.get(A).uid]);
  await asRole('authenticated',A);
  await test('server-side membership changes invalidate stale JWT permissions',async()=>assert.deepEqual(await patientIds(),[]));
  await root(); await query('update auth.users set raw_app_meta_data=$1 where id=$2',[metadata(A),ids.get(A).uid]);
  await query('update auth.users set is_anonymous=true where id=$1',[ids.get(A).uid]);
  await asRole('authenticated',A);
  await test('anonymous Auth account is denied',async()=>assert.deepEqual(await patientIds(),[]));
  await root(); await query('update auth.users set is_anonymous=false,banned_until=now()+interval \'1 day\' where id=$1',[ids.get(A).uid]);
  await asRole('authenticated',A);
  await test('banned account is denied even with old token',async()=>assert.deepEqual(await patientIds(),[]));
  await root(); await query('update auth.users set banned_until=null where id=$1',[ids.get(A).uid]);
  await query('delete from auth.sessions where id=$1',[ids.get(A).sid]);
  await asRole('authenticated',A);
  await test('revoked session cannot access data',async()=>assert.deepEqual(await patientIds(),[]));
  await root();
  // Deliberately corrupt synthetic legacy ownership/sharing to model accidental
  // assignment to an operational administrator. RLS must still deny access.
  await insertPatient('system-admin-owned',S);
  await insertPatient('system-admin-shared',B,[S]);
  const systemIntake = '00000000-0000-4000-a000-000000000009';
  await query('insert into public.mc_intakes(id,patient_id,therapist_id) values($1,$2,$3)',[systemIntake,'system-admin-owned',S]);
  await asRole('authenticated',S);
  await test('system administrator can read the profile directory',async()=>assert.deepEqual(await profileIds(),[A,B,C,D,M,S]));
  await test('system administrator cannot read legacy passwords',()=>denied('select password from public.profiles'));
  await test('system administrator cannot elevate own clinical role',()=>denied("update public.profiles set role='admin'"));
  await test('system administrator sees no patient even with accidental owner or share assignment',async()=>assert.deepEqual(await patientIds(),[]));
  await test('system administrator cannot create a clinical patient',()=>assert.rejects(insertPatient('system-admin-new',S),e=>e.code==='42501'));
  await test('system administrator cannot edit clinical patient',async()=>assert.equal((await rows("update public.mc_patients set updated_at=now() where id_number='system-admin-owned' returning id_number")).length,0));
  await test('system administrator cannot delete clinical patient',async()=>assert.equal((await rows("delete from public.mc_patients where id_number='system-admin-owned' returning id_number")).length,0));
  await test('system administrator sees no intake even if accidentally assigned',async()=>assert.deepEqual(await intakeIds(),[]));
  await test('system administrator cannot create clinical intake',()=>denied("insert into public.mc_intakes(id,patient_id,therapist_id) values(gen_random_uuid(),$1,$2)",['system-admin-owned',S]));
  await test('system administrator cannot modify clinical intake',async()=>assert.equal((await rows("update public.mc_intakes set status='forged' where id=$1 returning id",[systemIntake])).length,0));
  await test('system administrator cannot delete clinical intake',()=>denied('delete from public.mc_intakes where id=$1',[systemIntake]));
  await root();
  await test('denied operations did not change B private clinical record',async()=>assert.equal((await rows("select data->>'note' as note from public.mc_patients where id_number='b-private'"))[0].note,'synthetic'));
  console.log(`\n${count} synthetic PostgreSQL assertions passed.`);
} finally { await db.close(); }
