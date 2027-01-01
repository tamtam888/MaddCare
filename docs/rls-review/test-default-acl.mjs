import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';

const db = new PGlite(); // Disposable local PostgreSQL. No network/credentials.
const proposal = await readFile(new URL('proposed-default-acl-review.sql', import.meta.url), 'utf8');
const creator = 'mc_default_acl_fixture_creator';
const rows = async (sql, args = []) => (await db.query(sql, args)).rows;
const root = async () => db.exec('reset role');
const as = async role => { await root(); await db.exec('set role ' + role); };
const denied = sql => assert.rejects(db.query(sql), e => e.code === '42501');
let count = 0;
const test = async (name, fn) => { await fn(); console.log('PASS ' + name); count++; };

try {
  await db.exec(`create role anon noinherit;
    create role authenticated noinherit;
    create role ${creator} noinherit;
    create role mc_unrelated_creator noinherit;
    grant usage on schema public to anon, authenticated;
    grant usage, create on schema public to ${creator}, mc_unrelated_creator;
    create schema fixture_other_schema authorization ${creator};`);
  await as(creator);
  // Reproduce publicly granted future-object defaults in the synthetic model.
  await db.exec(`alter default privileges in schema public grant all on tables to anon, authenticated;
    alter default privileges in schema public grant all on sequences to anon, authenticated;
    alter default privileges in schema public grant execute on functions to anon, authenticated;
    create table public.fixture_existing(id int);
    insert into public.fixture_existing values (1);
    create function public.fixture_existing_fn() returns int language sql as $$ select 1 $$;`);
  await test('legacy fixture grants are reproduced before hardening', async () => {
    const [r] = await rows("select has_table_privilege('anon','public.fixture_existing','SELECT') as read, has_function_privilege('anon','public.fixture_existing_fn()','EXECUTE') as execute");
    assert.equal(r.read, true); assert.equal(r.execute, true);
  });
  await test('rejects missing synthetic marker', async () => {
    await assert.rejects(db.exec(proposal), /synthetic default ACL fixture required/);
    await db.exec('rollback');
  });
  await root();
  await db.exec("set medicalcare.review_synthetic='1'");
  await test('rejects execution even with marker under the wrong creator', async () => {
    await assert.rejects(db.exec(proposal), /synthetic default ACL fixture required/);
    await db.exec('rollback');
  });
  await as(creator);
  await db.exec('alter default privileges grant select on tables to anon');
  await test('does not silently ignore a global relation grant', async () => {
    await assert.rejects(db.exec(proposal), /global relation default grants require review/);
    await db.exec('rollback');
    await db.exec('alter default privileges revoke select on tables from anon');
  });
  await db.exec(proposal);
  await db.exec(`create table public.fixture_new(id int);
    insert into public.fixture_new values (7);
    create view public.fixture_new_view as select id from public.fixture_new;
    create sequence public.fixture_new_seq;
    create function public.fixture_new_fn() returns int language sql as $$ select 7 $$;
    create function fixture_other_schema.fixture_new_fn() returns int language sql as $$ select 7 $$;
    grant usage on schema fixture_other_schema to anon, authenticated;`);
  for (const role of ['anon','authenticated']) {
    await test(role + ' has no automatic new object privileges', async () => {
      const [r] = await rows(`select
        has_table_privilege($1::name,'public.fixture_new','SELECT') as rd,
        has_table_privilege($1::name,'public.fixture_new','INSERT') as ins,
        has_table_privilege($1::name,'public.fixture_new','UPDATE') as upd,
        has_table_privilege($1::name,'public.fixture_new','DELETE') as del,
        has_table_privilege($1::name,'public.fixture_new','TRUNCATE') as trunc,
        has_table_privilege($1::name,'public.fixture_new_view','SELECT') as view_read,
        has_sequence_privilege($1::name,'public.fixture_new_seq','USAGE') as seq_use,
        has_sequence_privilege($1::name,'public.fixture_new_seq','SELECT') as seq_read,
        has_sequence_privilege($1::name,'public.fixture_new_seq','UPDATE') as seq_write,
        has_function_privilege($1::name,'public.fixture_new_fn()','EXECUTE') as fn_exec,
        has_function_privilege($1::name,'fixture_other_schema.fixture_new_fn()','EXECUTE') as other_fn_exec`, [role]);
      assert.ok(Object.values(r).every(value => value === false));
      await as(role);
      try {
        for (const statement of ['select * from public.fixture_new', 'insert into public.fixture_new values (8)',
          'select * from public.fixture_new_view', "select nextval('public.fixture_new_seq')",
          'select public.fixture_new_fn()', 'select fixture_other_schema.fixture_new_fn()']) await denied(statement);
      } finally { await as(creator); }
    });
  }
  await test('existing grants remain unchanged and require their separate remediation', async () => {
    await as('anon');
    try {
      assert.deepEqual(await rows('select id from public.fixture_existing'), [{ id: 1 }]);
      assert.deepEqual(await rows('select public.fixture_existing_fn() as value'), [{ value: 1 }]);
    } finally { await as(creator); }
  });
  await test('explicit minimum grant and RLS restore only intended access', async () => {
    await db.exec("alter table public.fixture_new enable row level security; create policy fixture_read on public.fixture_new for select to authenticated using(id=7); grant select on public.fixture_new to authenticated; insert into public.fixture_new values (8)");
    await as('authenticated');
    try {
      assert.deepEqual(await rows('select id from public.fixture_new order by id'), [{ id: 7 }]);
      await denied('insert into public.fixture_new values (9)');
      await denied('select public.fixture_new_fn()');
    } finally { await as(creator); }
    await as('anon');
    try { await denied('select * from public.fixture_new'); } finally { await as(creator); }
  });
  await test('unrelated creator defaults are not changed', async () => {
    await as('mc_unrelated_creator');
    await db.exec('create function public.fixture_unrelated_fn() returns int language sql as $$ select 3 $$');
    const [r] = await rows("select has_function_privilege('anon','public.fixture_unrelated_fn()','EXECUTE') as allowed");
    assert.equal(r.allowed, true);
  });
  console.log(count + ' synthetic default-ACL checks passed');
} finally { await root(); await db.close(); }
