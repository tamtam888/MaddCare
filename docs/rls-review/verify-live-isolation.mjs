// Operator-only, post-migration test against an explicitly approved synthetic pilot.
// Never run in the browser; never commit passwords, keys or generated identities.
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { createClient } from '@supabase/supabase-js';

if (!process.argv.includes('--execute-synthetic')) {
  console.log('Dry run only. Requires a reviewed RLS migration, verified backup, explicit synthetic-project approval and secure operator credentials. No connection was made.');
  process.exit(0);
}
const { MEDICALCARE_TEST_URL: url, MEDICALCARE_TEST_PUBLISHABLE_KEY: publishable,
  MEDICALCARE_TEST_SERVICE_ROLE_KEY: serviceKey, MEDICALCARE_TEST_APPROVED_REF: ref, MEDICALCARE_TEST_BACKUP_VERIFIED: backupVerified } = process.env;
assert.ok(ref && /^[a-z0-9]{20}$/.test(ref) && url === `https://${ref}.supabase.co`, 'Explicit project reference does not match test URL');
assert.equal(backupVerified, ref, 'A verified backup of this exact synthetic project must be confirmed by the trusted operator');
assert.ok(publishable && serviceKey && publishable !== serviceKey, 'Operator credentials missing or invalid');
const options = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } };
const service = createClient(url,serviceKey,options), anon = createClient(url,publishable,options);
const created = { users: [], profiles: [], patients: [], intakes: [] };
const runId = randomUUID().replaceAll('-','');
let passed=0;
function check(result,label) { if(result.error) throw new Error(`${label} failed (${result.error.code || result.error.status || 'unknown'})`); return result.data; }
async function test(label,fn) { await fn(); passed++; console.log(`PASS ${label}`); }
function permissionDenied(result) { assert.equal(result.error?.code,'42501','Expected database permission denial, not a network or schema error'); }
function blocked(result) { if(result.error) permissionDenied(result); else assert.deepEqual(result.data,[],'Unexpected authorized operation'); }
const syntheticID = () => String(randomInt(900000000,999999999));
async function provision(role) {
  const id = syntheticID();
  // Do not reuse or overwrite an existing profile, even if it appears synthetic.
  const present=check(await service.from('profiles').select('national_id').eq('national_id',id).maybeSingle(),'fixture collision check');
  assert.equal(present,null,'Synthetic profile identifier collision');
  const email=`mc-review-${runId}-${role}-${created.users.length}@example.com`;
  const password=randomBytes(32).toString('base64url');
  const app_metadata={medicalcare_therapist_id:id,medicalcare_role:role,medicalcare_active:true};
  const {user}=check(await service.auth.admin.createUser({email,password,email_confirm:true,app_metadata}),'create synthetic Auth user');
  created.users.push(user.id);
  created.profiles.push({id,userId:user.id});
  check(await service.from('profiles').insert({national_id:id,full_name:'Synthetic review only',role,active:true,auth_user_id:user.id}),'create synthetic profile');
  const client=createClient(url,publishable,options);
  check(await client.auth.signInWithPassword({email,password}),'sign in synthetic user');
  return {id,client};
}
try {
  // Fail before account creation if the candidate schema and anonymous denial
  // are not in place. Read no profile/patient content and never query old passwords.
  check(await service.from('profiles').select('auth_user_id').limit(0),'secure mapping preflight');
  await test('anon profile access denied',async()=>permissionDenied(await anon.from('profiles').select('national_id').limit(0)));
  await test('anon patient access denied',async()=>permissionDenied(await anon.from('mc_patients').select('id_number').limit(0)));
  await test('anon intake access denied',async()=>permissionDenied(await anon.from('mc_intakes').select('id').limit(0)));
  const a=await provision('therapist'), b=await provision('therapist'), admin=await provision('admin'), systemAdmin=await provision('system_admin');
  const pid=`synthetic-review-${runId}`;
  const record={idNumber:pid,therapistId:a.id,allowedTherapists:[],note:'Synthetic review only'};
  await test('A can create an owned synthetic record',async()=>{
    // Record cleanup intent even if response is ambiguous; verify ownership before deletion.
    created.patients.push({id:pid,owner:a.id});
    const result=await a.client.from('mc_patients').insert({id_number:pid,therapist_id:a.id,allowed_therapists:[],data:record}).select('id_number').single();
    assert.equal(check(result,'own insert').id_number,pid);
  });
  const bpid=`synthetic-review-${runId}-b`;
  const brecord={idNumber:bpid,therapistId:b.id,allowedTherapists:[],note:'Synthetic B only'};
  await test('B can create and read an independent owned record',async()=>{
    created.patients.push({id:bpid,owner:b.id});
    assert.equal(check(await b.client.from('mc_patients').insert({id_number:bpid,therapist_id:b.id,allowed_therapists:[],data:brecord}).select('id_number').single(),'B own insert').id_number,bpid);
    assert.equal(check(await b.client.from('mc_patients').select('id_number').eq('id_number',bpid),'B own read').length,1);
  });
  await test('A cannot read, edit or delete B record',async()=>{
    assert.deepEqual(check(await a.client.from('mc_patients').select('id_number').eq('id_number',bpid),'A unauthorized read'),[]);
    blocked(await a.client.from('mc_patients').update({updated_at:new Date().toISOString()}).eq('id_number',bpid).select('id_number'));
    blocked(await a.client.from('mc_patients').delete().eq('id_number',bpid).select('id_number'));
  });
  await test('clinical administrator can see both generated patients',async()=>{
    const result=check(await admin.client.from('mc_patients').select('id_number').in('id_number',[pid,bpid]),'clinical administrator read');
    assert.deepEqual(result.map(row=>row.id_number).sort(),[pid,bpid].sort());
  });
  await test('A reads own record',async()=>assert.equal(check(await a.client.from('mc_patients').select('id_number').eq('id_number',pid),'own read').length,1));
  await test('B cannot read A record',async()=>assert.deepEqual(check(await b.client.from('mc_patients').select('id_number').eq('id_number',pid),'unauthorized read'),[]));
  await test('B cannot update A record',async()=>blocked(await b.client.from('mc_patients').update({updated_at:new Date().toISOString()}).eq('id_number',pid).select('id_number')));
  await test('B cannot delete A record',async()=>blocked(await b.client.from('mc_patients').delete().eq('id_number',pid).select('id_number')));
  const iid=randomUUID();
  await test('A can create and read own intake',async()=>{
    created.intakes.push({id:iid,patient:pid,owner:a.id});
    assert.equal(check(await a.client.from('mc_intakes').insert({id:iid,patient_id:pid,therapist_id:a.id,intake_data:{fixture:true}}).select('id').single(),'own intake insert').id,iid);
    assert.equal(check(await a.client.from('mc_intakes').select('id').eq('id',iid),'own intake read').length,1);
  });
  await test('B cannot read or edit A intake',async()=>{
    assert.deepEqual(check(await b.client.from('mc_intakes').select('id').eq('id',iid),'unauthorized intake read'),[]);
    blocked(await b.client.from('mc_intakes').update({status:'fixture-edit'}).eq('id',iid).select('id'));
  });
  await test('non-clinical administrator sees generated profile directory but no clinical records',async()=>{
    const profiles=check(await systemAdmin.client.from('profiles').select('national_id').in('national_id',[a.id,b.id]),'operational directory read');
    assert.deepEqual(profiles.map(row=>row.national_id).sort(),[a.id,b.id].sort());
    assert.deepEqual(check(await systemAdmin.client.from('mc_patients').select('id_number').in('id_number',[pid,bpid]),'operational patient read'),[]);
    assert.deepEqual(check(await systemAdmin.client.from('mc_intakes').select('id').eq('id',iid),'operational intake read'),[]);
  });
  await test('non-clinical administrator cannot edit or delete clinical records',async()=>{
    blocked(await systemAdmin.client.from('mc_patients').update({updated_at:new Date().toISOString()}).eq('id_number',pid).select('id_number'));
    blocked(await systemAdmin.client.from('mc_patients').delete().eq('id_number',pid).select('id_number'));
    blocked(await systemAdmin.client.from('mc_intakes').update({status:'fixture-edit'}).eq('id',iid).select('id'));
    permissionDenied(await systemAdmin.client.from('mc_intakes').delete().eq('id',iid));
  });
  await test('non-clinical administrator cannot promote own role or read legacy credentials',async()=>{
    permissionDenied(await systemAdmin.client.from('profiles').update({role:'admin'}).eq('national_id',systemAdmin.id));
    permissionDenied(await systemAdmin.client.from('profiles').select('password').eq('national_id',systemAdmin.id).limit(0));
  });
  await test('non-clinical administrator cannot create a patient or intake',async()=>{
    const systemPid=`synthetic-review-${runId}-system`;
    const systemIid=randomUUID();
    // Cleanup intent is recorded before the operation even when a denial is expected.
    created.patients.push({id:systemPid,owner:systemAdmin.id});
    created.intakes.push({id:systemIid,patient:pid,owner:systemAdmin.id});
    permissionDenied(await systemAdmin.client.from('mc_patients').insert({id_number:systemPid,therapist_id:systemAdmin.id,allowed_therapists:[],data:{idNumber:systemPid,therapistId:systemAdmin.id,allowedTherapists:[]}}));
    permissionDenied(await systemAdmin.client.from('mc_intakes').insert({id:systemIid,patient_id:pid,therapist_id:systemAdmin.id,intake_data:{fixture:true}}));
  });
  await test('A cannot self-grant sharing',async()=>blocked(await a.client.from('mc_patients').update({allowed_therapists:[b.id],data:{...record,allowedTherapists:[b.id]}}).eq('id_number',pid).select('id_number')));
  const shared={...record,allowedTherapists:[b.id]};
  await test('verified admin grants explicit share',async()=>assert.equal(check(await admin.client.from('mc_patients').update({allowed_therapists:[b.id],data:shared}).eq('id_number',pid).select('id_number'),'admin share').length,1));
  await test('B reads explicitly shared record',async()=>assert.equal(check(await b.client.from('mc_patients').select('id_number').eq('id_number',pid),'shared read').length,1));
  await test('B can edit clinical data but not ACL',async()=>{
    const edited={...shared,note:'Synthetic review edit'};
    assert.equal(check(await b.client.from('mc_patients').update({data:edited}).eq('id_number',pid).select('id_number'),'shared edit').length,1);
    blocked(await b.client.from('mc_patients').update({allowed_therapists:[],data:{...edited,allowedTherapists:[]}}).eq('id_number',pid).select('id_number'));
  });
  await test('administrator revokes share without losing clinical edit',async()=>{
    const latest=check(await admin.client.from('mc_patients').select('data').eq('id_number',pid).single(),'synthetic record read');
    assert.equal(latest.data.note,'Synthetic review edit');
    assert.equal(check(await admin.client.from('mc_patients').update({allowed_therapists:[],data:{...latest.data,allowedTherapists:[]}}).eq('id_number',pid).select('id_number'),'admin revoke').length,1);
    assert.deepEqual(check(await b.client.from('mc_patients').select('id_number').eq('id_number',pid),'revoked read'),[]);
  });
  await test('therapist cannot read password column',async()=>permissionDenied(await a.client.from('profiles').select('password').eq('national_id',a.id).limit(0)));
  await test('signed out account cannot read fixture',async()=>{
    check(await a.client.auth.signOut(),'synthetic sign out');
    blocked(await a.client.from('mc_patients').select('id_number').eq('id_number',pid));
  });
  console.log(`${passed} actual Supabase gateway checks passed.`);
} finally {
  // Delete only this run's known generated fixtures; no sweeping deletion,
  // no legacy data or other profiles. Revocation/cleanup failures are explicit.
  let failures=0;
  for (const i of created.intakes) {
    const result=await service.from('mc_intakes').delete().eq('id',i.id).eq('patient_id',i.patient).eq('therapist_id',i.owner);
    if(result.error) failures++;
  }
  for (const p of created.patients) {
    const result=await service.from('mc_patients').delete().eq('id_number',p.id).eq('therapist_id',p.owner);
    if(result.error) failures++;
  }
  for (const profile of created.profiles) {
    const result=await service.from('profiles').delete().eq('national_id',profile.id).eq('auth_user_id',profile.userId);
    if(result.error) failures++;
  }
  for (const id of created.users) {
    const result=await service.auth.admin.deleteUser(id);
    if(result.error) failures++;
  }
  if(failures) { console.error(`Fixture cleanup requires trusted operator review (${failures} failures, run ${runId}).`); process.exitCode=1; }
}
