import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

// In-memory, synthetic-only PostgreSQL archive rehearsal.
// This does not export or restore the hosted Supabase pilot.
const file = name => readFile(new URL(name, import.meta.url), 'utf8');
const [fixture, policy, dataCheck, accessCheck] = await Promise.all(
  ['fixture.sql', 'proposed-policy.sql', 'preflight-read-only.sql', 'preflight-access-read-only.sql'].map(file)
);
const actors = ['therapist', 'therapist', 'admin', 'system_admin'].map((role, i) => ({
  role, nationalId: '10000000' + (i + 1),
  uid: '00000000-0000-4000-8000-00000000000' + (i + 1),
  sid: '00000000-0000-4000-9000-00000000000' + (i + 1),
}));
const [a, b, clinical, directory] = actors;
const rows = async (db, sql, params = []) => (await db.query(sql, params)).rows;
const metadata = actor => ({ medicalcare_therapist_id: actor.nationalId, medicalcare_role: actor.role, medicalcare_active: true });
const patientIds = async db => (await rows(db, 'select id_number from public.mc_patients order by id_number')).map(r => r.id_number);
const denied = (db, sql) => assert.rejects(db.query(sql), e => e.code === '42501');
const asActor = async (db, actor, fn) => {
  await db.exec('reset role');
  await db.query("select set_config('request.jwt.claims',$1,false)", [JSON.stringify(actor ? {sub: actor.uid, session_id: actor.sid, app_metadata: metadata(actor)} : {})]);
  await db.exec(actor ? 'set role authenticated' : 'set role anon');
  try { await fn(); } finally { await db.exec('reset role'); }
};
const snapshot = async db => ({
  counts: await rows(db, dataCheck),
  access: await rows(db, accessCheck),
  profiles: await rows(db, 'select * from public.profiles order by national_id'),
  patients: await rows(db, 'select * from public.mc_patients order by id_number'),
  intakes: await rows(db, 'select * from public.mc_intakes order by id'),
  users: await rows(db, 'select * from auth.users order by id'),
  sessions: await rows(db, 'select * from auth.sessions order by id'),
});
const rehearse = async (source, name, validate) => {
  const expected = await snapshot(source);
  const archive = await source.dumpDataDir('gzip');
  assert.ok(archive.size > 0);
  const restored = new PGlite({loadDataDir: archive});
  try {
    assert.deepEqual(await snapshot(restored), expected);
    console.log('PASS ' + name + ': records, ownership, Auth rows and access inventory survive restore');
    await validate(restored);
    console.log('PASS ' + name + ': restored permissions behave as expected');
    // A restored instance must be independent and changes must not affect the source.
    await restored.exec("update public.mc_patients set data=data||'{\"note\":\"restore-only\"}'::jsonb where id_number='a-private'");
    assert.deepEqual(await snapshot(source), expected);
    console.log('PASS ' + name + ': restore writes cannot modify source');
  } finally { await restored.close(); }
};

const source = new PGlite();
try {
  await source.exec(fixture);
  for (const actor of actors) {
    // The pre-cutover legacy database has no Auth users or linked profiles.
    await source.query('insert into public.profiles(national_id,role,active,password) values($1,$2,true,$3)', [actor.nationalId, actor.role === 'system_admin' ? 'therapist' : actor.role, 'synthetic-only']);
  }
  for (const [id, owner] of [['a-private', a.nationalId], ['b-private', b.nationalId], ['unassigned', null]]) {
    await source.query('insert into public.mc_patients(id_number,therapist_id,data) values($1,$2,$3)', [id, owner, {idNumber:id,therapistId:owner,allowedTherapists:[],note:'synthetic'}]);
  }
  await source.query('insert into public.mc_intakes(id,patient_id,therapist_id) values(gen_random_uuid(),$1,$2)', ['a-private', a.nationalId]);
  await rehearse(source, 'legacy recovery', async db => {
    // A pre-cutover backup is deliberately not treated as secure after restore.
    await asActor(db, null, async () => assert.deepEqual(await patientIds(db), ['a-private','b-private','unassigned']));
    const [access] = await rows(db, accessCheck);
    assert.equal(access.anon_password_read, true);
  });

  await source.exec("set medicalcare.review_synthetic='1'");
  await source.exec(policy);
  for (const actor of actors) {
    await source.query('insert into auth.users(id,raw_app_meta_data,email_confirmed_at,is_anonymous) values($1,$2,now(),false)', [actor.uid, metadata(actor)]);
    await source.query('insert into auth.sessions(id,user_id) values($1,$2)', [actor.sid, actor.uid]);
    await source.query('update public.profiles set role=$1,auth_user_id=$2 where national_id=$3', [actor.role,actor.uid,actor.nationalId]);
  }
  await rehearse(source, 'hardened recovery', async db => {
    await asActor(db, null, () => denied(db, 'select id_number from public.mc_patients'));
    for (const [actor, expected] of [[a,['a-private']], [b,['b-private']], [clinical,['a-private','b-private','unassigned']], [directory,[]]]) {
      await asActor(db, actor, async () => {
        assert.deepEqual(await patientIds(db), expected);
        await denied(db, 'select password from public.profiles');
      });
    }
    await asActor(db, directory, async () => {
      assert.equal((await rows(db,'select id from public.mc_intakes')).length, 0);
      assert.equal((await rows(db,'select national_id from public.profiles')).length, 4);
    });
    await asActor(db, a, async () => assert.equal((await rows(db,"update public.mc_patients set updated_at=now() where id_number='b-private' returning id_number")).length, 0));
  });
} finally { await source.close(); }
console.log('6 recovery checks passed (synthetic archive only, not a hosted backup)');
