// Database tests: applies every migration to an in-memory Postgres (PGlite) with small
// Supabase stubs, then exercises the workflow and the RLS rules as real users.
// Run: npm run test:db
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import { createMigratedDb, root } from './lib/migrated-db.mjs';
import { buildBundle, bundleFileName, setupDir } from './lib/sql-bundle.mjs';

console.log('Applying migrations');
let db;
try {
  db = await createMigratedDb({ log: console.log });
} catch (e) {
  console.error(`  ${e.message}`);
  process.exit(1);
}
let passed = 0;
const failures = [];

async function q(sql, params = []) {
  return (await db.query(sql, params)).rows;
}
async function one(sql, params = []) {
  const rows = await q(sql, params);
  return rows[0];
}
async function as(uid, fn) {
  await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${uid}', false);`);
  try {
    return await fn();
  } finally {
    await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false);`);
  }
}
async function rejects(promise, pattern) {
  try {
    await promise;
  } catch (e) {
    if (pattern && !pattern.test(e.message)) {
      throw new Error(`Expected error matching ${pattern}, got: ${e.message}`);
    }
    return;
  }
  throw new Error(`Expected an error matching ${pattern}`);
}
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ok  ${name}`);
  } catch (e) {
    failures.push(name);
    console.log(`  FAIL ${name}\n       ${e.message}`);
  }
}

// Users. The role comes from app_metadata; user_metadata.role must be ignored.
const U = {
  admin: '00000000-0000-0000-0000-00000000000a',
  mgr1: '00000000-0000-0000-0000-0000000000a1',
  mgr2: '00000000-0000-0000-0000-0000000000a2',
  copy: '00000000-0000-0000-0000-0000000000b1', // copywriter, reports to mgr1
  editor: '00000000-0000-0000-0000-0000000000b2', // editor, reports to mgr2
  am: '00000000-0000-0000-0000-0000000000b3', // account manager
  outsider: '00000000-0000-0000-0000-0000000000b4', // no tasks anywhere
  sneaky: '00000000-0000-0000-0000-0000000000b5', // tries user_metadata.role = admin
};
async function addUser(id, email, role, name, userMeta = {}) {
  await q(
    `insert into auth.users (id, email, raw_app_meta_data, raw_user_meta_data) values ($1, $2, $3, $4)`,
    [id, email, role ? { role } : {}, { full_name: name, ...userMeta }]
  );
}
await addUser(U.admin, 'admin@bc.test', 'admin', 'Asha Admin');
await addUser(U.mgr1, 'mgr1@bc.test', 'manager', 'Manish One');
await addUser(U.mgr2, 'mgr2@bc.test', 'manager', 'Meera Two');
await addUser(U.copy, 'copy@bc.test', 'member', 'Chirag Copy');
await addUser(U.editor, 'editor@bc.test', 'member', 'Rahul Editor');
await addUser(U.am, 'am@bc.test', 'member', 'Anu AM');
await addUser(U.outsider, 'out@bc.test', 'member', 'Omar Outside');
await addUser(U.sneaky, 'sneaky@bc.test', null, 'Sam Sneaky', { role: 'admin' });

console.log('\nTests');

await test('seed: Digital Sales Engine has 9 stages and 24 tasks at version 1', async () => {
  const r = await one(`
    select t.version,
      (select count(*)::int from template_stages s where s.template_id = t.id) as stages,
      (select count(*)::int from template_tasks tt join template_stages s on s.id = tt.template_stage_id
        where s.template_id = t.id) as tasks
    from templates t where t.name = 'Digital Sales Engine'`);
  assert.deepEqual(r, { version: 1, stages: 9, tasks: 24 });
  const nos = await q(`select array_agg(task_no order by task_no) as n from template_tasks tt
    join template_stages s on s.id = tt.template_stage_id join templates t on t.id = s.template_id
    where t.name = 'Digital Sales Engine'`);
  assert.deepEqual(nos[0].n, Array.from({ length: 24 }, (_, i) => i + 1));
});

await test('seed: Personal Branding is a full copy at version 1', async () => {
  const r = await one(`
    select t.version, (select count(*)::int from template_tasks tt join template_stages s on s.id = tt.template_stage_id
      where s.template_id = t.id) as tasks from templates t where t.name = 'Personal Branding'`);
  assert.deepEqual(r, { version: 1, tasks: 24 });
});

await test('working days skip Sundays and holidays', async () => {
  const r = await one(`select
    add_working_days('2026-11-28', 1)::text as sat_plus_1,
    add_working_days('2026-12-24', 1)::text as christmas_eve_plus_1,
    next_working_day('2026-11-29')::text as sunday_next,
    working_days_between('2026-11-27', '2026-11-30') as fri_to_mon,
    working_days_between('2026-11-30', '2026-11-27') as backwards,
    add_working_days('2026-11-30', 0)::text as zero`);
  assert.deepEqual(r, {
    sat_plus_1: '2026-11-30',
    christmas_eve_plus_1: '2026-12-26',
    sunday_next: '2026-11-30',
    fri_to_mon: 2,
    backwards: -2,
    zero: '2026-11-30',
  });
});

await test('profiles: role comes from app_metadata, never user_metadata', async () => {
  const rows = await q(`select id, role from profiles order by email`);
  const role = Object.fromEntries(rows.map((r) => [r.id, r.role]));
  assert.equal(role[U.admin], 'admin');
  assert.equal(role[U.mgr1], 'manager');
  assert.equal(role[U.sneaky], 'member');
});

const dept = async (name) => (await one(`select id from departments where name = $1`, [name])).id;

await test('seed: 8 departments, no job roles or people; every template task has a department', async () => {
  const d = await q(`select name from departments order by position`);
  assert.deepEqual(d.map((r) => r.name), [
    'Account Manager', 'Strategist', 'Copywriter', 'Designer', 'Tech', 'Video Team', 'Editor', 'Ads Manager',
  ]);
  assert.equal((await one(`select count(*)::int n from job_roles`)).n, 0);
  assert.equal((await one(`select count(*)::int n from department_members`)).n, 0);
  assert.equal((await one(`select count(*)::int n from template_tasks where department_id is null`)).n, 0);
});

await test('departments: default person must be a member; job role implies membership', async () => {
  const copywriter = await dept('Copywriter');
  await rejects(
    as(U.admin, () => q(`update departments set default_user_id = $1 where id = $2`, [U.copy, copywriter])),
    /must be a member/
  );
  const role = (await as(U.admin, () => one(`insert into job_roles (department_id, name) values ($1, 'Script Writer') returning id`, [copywriter]))).id;
  await as(U.admin, () => q(`insert into profile_job_roles (user_id, job_role_id) values ($1, $2)`, [U.copy, role]));
  assert.ok(await one(`select 1 from department_members where department_id = $1 and user_id = $2`, [copywriter, U.copy]));
  await as(U.admin, () => q(`update departments set default_user_id = $1 where id = $2`, [U.copy, copywriter]));
  await rejects(as(U.copy, async () => {
    const r = await q(`insert into job_roles (department_id, name) values ($1, 'Nope') returning id`, [copywriter]);
    if (r.length) throw new Error('allowed');
  }), /row-level security|allowed/);
});

await test('departments: leaving clears the default and that department\'s job roles', async () => {
  const designer = await dept('Designer');
  const role = (await as(U.admin, () => one(`insert into job_roles (department_id, name) values ($1, 'Motion') returning id`, [designer]))).id;
  await as(U.admin, () => q(`insert into profile_job_roles (user_id, job_role_id) values ($1, $2)`, [U.outsider, role]));
  await as(U.admin, () => q(`update departments set default_user_id = $1 where id = $2`, [U.outsider, designer]));
  await as(U.admin, () => q(`delete from department_members where department_id = $1 and user_id = $2`, [designer, U.outsider]));
  const r = await one(`select default_user_id from departments where id = $1`, [designer]);
  assert.equal(r.default_user_id, null);
  assert.equal((await one(`select count(*)::int n from profile_job_roles where user_id = $1`, [U.outsider])).n, 0);
});

await test('admin sets reporting managers and department defaults; members cannot', async () => {
  await as(U.admin, async () => {
    await q(`update profiles set reports_to = $1 where id = $2`, [U.mgr1, U.copy]);
    await q(`update profiles set reports_to = $1 where id = $2`, [U.mgr2, U.editor]);
    const editor = await dept('Editor');
    await q(`insert into department_members (department_id, user_id) values ($1, $2)`, [editor, U.editor]);
    await q(`update departments set default_user_id = $1 where id = $2`, [U.editor, editor]);
    for (const name of ['Account Manager', 'Strategist', 'Tech', 'Ads Manager', 'Designer', 'Video Team']) {
      const id = await dept(name);
      await q(`insert into department_members (department_id, user_id) values ($1, $2)`, [id, U.am]);
      await q(`update departments set default_user_id = $1 where id = $2`, [U.am, id]);
    }
  });
  const n = await as(U.copy, () => q(`update profiles set role = 'admin' where id = $1 returning id`, [U.copy]));
  assert.equal(n.length, 0);
  const r = await one(`select role from profiles where id = $1`, [U.copy]);
  assert.equal(r.role, 'member');
});

let clientA;
let tplId;
await test('create_client_from_template: 9 stages, 24 tasks, working-day dates, assignees', async () => {
  tplId = (await one(`select id from templates where name = 'Digital Sales Engine'`)).id;
  const today = (await one(`select next_working_day(ist_today())::text as d`)).d;
  clientA = (
    await as(U.admin, () =>
      one(`select create_client_from_template('Bulls Edge', $1, $2::date, $3, 'Ravi', '99999', '99999', 'ravi@client.test', 'Gold') as id`,
        [tplId, today, U.mgr1])
    )
  ).id;
  const c = await one(`select c.*, (select count(*)::int from client_stages where client_id = c.id) as stages,
      (select count(*)::int from tasks where client_id = c.id) as tasks,
      (select count(*)::int from tasks where client_id = c.id and assignee_id is null) as unassigned
    from clients c where id = $1`, [clientA]);
  assert.equal(c.stages, 9);
  assert.equal(c.tasks, 24);
  assert.equal(c.unassigned, 0);
  assert.equal(c.template_version, 1);
  assert.equal(c.service, 'Digital Sales Engine');
  const expectLaunch = (await one(`select add_working_days($1::date, 14)::text as d`, [today])).d;
  assert.equal(c.launch_date.toISOString().slice(0, 10), expectLaunch);
  assert.equal(c.original_launch_date.toISOString().slice(0, 10), expectLaunch);

  const stages = await q(`select position, start_date::text s, due_date::text d from client_stages
    where client_id = $1 order by position`, [clientA]);
  const expected = await q(`select
      add_working_days($1::date, x.s)::text s, add_working_days($1::date, x.e)::text d
    from (values (0,0),(1,2),(3,4),(5,6),(7,8),(9,11),(12,13),(14,14),(15,30)) as x(s,e)`, [today]);
  assert.deepEqual(stages.map((r) => [r.s, r.d]), expected.map((r) => [r.s, r.d]));

  const t23 = await one(`select due_date::text d, series_id, occurrence from tasks where client_id = $1 and task_no = 23`, [clientA]);
  assert.equal(t23.d, (await one(`select add_working_days($1::date, 21)::text d`, [today])).d);
  assert.ok(t23.series_id);
  const checklist = await one(`select count(*)::int n from task_checklist_items ci join tasks t on t.id = ci.task_id
    where t.client_id = $1 and t.task_no = 10`, [clientA]);
  assert.equal(checklist.n, 4);
});

await test('assignees get one grouped notification; manager notified', async () => {
  const rows = await q(`select user_id, type, payload from notifications where payload->>'client_id' = $1`, [clientA]);
  const copy = rows.filter((r) => r.user_id === U.copy);
  assert.equal(copy.length, 1);
  assert.equal(copy[0].payload.count, 3);
  assert.ok(rows.some((r) => r.user_id === U.mgr1 && r.type === 'client_assigned'));
});

await test('preview_client_schedule matches the created launch date', async () => {
  const today = (await one(`select next_working_day(ist_today())::text as d`)).d;
  const r = await as(U.mgr1, () =>
    one(`select due_date::text d from preview_client_schedule($1, $2::date) where stage_position = 8`, [tplId, today]));
  assert.equal(r.d, (await one(`select launch_date::text d from clients where id = $1`, [clientA])).d);
});

await test('RLS: a member without tasks cannot see the client, its stages, tasks or thread', async () => {
  await as(U.mgr1, () => q(`insert into comments (client_id, body) values ($1, 'Kickoff notes')`, [clientA]));
  const r = await as(U.outsider, async () => ({
    clients: (await q(`select id from clients`)).length,
    stages: (await q(`select id from client_stages`)).length,
    tasks: (await q(`select id from tasks`)).length,
    comments: (await q(`select id from comments`)).length,
    board: (await q(`select stage_id from board_cells`)).length,
    activity: (await q(`select id from activity_log`)).length,
  }));
  assert.deepEqual(r, { clients: 0, stages: 0, tasks: 0, comments: 0, board: 0, activity: 0 });
});

await test('anon (signed out) has no table access at all', async () => {
  await db.exec(`set role anon`);
  try {
    for (const table of ['clients', 'profiles', 'tasks', 'board_cells']) {
      await rejects(q(`select 1 from ${table} limit 1`), /permission denied/);
    }
  } finally {
    await db.exec(`reset role`);
  }
});

await test('accounts not created by the admin start inactive and can read nothing', async () => {
  const p = await one(`select role, is_active from profiles where id = $1`, [U.sneaky]);
  assert.deepEqual(p, { role: 'member', is_active: false });
  const r = await as(U.sneaky, async () => ({
    profiles: (await q(`select id from profiles`)).length,
    departments: (await q(`select id from departments`)).length,
  }));
  assert.deepEqual(r, { profiles: 1, departments: 0 }, 'only their own profile row (so login can say "not active")');
  const own = await as(U.sneaky, () => q(`select id, is_active from profiles`));
  assert.deepEqual(own, [{ id: U.sneaky, is_active: false }]);
  const admin = await one(`select is_active from profiles where id = $1`, [U.admin]);
  assert.equal(admin.is_active, true, 'admin-created accounts (app_metadata.role set) are active');
});

await test('RLS: an assigned member sees the client and thread', async () => {
  const r = await as(U.copy, async () => ({
    clients: (await q(`select id from clients`)).length,
    comments: (await q(`select id from comments`)).length,
  }));
  assert.deepEqual(r, { clients: 1, comments: 1 });
});

await test('a blanket member update only touches their own tasks', async () => {
  const rows = await as(U.copy, () =>
    q(`update tasks set description = 'Copy notes' where client_id = $1 returning assignee_id`, [clientA]));
  const own = (await one(`select count(*)::int n from tasks where client_id = $1 and assignee_id = $2`, [clientA, U.copy])).n;
  assert.equal(rows.length, own);
  assert.ok(rows.every((r) => r.assignee_id === U.copy));
});

await test('managers cannot change status columns directly (RPC only)', async () => {
  await rejects(
    as(U.mgr1, () => q(`update tasks set status = 'done' where client_id = $1 and task_no = 1`, [clientA])),
    /task actions/
  );
});

let lp; // Landing Page (copy), a review task for the copywriter
await test('review flow: member cannot mark a review task Done', async () => {
  lp = (await one(`select id from tasks where client_id = $1 and task_no = 6`, [clientA])).id;
  await rejects(as(U.copy, () => q(`select set_task_status($1, 'done')`, [lp])), /needs manager approval/);
});

await test('review flow: Send for Review needs a link or file', async () => {
  await rejects(as(U.copy, () => q(`select set_task_status($1, 'in_review')`, [lp])), /Attach a link/);
  const t = await as(U.copy, () => one(`select * from set_task_status($1, 'in_review', null, 'https://docs.test/lp')`, [lp]));
  assert.equal(t.status, 'in_review');
  assert.equal(t.review_rounds, 1);
  const n = await q(`select user_id from notifications where type = 'review_requested' and payload->>'task_id' = $1`, [lp]);
  assert.deepEqual(n.map((r) => r.user_id).sort(), [U.mgr1]);
});

await test('review flow: another member cannot touch the task', async () => {
  await rejects(as(U.editor, () => q(`select set_task_status($1, 'in_progress')`, [lp])), /own tasks/);
});

await test('review flow: unrelated manager cannot approve', async () => {
  await rejects(as(U.mgr2, () => q(`select approve_task($1)`, [lp])), /Only a manager or admin/);
});

await test('review flow: request changes -> In Progress with comment, resubmit, approve', async () => {
  const t1 = await as(U.mgr1, () => one(`select * from request_task_changes($1, 'Tighten the headline')`, [lp]));
  assert.equal(t1.status, 'in_progress');
  const c = await one(`select body from comments where task_id = $1 order by created_at desc limit 1`, [lp]);
  assert.equal(c.body, 'Tighten the headline');
  assert.ok(await one(`select 1 from notifications where type = 'changes_requested' and user_id = $1`, [U.copy]));
  await as(U.copy, () => q(`select set_task_status($1, 'in_review')`, [lp]));
  const t2 = await as(U.mgr1, () => one(`select * from approve_task($1)`, [lp]));
  assert.equal(t2.status, 'done');
  assert.equal(t2.review_rounds, 2);
  assert.ok(t2.completed_at);
  await rejects(as(U.copy, () => q(`select set_task_status($1, 'in_progress')`, [lp])), /Only a manager can reopen/);
});

await test('reporting manager can approve their member\'s review task on another manager\'s client', async () => {
  const vsl = (await one(`select id from tasks where client_id = $1 and task_no = 15`, [clientA])).id; // editor -> reports to mgr2
  await as(U.editor, () => q(`select set_task_status($1, 'in_review', null, 'https://drive.test/vsl')`, [vsl]));
  const reviewers = await q(`select user_id from notifications where type = 'review_requested' and payload->>'task_id' = $1`, [vsl]);
  assert.deepEqual(reviewers.map((r) => r.user_id).sort(), [U.mgr1, U.mgr2].sort());
  const t = await as(U.mgr2, () => one(`select (approve_task($1)).status`, [vsl]));
  assert.equal(t.status, 'done');
});

await test('stage auto-completes on blocking tasks only; access requests show as pending', async () => {
  const ids = await q(`select id from tasks where client_id = $1 and task_no in (1, 2)`, [clientA]);
  for (const { id } of ids) await as(U.am, () => q(`select set_task_status($1, 'done')`, [id]));
  const s = await one(`select status from client_stages where client_id = $1 and position = 1`, [clientA]);
  assert.equal(s.status, 'done');
  const cell = await as(U.mgr1, () => one(`select pending_nonblocking_count from board_cells where client_id = $1 and position = 1`, [clientA]));
  assert.equal(cell.pending_nonblocking_count, 4);
  const c = await one(`select lifecycle, delay_days from clients where id = $1`, [clientA]);
  assert.deepEqual(c, { lifecycle: 'active', delay_days: 0 });
});

await test('waiting on client: only client-dependent tasks; pauses clock and extends due date', async () => {
  const offer = (await one(`select id from tasks where client_id = $1 and task_no = 5`, [clientA])).id;
  await rejects(as(U.am, () => q(`select set_task_status($1, 'waiting_on_client')`, [offer])), /client-dependent/);
  const photos = await one(`select id, due_date::text d from tasks where client_id = $1 and task_no = 13`, [clientA]);
  await as(U.am, () => q(`select set_task_status($1, 'waiting_on_client')`, [photos.id]));
  // Pretend the wait started 3 working days ago.
  const since = (await one(`select add_working_days(ist_today(), -3)::text d`)).d;
  await q(`update tasks set waiting_since = ($2::date + time '10:00') at time zone 'Asia/Kolkata' where id = $1`, [photos.id, since]);
  const t = await as(U.am, () => one(`select * from set_task_status($1, 'in_progress')`, [photos.id]));
  assert.equal(t.client_wait_days, 3);
  assert.equal(t.waiting_since, null);
  assert.equal(t.due_date.toISOString().slice(0, 10), (await one(`select add_working_days($1::date, 3)::text d`, [photos.d])).d);
});

let clientB;
await test('late stage shifts later stages; original launch date kept; no double shift on reopen', async () => {
  const past = (await one(`select add_working_days(next_working_day(ist_today()), -5)::text d`)).d;
  clientB = (await as(U.admin, () => one(`select create_client_from_template('IICSEH', $1, $2::date, $3) as id`, [tplId, past, U.mgr1]))).id;
  const before = await one(`select launch_date::text l, original_launch_date::text o from clients where id = $1`, [clientB]);
  const ids = await q(`select id from tasks where client_id = $1 and task_no in (1, 2)`, [clientB]);
  for (const { id } of ids) await as(U.am, () => q(`select set_task_status($1, 'done')`, [id]));
  const delay = (await one(`select working_days_between($1::date, ist_today()) n`, [past])).n;
  assert.ok(delay >= 4, `expected a delay, got ${delay}`);
  const after = await one(`select launch_date::text l, original_launch_date::text o, delay_days from clients where id = $1`, [clientB]);
  assert.equal(after.o, before.o);
  assert.equal(after.l, (await one(`select add_working_days($1::date, $2)::text d`, [before.l, delay])).d);
  assert.equal(after.delay_days, delay);
  const st2 = await one(`select due_date::text d, original_due_date::text o from client_stages where client_id = $1 and position = 2`, [clientB]);
  assert.equal(st2.d, (await one(`select add_working_days($1::date, $2)::text d`, [st2.o, delay])).d);
  const accessReq = await one(`select due_date::text d, original_due_date::text o from tasks where client_id = $1 and task_no = 12`, [clientB]);
  assert.equal(accessReq.d, accessReq.o, 'non-blocking stage-1 tasks are not shifted');

  // Reopen and finish again: no second shift.
  const t1 = ids[0].id;
  await as(U.mgr1, () => q(`select set_task_status($1, 'in_progress')`, [t1]));
  await as(U.am, () => q(`select set_task_status($1, 'done')`, [t1]));
  const again = await one(`select launch_date::text l from clients where id = $1`, [clientB]);
  assert.equal(again.l, after.l);
  assert.ok(await one(`select 1 from notifications where type = 'schedule_shifted' and user_id = $1`, [U.mgr1]));
});

await test('editing a template bumps its version and never changes existing clients', async () => {
  await as(U.admin, () => q(`update template_tasks set title = 'Offer Creation v2' where task_no = 5
    and template_stage_id in (select id from template_stages where template_id = $1)`, [tplId]));
  const t = await one(`select version from templates where id = $1`, [tplId]);
  assert.equal(t.version, 2);
  const c = await one(`select template_version, (select title from tasks where client_id = $1 and task_no = 5) as title
    from clients where id = $1`, [clientA]);
  assert.deepEqual(c, { template_version: 1, title: 'Offer Creation' });
  await rejects(as(U.mgr1, async () => {
    const r = await q(`update template_tasks set title = 'x' where task_no = 5 returning id`);
    if (r.length === 0) throw new Error('blocked');
  }), /blocked/);
});

await test('custom tasks: client manager can add; other managers cannot', async () => {
  const st4 = (await one(`select id from client_stages where client_id = $1 and position = 4`, [clientA])).id;
  const t = await as(U.mgr1, () => one(`select * from create_custom_task('Extra FAQ section', $1, $2, null, $3, ist_today() + 3)`, [clientA, st4, U.copy]));
  assert.equal(t.is_custom, true);
  await rejects(as(U.mgr2, () => q(`select create_custom_task('Nope', $1, $2)`, [clientA, st4])), /manager or an admin/);
  assert.ok(await one(`select 1 from notifications where type = 'task_assigned' and payload->>'task_id' = $1`, [t.id]));
});

let editorDept;
await test('department (team) tasks: visible to department members only; any member can complete an unassigned one', async () => {
  editorDept = await dept('Editor');
  const t = await as(U.mgr2, () => one(`select * from create_custom_task('Prepare monthly creative bank', null, null, $1)`, [editorDept]));
  assert.equal((await as(U.editor, () => q(`select id from tasks where id = $1`, [t.id]))).length, 1);
  assert.equal((await as(U.outsider, () => q(`select id from tasks where id = $1`, [t.id]))).length, 0);
  assert.equal((await as(U.am, () => q(`select id from tasks where id = $1`, [t.id]))).length, 0);
  const done = await as(U.editor, () => one(`select (set_task_status($1, 'done')).status`, [t.id]));
  assert.equal(done.status, 'done');
});

await test('departments with team tasks cannot be deleted', async () => {
  await rejects(as(U.admin, () => q(`delete from departments where id = $1`, [editorDept])), /still has team tasks/);
});

await test('client task members are tagged with their template department', async () => {
  const r = await one(`select d.name from tasks t join departments d on d.id = t.department_id
    where t.client_id = $1 and t.task_no = 15`, [clientA]);
  assert.equal(r.name, 'Editor');
});

const memberEdits = (taskId) =>
  q(`select user_id, body from notifications where type = 'member_edit' and payload->>'task_id' = $1 order by user_id`, [taskId]);

await test('member edits: details of own task allowed and notify admins, client manager and reporting manager', async () => {
  const vsl = (await one(`select id from tasks where client_id = $1 and task_no = 16`, [clientA])).id; // editor, reports to mgr2
  const rows = await as(U.editor, () =>
    q(`update tasks set title = 'Ads Editing (5 cuts)', description = 'Reels + stories', submission_url = 'https://drive.test/ads'
       where id = $1 returning id`, [vsl]));
  assert.equal(rows.length, 1);
  const n = await memberEdits(vsl);
  assert.deepEqual(n.map((r) => r.user_id).sort(), [U.admin, U.mgr1, U.mgr2].sort());
  assert.match(n[0].body, /changed title, description, link/);
});

await test('member edits: due date, assignee and flags are refused on own task', async () => {
  const vsl = (await one(`select id from tasks where client_id = $1 and task_no = 16`, [clientA])).id;
  await rejects(as(U.editor, () => q(`update tasks set due_date = due_date + 3 where id = $1`, [vsl])), /title, description and link/);
  await rejects(as(U.editor, () => q(`update tasks set assignee_id = $2 where id = $1`, [vsl, U.copy])), /title, description and link/);
  await rejects(as(U.editor, () => q(`update tasks set needs_review = false where id = $1`, [vsl])), /title, description and link/);
});

await test('member edits: other people\'s tasks on the same client are read-only', async () => {
  const offer = (await one(`select id from tasks where client_id = $1 and task_no = 5`, [clientA])).id; // assigned to am
  const visible = await as(U.editor, () => q(`select id from tasks where id = $1`, [offer]));
  assert.equal(visible.length, 1, 'members can read every task on their client');
  const rows = await as(U.editor, () => q(`update tasks set title = 'hijack' where id = $1 returning id`, [offer]));
  assert.equal(rows.length, 0);
});

await test('member edits: checklist add/rename/remove notify; ticking does not', async () => {
  const lpForms = (await one(`select id from tasks where client_id = $1 and task_no = 10`, [clientA])).id; // am
  const before = (await memberEdits(lpForms)).length;
  const item = (await as(U.am, () => one(`insert into task_checklist_items (task_id, label) values ($1, 'Pixel installed') returning id`, [lpForms]))).id;
  const afterAdd = (await memberEdits(lpForms)).length;
  assert.ok(afterAdd > before);
  await as(U.am, () => q(`update task_checklist_items set is_done = true where id = $1`, [item]));
  assert.equal((await memberEdits(lpForms)).length, afterAdd, 'ticks are progress, not edits');
  await as(U.am, () => q(`delete from task_checklist_items where id = $1`, [item]));
  assert.ok((await memberEdits(lpForms)).length > afterAdd);
});

await test('member edits: workflow actions and manager edits do not count as member edits', async () => {
  const still = (await one(`select id from tasks where client_id = $1 and task_no = 17`, [clientA])).id; // designer -> am
  await as(U.am, () => q(`select set_task_status($1, 'in_review', null, 'https://drive.test/stills')`, [still]));
  await as(U.mgr1, () => q(`update tasks set title = 'Still Graphics (6)' where id = $1`, [still]));
  assert.equal((await memberEdits(still)).length, 0);
});

await test('checklist: assignee can tick; others cannot', async () => {
  const item = (await one(`select ci.id from task_checklist_items ci join tasks t on t.id = ci.task_id
    where t.client_id = $1 and t.task_no = 10 limit 1`, [clientA])).id;
  const ok = await as(U.am, () => q(`update task_checklist_items set is_done = true where id = $1 returning done_by`, [item]));
  assert.equal(ok[0].done_by, U.am);
  const no = await as(U.copy, () => q(`update task_checklist_items set is_done = false where id = $1 returning id`, [item]));
  assert.equal(no.length, 0);
});

await test('mentions notify the mentioned user', async () => {
  await as(U.mgr1, () => q(`insert into comments (task_id, client_id, body, mentions) values ($1, $2, 'Looks good @Chirag', $3)`,
    [lp, clientA, [U.copy]]));
  assert.ok(await one(`select 1 from notifications where type = 'mention' and user_id = $1`, [U.copy]));
});

await test('vault: client manager saves and reveals (logged); others cannot', async () => {
  const cred = (await as(U.mgr1, () => one(`select save_client_credential($1, 'Meta', 'ravi@fb', 's3cret!') as id`, [clientA]))).id;
  const r = await as(U.mgr1, () => one(`select reveal_client_credential($1) as s`, [cred]));
  assert.equal(r.s, 's3cret!');
  assert.equal((await one(`select count(*)::int n from credential_reveals where credential_id = $1`, [cred])).n, 1);
  await rejects(as(U.mgr2, () => q(`select reveal_client_credential($1)`, [cred])), /Not allowed/);
  assert.equal((await as(U.copy, () => q(`select id from client_credentials`))).length, 0);
  const meta = await as(U.mgr1, () => one(`select * from client_credentials where id = $1`, [cred]));
  assert.ok(!JSON.stringify(meta).includes('s3cret!'));
});

await test('recurring tasks: next occurrence created once the current one is due, no duplicates', async () => {
  const past = (await one(`select add_working_days(next_working_day(ist_today()), -40)::text d`)).d;
  const c = (await as(U.admin, () => one(`select create_client_from_template('GURRPIT', $1, $2::date, $3) as id`, [tplId, past, U.mgr1]))).id;
  await q(`select private.generate_recurring_tasks()`);
  await q(`select private.generate_recurring_tasks()`);
  const weekly = await q(`select occurrence, due_date::text d from tasks where client_id = $1 and task_no = 23 order by occurrence`, [c]);
  assert.equal(weekly.length, 2);
  assert.ok(weekly[1].d >= (await one(`select ist_today()::text d`)).d);
  const monthly = await q(`select occurrence from tasks where client_id = $1 and task_no = 24 order by occurrence`, [c]);
  assert.equal(monthly.length, 2);
});

await test('scheduled notification jobs run', async () => {
  const n1 = await one(`select private.generate_due_notifications() n`);
  const n2 = await one(`select private.generate_manager_overdue_summary() n`);
  assert.ok(n1.n > 0 && n2.n > 0);
  const again = await one(`select private.generate_due_notifications() n`);
  assert.ok(again.n < n1.n, 'overdue notices are sent once per task');
  await q(`select private.refresh_stage_statuses()`);
  await q(`select private.invoke_edge_function('daily-digest')`);
});

await test('internal functions are not callable by users', async () => {
  await rejects(as(U.admin, () => q(`select private.generate_recurring_tasks()`)), /permission denied/);
  await rejects(as(U.admin, () => q(`select private.shift_client_schedule($1, 1, 5)`, [clientA])), /permission denied/);
});

await test('notifications: users see and mark only their own', async () => {
  const mine = await as(U.copy, () => q(`select user_id from notifications`));
  assert.ok(mine.length > 0 && mine.every((r) => r.user_id === U.copy));
  const n = await as(U.copy, () => one(`select mark_notifications_read() n`));
  assert.ok(n.n > 0);
});

await test('activity log records changes with the actor', async () => {
  const r = await one(`select count(*)::int n from activity_log where client_id = $1 and entity = 'tasks' and actor_id = $2`, [clientA, U.copy]);
  assert.ok(r.n > 0);
});

await test('guard: the last active admin cannot be demoted', async () => {
  await rejects(as(U.admin, () => q(`update profiles set role = 'manager' where id = $1`, [U.admin])), /active admin/);
});

await test('admin can delete a client (cascade works)', async () => {
  await as(U.admin, () => q(`delete from clients where id = $1`, [clientB]));
  assert.equal((await one(`select count(*)::int n from tasks where client_id = $1`, [clientB])).n, 0);
});

await test('performance: creating a client takes well under 2 seconds', async () => {
  const t0 = performance.now();
  await as(U.admin, () => q(`select create_client_from_template('Speed Test', $1, ist_today(), $2)`, [tplId, U.mgr1]));
  const ms = performance.now() - t0;
  assert.ok(ms < 2000, `took ${ms.toFixed(0)}ms`);
});

await test('import_client: done stages marked done without shifting; sheet dates applied; admin only', async () => {
  const past = (await one(`select add_working_days(next_working_day(ist_today()), -10)::text d`)).d;
  const planned = (await one(`select add_working_days(ist_today(), 3)::text d`)).d;
  await rejects(as(U.mgr1, () => q(`select import_client('Poonam', $1, $2::date)`, [tplId, past])), /Only admins/);
  const id = (await as(U.admin, () =>
    one(`select import_client('Poonam', $1, $2::date, $3, '{1,2,3}', $4::jsonb) as id`,
      [tplId, past, U.mgr1, JSON.stringify({ 5: planned })]))).id;
  const st = await q(`select position, status from client_stages where client_id = $1 order by position`, [id]);
  assert.deepEqual(st.slice(0, 3).map((s) => s.status), ['done', 'done', 'done']);
  const c = await one(`select delay_days, lifecycle, launch_date::text l, original_launch_date::text o from clients where id = $1`, [id]);
  assert.equal(c.delay_days, 0);
  assert.equal(c.lifecycle, 'active');
  assert.equal(c.l, c.o);
  const s5 = await one(`select due_date::text d from client_stages where client_id = $1 and position = 5`, [id]);
  assert.equal(s5.d, planned);
  await rejects(as(U.admin, () => q(`select import_client('poonam', $1, $2::date)`, [tplId, past])), /already exists/);
});

await test('get_reports: managers get every section; members are refused', async () => {
  const r = (await as(U.mgr1, () => one(`select get_reports() r`))).r;
  for (const k of ['clients', 'launches', 'stages', 'workload', 'waiting']) assert.ok(k in r, k);
  assert.ok(r.clients.active > 0);
  assert.equal(r.stages.length, 8);
  assert.ok(r.workload.some((w) => w.id === U.am && w.open > 0));
  assert.ok(r.waiting.some((w) => w.days >= 3), 'closed waits are counted');
  await rejects(as(U.copy, () => q(`select get_reports()`)), /managers and admins/);
});

await test('priority: defaults to normal; managers set it; members cannot change it', async () => {
  const r = await one(`select count(*)::int n from tasks where priority <> 'normal'`);
  assert.equal(r.n, 0, 'existing tasks are normal');
  const t = await as(U.mgr1, () =>
    one(`select * from create_custom_task('Urgent fix', $1, null, null, $2, ist_today() + 1, null, false, false, true, '{}', 'urgent')`,
      [clientA, U.copy]));
  assert.equal(t.priority, 'urgent');
  const old = await as(U.mgr1, () => one(`select * from create_custom_task('Old-style call', $1)`, [clientA]));
  assert.equal(old.priority, 'normal', 'callers that do not send p_priority still work');
  await rejects(as(U.copy, () => q(`update tasks set priority = 'low' where id = $1`, [t.id])), /title, description and link/);
  await as(U.mgr1, () => q(`update tasks set priority = 'high' where id = $1`, [t.id]));
  assert.equal((await one(`select priority from tasks where id = $1`, [t.id])).priority, 'high');
});

await test('chat: every department has its channel, including new ones', async () => {
  const r = await one(`select count(*)::int n from departments d
    where not exists (select 1 from chat_conversations c where c.department_id = d.id and c.kind = 'department')`);
  assert.equal(r.n, 0);
  const id = (await as(U.admin, () => one(`insert into departments (name, position) values ('Chat Test Dept', 99) returning id`))).id;
  assert.ok(await one(`select 1 from chat_conversations where department_id = $1`, [id]));
  await as(U.admin, () => q(`delete from departments where id = $1`, [id]));
  assert.equal((await q(`select 1 from chat_conversations where department_id = $1`, [id])).length, 0);
});

let dm;
await test('chat: direct messages are private to the two people and de-duplicated', async () => {
  dm = (await as(U.copy, () => one(`select start_direct_chat($1) id`, [U.editor]))).id;
  const again = (await as(U.editor, () => one(`select start_direct_chat($1) id`, [U.copy]))).id;
  assert.equal(again, dm);
  await rejects(as(U.copy, () => q(`select start_direct_chat($1)`, [U.copy])), /someone else/);
  await as(U.copy, () => q(`insert into chat_messages (conversation_id, body) values ($1, 'Hi Rahul')`, [dm]));
  assert.equal((await as(U.editor, () => q(`select id from chat_messages where conversation_id = $1`, [dm]))).length, 1);
  for (const uid of [U.outsider, U.admin, U.mgr1]) {
    assert.equal((await as(uid, () => q(`select id from chat_messages where conversation_id = $1`, [dm]))).length, 0);
    assert.equal((await as(uid, () => q(`select id from chat_conversations where id = $1`, [dm]))).length, 0);
  }
  await rejects(as(U.outsider, () => q(`insert into chat_messages (conversation_id, body) values ($1, 'sneak')`, [dm])), /row-level security/);
  await rejects(as(U.copy, () => q(`insert into chat_messages (conversation_id, author_id, body) values ($1, $2, 'forged')`, [dm, U.editor])), /row-level security/);
});

await test('chat: unread counts, mark read, edit own text only, delete own only', async () => {
  const inbox = await as(U.editor, () => one(`select * from chat_inbox() where id = $1`, [dm]));
  assert.equal(inbox.unread, 1);
  assert.equal(inbox.other_user_id, U.copy);
  assert.equal(inbox.last_body, 'Hi Rahul');
  assert.equal((await as(U.copy, () => one(`select unread from chat_inbox() where id = $1`, [dm]))).unread, 0, 'own messages are read');
  await as(U.editor, () => q(`select mark_chat_read($1)`, [dm]));
  assert.equal((await as(U.editor, () => one(`select unread from chat_inbox() where id = $1`, [dm]))).unread, 0);

  const msg = (await one(`select id from chat_messages where conversation_id = $1`, [dm])).id;
  const edited = await as(U.copy, () => one(`update chat_messages set body = 'Hi Rahul!' where id = $1 returning edited_at`, [msg]));
  assert.ok(edited.edited_at);
  await rejects(as(U.copy, () => q(`update chat_messages set created_at = now() - interval '1 day' where id = $1`, [msg])), /Only the text/);
  assert.equal((await as(U.editor, () => q(`update chat_messages set body = 'x' where id = $1 returning id`, [msg]))).length, 0);
  assert.equal((await as(U.editor, () => q(`delete from chat_messages where id = $1 returning id`, [msg]))).length, 0);
  assert.equal((await as(U.copy, () => q(`delete from chat_messages where id = $1 returning id`, [msg]))).length, 1);
});

await test('chat: department channel open to its members, managers and admins only', async () => {
  const ch = (await one(`select id from chat_conversations where department_id = $1`, [editorDept])).id;
  await as(U.editor, () => q(`insert into chat_messages (conversation_id, body) values ($1, 'Edits are up')`, [ch]));
  for (const uid of [U.editor, U.mgr2, U.admin]) {
    assert.equal((await as(uid, () => q(`select id from chat_messages where conversation_id = $1`, [ch]))).length, 1, uid);
  }
  assert.equal((await as(U.copy, () => q(`select id from chat_messages where conversation_id = $1`, [ch]))).length, 0);
  assert.equal((await as(U.copy, () => q(`select id from chat_inbox() where id = $1`, [ch]))).length, 0);
  await rejects(as(U.copy, () => q(`insert into chat_messages (conversation_id, body) values ($1, 'hi')`, [ch])), /row-level security/);
});

await test('chat: groups are managed by their creator; others can only leave', async () => {
  const g = (await as(U.mgr1, () => one(`select create_group_chat('Bulls Edge launch', $1) id`, [[U.copy, U.editor]]))).id;
  assert.equal((await as(U.outsider, () => q(`select id from chat_conversations where id = $1`, [g]))).length, 0);
  assert.equal((await as(U.copy, () => one(`select member_count from chat_inbox() where id = $1`, [g]))).member_count, 3);
  await rejects(as(U.copy, () => q(`select update_group_chat($1, 'Renamed')`, [g])), /creator or an admin/);
  await as(U.mgr1, () => q(`select update_group_chat($1, 'Bulls Edge war room', $2, $3)`, [g, [U.am], [U.editor]]));
  assert.equal((await as(U.editor, () => q(`select id from chat_conversations where id = $1`, [g]))).length, 0);
  assert.equal((await as(U.am, () => one(`select title from chat_inbox() where id = $1`, [g]))).title, 'Bulls Edge war room');
  await as(U.copy, () => q(`select leave_chat($1)`, [g]));
  assert.equal((await as(U.copy, () => q(`select id from chat_conversations where id = $1`, [g]))).length, 0);
  await rejects(as(U.editor, () => q(`select leave_chat($1)`, [dm])), /Only group chats/);
  await rejects(as(U.mgr1, () => q(`select create_group_chat('Solo', '{}')`)), /at least one other/);
});

await test('chat: @mentions notify only people who can open the conversation', async () => {
  await as(U.copy, () => q(`insert into chat_messages (conversation_id, body, mentions) values ($1, '@Rahul @Omar check', $2)`,
    [dm, [U.editor, U.outsider]]));
  assert.ok(await one(`select 1 from notifications where user_id = $1 and type = 'chat_mention' and link = $2`, [U.editor, `/chat/${dm}`]));
  assert.equal((await q(`select 1 from notifications where user_id = $1 and type = 'chat_mention'`, [U.outsider])).length, 0);
});

await test('chat: inactive accounts cannot use chat', async () => {
  await rejects(as(U.sneaky, () => q(`select start_direct_chat($1)`, [U.copy])), /not active/);
  assert.equal((await as(U.sneaky, () => q(`select id from chat_inbox()`))).length, 0);
});

let topMsg;
await test('chat v2: threads keep reply counts; replies must stay in the conversation', async () => {
  topMsg = (await as(U.copy, () => one(`insert into chat_messages (conversation_id, body) values ($1, 'Thread start') returning id`, [dm]))).id;
  const reply = (await as(U.editor, () =>
    one(`insert into chat_messages (conversation_id, body, parent_id) values ($1, 'A reply', $2) returning id`, [dm, topMsg]))).id;
  let p = await one(`select reply_count, last_reply_at from chat_messages where id = $1`, [topMsg]);
  assert.equal(p.reply_count, 1);
  assert.ok(p.last_reply_at);
  await rejects(as(U.editor, () => q(`insert into chat_messages (conversation_id, body, parent_id) values ($1, 'nested', $2)`, [dm, reply])),
    /same conversation/);
  const ch = (await one(`select id from chat_conversations where department_id = $1`, [editorDept])).id;
  await rejects(as(U.editor, () => q(`insert into chat_messages (conversation_id, body, parent_id) values ($1, 'cross', $2)`, [ch, topMsg])),
    /same conversation/);
  await as(U.editor, () => q(`delete from chat_messages where id = $1`, [reply]));
  p = await one(`select reply_count from chat_messages where id = $1`, [topMsg]);
  assert.equal(p.reply_count, 0);
  await rejects(as(U.copy, () => q(`update chat_messages set reply_count = 99 where id = $1`, [topMsg])), /Only the text/);
});

await test('chat v2: attachments must live in the conversation folder; file-only messages allowed', async () => {
  const ok = [{ path: `chat/${dm}/abc-photo.webp`, name: 'photo.webp', size: 1200, type: 'image/webp' }];
  await as(U.copy, () => q(`insert into chat_messages (conversation_id, body, attachments) values ($1, '', $2)`, [dm, JSON.stringify(ok)]));
  const other = [{ path: `client/${clientA}/thread/x.pdf`, name: 'x.pdf' }];
  await rejects(as(U.copy, () => q(`insert into chat_messages (conversation_id, body, attachments) values ($1, 'see', $2)`, [dm, JSON.stringify(other)])),
    /Invalid attachment/);
  await rejects(as(U.copy, () => q(`insert into chat_messages (conversation_id, body) values ($1, '  ')`, [dm])), /chat_messages_content/);
  assert.equal((await as(U.editor, () => one(`select private.can_access_storage_path($1) ok`, [`chat/${dm}/abc-photo.webp`]))).ok, true);
  assert.equal((await as(U.outsider, () => one(`select private.can_access_storage_path($1) ok`, [`chat/${dm}/abc-photo.webp`]))).ok, false);
  assert.equal((await as(U.copy, () => one(`select private.can_access_storage_path($1) ok`, [`client/${clientA}/thread/a.pdf`]))).ok, true,
    'existing client paths unchanged');
});

await test('chat v2: search finds only messages the person can read', async () => {
  await as(U.copy, () => q(`insert into chat_messages (conversation_id, body) values ($1, 'The landing page headline is ready')`, [dm]));
  const mine = await as(U.editor, () => q(`select id from chat_messages where search @@ websearch_to_tsquery('simple', 'headline')`));
  assert.equal(mine.length, 1);
  const outsider = await as(U.outsider, () => q(`select id from chat_messages where search @@ websearch_to_tsquery('simple', 'headline')`));
  assert.equal(outsider.length, 0);
});

await test('chat v2: reactions follow conversation access; only your own can be removed', async () => {
  await as(U.editor, () => q(`insert into chat_reactions (message_id, emoji, conversation_id) values ($1, '👍', $2)`, [topMsg, dm]));
  const r = await one(`select conversation_id from chat_reactions where message_id = $1`, [topMsg]);
  assert.equal(r.conversation_id, dm);
  assert.equal((await as(U.copy, () => q(`select 1 from chat_reactions where message_id = $1`, [topMsg]))).length, 1);
  assert.equal((await as(U.outsider, () => q(`select 1 from chat_reactions where message_id = $1`, [topMsg]))).length, 0);
  await rejects(as(U.outsider, () => q(`insert into chat_reactions (message_id, emoji, conversation_id) values ($1, '👍', $2)`, [topMsg, dm])),
    /row-level security/);
  assert.equal((await as(U.copy, () => q(`delete from chat_reactions where message_id = $1 returning 1`, [topMsg]))).length, 0);
  assert.equal((await as(U.editor, () => q(`delete from chat_reactions where message_id = $1 returning 1`, [topMsg]))).length, 1);
});

await test('chat v2: presence and typing topics are limited to people who can open the chat', async () => {
  const typing = `pms-typing:${dm}`;
  assert.equal((await as(U.editor, () => one(`select private.can_use_realtime_topic('pms-online') ok`))).ok, true);
  assert.equal((await as(U.editor, () => one(`select private.can_use_realtime_topic($1) ok`, [typing]))).ok, true);
  assert.equal((await as(U.outsider, () => one(`select private.can_use_realtime_topic($1) ok`, [typing]))).ok, false);
  assert.equal((await as(U.outsider, () => one(`select private.can_use_realtime_topic('pms-typing:not-a-uuid') ok`))).ok, false);
  assert.equal((await as(U.sneaky, () => one(`select private.can_use_realtime_topic('pms-online') ok`))).ok, false);
  assert.ok(await one(`select 1 from pg_policies where schemaname = 'realtime' and tablename = 'messages'`));
});

await test('chat v2: retention purges old chat, read notifications and empty groups; keeps recent', async () => {
  const old = (await as(U.copy, () => one(`insert into chat_messages (conversation_id, body) values ($1, 'ancient') returning id`, [dm]))).id;
  await q(`update chat_messages set created_at = now() - interval '7 months' where id = $1`, [old]);
  const keep = (await as(U.copy, () => one(`insert into chat_messages (conversation_id, body) values ($1, 'recent') returning id`, [dm]))).id;
  const g = (await as(U.mgr1, () => one(`select create_group_chat('Empty soon', $1) id`, [[U.copy]]))).id;
  await q(`delete from chat_participants where conversation_id = $1`, [g]);
  const r = (await one(`select private.purge_old_data() r`)).r;
  assert.ok(r.chat_messages >= 1);
  assert.equal(r.empty_groups, 1);
  assert.equal((await q(`select 1 from chat_messages where id = $1`, [old])).length, 0);
  assert.equal((await q(`select 1 from chat_messages where id = $1`, [keep])).length, 1);
  await rejects(as(U.admin, () => q(`select private.purge_old_data()`)), /permission denied/);
});

await test('chat v2: usage and file clean-up are admin-only; keep_alive is public and harmless', async () => {
  const u = (await as(U.admin, () => one(`select admin_usage() u`))).u;
  assert.ok(u.db_bytes > 0);
  assert.equal(u.retention.chat_months, 6);
  await rejects(as(U.mgr1, () => q(`select admin_usage()`)), /Only admins/);
  await rejects(as(U.copy, () => q(`select * from chat_files_to_purge()`)), /Only admins/);
  await q(`insert into storage.objects (bucket_id, name, owner, metadata, created_at)
           values ('files', $1, $2, '{"size": 5000}', now() - interval '2 days')`, [`chat/${dm}/orphan.pdf`, U.copy]);
  const files = await as(U.admin, () => q(`select * from chat_files_to_purge()`));
  assert.ok(files.some((f) => f.name === `chat/${dm}/orphan.pdf`));
  assert.ok(!files.some((f) => f.name === `chat/${dm}/abc-photo.webp`), 'files still used by a message are kept');
  await db.exec(`set role anon`);
  try {
    assert.match((await one(`select keep_alive() k`)).k, /^ok:/);
  } finally {
    await db.exec(`reset role`);
  }
});

await test('stage dates: client manager re-plans a stage; tasks follow; launch date and delay update', async () => {
  const st8 = await one(`select id, due_date::text d from client_stages where client_id = $1 and position = 8`, [clientA]);
  const before = await one(`select launch_date::text l, original_launch_date::text o from clients where id = $1`, [clientA]);
  const later = (await one(`select add_working_days($1::date, 3)::text d`, [st8.d])).d;
  await rejects(as(U.mgr2, () => q(`select set_stage_dates($1, $2::date, $3::date)`, [st8.id, st8.d, later])), /manager or an admin/);
  await rejects(as(U.mgr1, () => q(`select set_stage_dates($1, $2::date, $3::date)`, [st8.id, later, st8.d])), /cannot be before/);
  await as(U.mgr1, () => q(`select set_stage_dates($1, $2::date, $3::date)`, [st8.id, st8.d, later]));
  const c = await one(`select launch_date::text l, original_launch_date::text o, delay_days from clients where id = $1`, [clientA]);
  assert.equal(c.l, later);
  assert.equal(c.o, before.o, 'original launch date kept');
  assert.equal(c.delay_days, 3);
  const open = await q(`select due_date::text d from tasks where client_stage_id = $1 and status <> 'done' and not is_recurring`, [st8.id]);
  assert.ok(open.length > 0 && open.every((t) => t.d === later), 'open tasks follow the new deadline');
  await rejects(as(U.copy, () => q(`select set_stage_dates($1, $2::date, $3::date)`, [st8.id, st8.d, later])), /manager or an admin/);
});

const dseTask = (no) =>
  one(`select tt.id, tt.department_id from template_tasks tt join template_stages s on s.id = tt.template_stage_id
    where s.template_id = $1 and tt.task_no = $2`, [tplId, no]);

await test('multi-department template task: one copy per department, shared group, own series', async () => {
  const editor = await dept('Editor');
  const designer = await dept('Designer');
  const t10 = await dseTask(10);
  const t23 = await dseTask(23);
  const extra10 = t10.department_id === editor ? designer : editor;
  const extra23 = t23.department_id === editor ? designer : editor;
  const byMember = await as(U.copy, () =>
    q(`update template_tasks set extra_department_ids = $1 where id = $2 returning id`, [[extra10], t10.id]));
  assert.equal(byMember.length, 0, 'members cannot edit templates');
  await as(U.admin, async () => {
    // Duplicates and the main department are dropped.
    await q(`update template_tasks set extra_department_ids = $1 where id = $2`, [[extra10, extra10, t10.department_id], t10.id]);
    await q(`update template_tasks set extra_department_ids = $1 where id = $2`, [[extra23], t23.id]);
  });
  assert.deepEqual((await one(`select extra_department_ids from template_tasks where id = $1`, [t10.id])).extra_department_ids, [extra10]);

  const today = (await one(`select next_working_day(ist_today())::text as d`)).d;
  const c = (await as(U.admin, () => one(`select create_client_from_template('Multi Dept', $1, $2::date, $3) as id`, [tplId, today, U.mgr1]))).id;
  assert.equal((await one(`select count(*)::int n from tasks where client_id = $1`, [c])).n, 26);

  const copies = await q(`select t.id, t.department_id, t.assignee_id, t.split_group, t.title,
      (select count(*)::int from task_checklist_items ci where ci.task_id = t.id) as items
    from tasks t where t.client_id = $1 and t.task_no = 10 order by t.split_group = t.id desc`, [c]);
  assert.equal(copies.length, 2);
  assert.equal(copies[0].split_group, copies[0].id, 'first copy starts the group');
  assert.equal(copies[1].split_group, copies[0].id);
  assert.deepEqual(copies.map((x) => x.department_id), [t10.department_id, extra10]);
  assert.equal(copies[1].assignee_id, extra10 === editor ? U.editor : U.am, 'extra copy goes to that department\'s default');
  assert.ok(copies.every((x) => x.items === 4), 'both copies get the checklist');

  const rec = await q(`select id, series_id, series_anchor::text a, due_date::text d from tasks where client_id = $1 and task_no = 23`, [c]);
  assert.equal(rec.length, 2);
  assert.ok(rec.every((x) => x.series_id === x.id && x.a === x.d), 'each copy repeats on its own series');

  // The editor (only on the extra copy) can see the client.
  if (extra10 === editor) {
    const seen = await as(U.editor, () => q(`select id from clients where id = $1`, [c]));
    assert.equal(seen.length, 1);
  }

  // The stage is done only when both copies are done.
  const stage = (await one(`select client_stage_id s from tasks where id = $1`, [copies[0].id])).s;
  await q(`update tasks set status = 'done', completed_at = now() where client_stage_id = $1 and id <> $2`, [stage, copies[1].id]);
  assert.notEqual((await one(`select status from client_stages where id = $1`, [stage])).status, 'done');
  await q(`update tasks set status = 'done', completed_at = now() where id = $1`, [copies[1].id]);
  assert.equal((await one(`select status from client_stages where id = $1`, [stage])).status, 'done');

  // Single-department template tasks are unchanged; copying a template keeps the extras.
  assert.equal((await one(`select count(*)::int n from tasks where client_id = $1 and task_no = 11`, [c])).n, 1);
  const copyTpl = (await as(U.admin, () => one(`select duplicate_template($1, 'DSE copy') as id`, [tplId]))).id;
  const kept = await one(`select tt.extra_department_ids from template_tasks tt join template_stages s on s.id = tt.template_stage_id
    where s.template_id = $1 and tt.task_no = 10`, [copyTpl]);
  assert.deepEqual(kept.extra_department_ids, [extra10]);

  // Deleting a department removes it from the lists.
  const tmp = (await as(U.admin, () => one(`insert into departments (name, position) values ('Temp Dept', 99) returning id`))).id;
  await as(U.admin, () => q(`update template_tasks set extra_department_ids = extra_department_ids || $1::uuid where id = $2`, [tmp, t10.id]));
  await as(U.admin, () => q(`delete from departments where id = $1`, [tmp]));
  assert.ok(!(await one(`select extra_department_ids from template_tasks where id = $1`, [t10.id])).extra_department_ids.includes(tmp));

  await as(U.admin, () => q(`update template_tasks set extra_department_ids = '{}' where id = any($1)`, [[t10.id, t23.id]]));
});

await test('custom task with extra departments; assigned_by recorded and protected', async () => {
  const designer = await dept('Designer');
  const editor = await dept('Editor');
  const t = await as(U.mgr1, () =>
    one(`select * from create_custom_task('Shoot reel', $1, p_department_id => $2, p_assignee_id => $3,
           p_checklist => array['Plan', ' '], p_extra_department_ids => array[$4::uuid, $2::uuid])`,
      [clientA, designer, U.copy, editor]));
  const group = await q(`select department_id, assignee_id, assigned_by, split_group,
      (select count(*)::int from task_checklist_items ci where ci.task_id = t.id) as items
    from tasks t where split_group = $1 order by id = $1 desc`, [t.id]);
  assert.equal(group.length, 2);
  assert.deepEqual(group.map((g) => [g.department_id, g.assignee_id]), [[designer, U.copy], [editor, U.editor]]);
  assert.ok(group.every((g) => g.assigned_by === U.mgr1 && g.items === 1));

  // Old-style call (no extras) still works and is not grouped.
  const solo = await as(U.mgr1, () => one(`select * from create_custom_task('Solo', $1, p_department_id => $2)`, [clientA, designer]));
  assert.equal(solo.split_group, null);

  // Template-created tasks were assigned by the admin who added the client.
  assert.equal((await one(`select count(*)::int n from tasks where client_id = $1 and assignee_id is not null
    and assigned_by is distinct from $2 and not is_custom`, [clientA, U.admin])).n, 0);

  // Reassigning records the manager; members cannot touch assigned_by.
  await as(U.mgr1, () => q(`update tasks set assignee_id = $1 where id = $2`, [U.am, solo.id]));
  assert.equal((await one(`select assigned_by from tasks where id = $1`, [solo.id])).assigned_by, U.mgr1);
  await rejects(as(U.copy, () => q(`update tasks set assigned_by = $1 where id = $2`, [U.copy, t.id])), /edit the title/);
  await as(U.mgr1, () => q(`update tasks set assigned_by = $1, split_group = null where id = $2`, [U.copy, t.id]));
  const kept = await one(`select assigned_by, split_group from tasks where id = $1`, [t.id]);
  assert.deepEqual(kept, { assigned_by: U.mgr1, split_group: t.id });
});

await test('task updates: assignee posts → assigner, client manager and own manager notified; replies reach the assignee', async () => {
  const task = await one(`select id, assigned_by from tasks where client_id = $1 and assignee_id = $2 and not is_custom limit 1`, [clientA, U.copy]);
  await q(`delete from notifications where type = 'task_comment'`);
  await as(U.copy, () => q(`insert into comments (task_id, client_id, body) values ($1, $2, 'Draft is ready, need the logo')`, [task.id, clientA]));
  let n = await q(`select user_id, title from notifications where type = 'task_comment' order by user_id`);
  // assigned_by = admin, client manager = mgr1, copy reports to mgr1 → admin + mgr1, once each.
  assert.deepEqual(n.map((x) => x.user_id).sort(), [U.admin, U.mgr1].sort());
  assert.ok(n.every((x) => /posted an update/.test(x.title)));

  await q(`delete from notifications where type = 'task_comment'`);
  await as(U.copy, () => q(`insert into comments (task_id, client_id, body, mentions) values ($1, $2, '@Manish see this', $3)`, [task.id, clientA, [U.mgr1]]));
  n = await q(`select user_id from notifications where type = 'task_comment'`);
  assert.deepEqual(n.map((x) => x.user_id), [U.admin], 'a mentioned person gets only the mention');

  await q(`delete from notifications where type = 'task_comment'`);
  await as(U.mgr1, () => q(`insert into comments (task_id, client_id, body) values ($1, $2, 'Logo sent')`, [task.id, clientA]));
  n = await q(`select user_id, title from notifications where type = 'task_comment'`);
  assert.deepEqual(n.map((x) => x.user_id), [U.copy]);
  assert.match(n[0].title, /replied on your task/);

  // Client thread messages and workflow comments do not create task_comment notices.
  await q(`delete from notifications where type = 'task_comment'`);
  await as(U.mgr1, () => q(`insert into comments (client_id, body) values ($1, 'Thread note')`, [clientA]));
  assert.equal((await one(`select count(*)::int n from notifications where type = 'task_comment'`)).n, 0);
});

await test('task requests: member asks, the right people decide, approval creates the task', async () => {
  const designer = await dept('Designer');
  const editor = await dept('Editor');
  const copywriter = await dept('Copywriter');
  await q(`delete from notifications where type like 'task_request%'`);
  await rejects(as(U.outsider, () => q(`select submit_task_request('X', $1, array[$2::uuid])`, [clientA, designer])), /clients you work on/);
  await rejects(as(U.copy, () => q(`select submit_task_request('X')`)), /client or a department/);

  const reqId = (await as(U.copy, () => one(
    `select submit_task_request('Carousel for launch', $1, array[$2::uuid, $3::uuid], 'Use the new photos',
       array['Hook slide', '  ', 'CTA slide'], ist_today() + 3, 'high') as id`, [clientA, designer, editor]))).id;
  const notified = await q(`select user_id from notifications where type = 'task_request'`);
  assert.deepEqual(notified.map((x) => x.user_id).sort(), [U.admin, U.mgr1].sort());
  const r = await one(`select pointers, department_ids, status from task_requests where id = $1`, [reqId]);
  assert.deepEqual(r, { pointers: ['Hook slide', 'CTA slide'], department_ids: [designer, editor], status: 'pending' });

  assert.equal((await as(U.outsider, () => q(`select id from task_requests`))).length, 0);
  assert.equal((await as(U.mgr2, () => q(`select id from task_requests`))).length, 0);
  assert.equal((await as(U.mgr1, () => q(`select id from task_requests`))).length, 1);
  await rejects(as(U.mgr2, () => q(`select decide_task_request($1, true)`, [reqId])), /can decide/);
  await rejects(as(U.copy, () => q(`select decide_task_request($1, true)`, [reqId])), /can decide/);
  await rejects(as(U.copy, () => q(`update task_requests set status = 'approved' where id = $1 returning id`, [reqId]))
    .then((rows) => { if (rows.length) throw new Error('allowed'); throw new Error('blocked'); }), /blocked|row-level/);

  const taskId = (await as(U.mgr1, () => one(`select decide_task_request($1, true, 'Go ahead') as id`, [reqId]))).id;
  const tasks = await q(`select department_id, assignee_id, priority, title,
      (select count(*)::int from task_checklist_items ci where ci.task_id = t.id) as items
    from tasks t where split_group = $1 order by id = $1 desc`, [taskId]);
  assert.deepEqual(tasks.map((x) => [x.department_id, x.assignee_id, x.priority, x.items]),
    [[designer, U.copy, 'high', 2], [editor, U.editor, 'high', 2]]);
  assert.deepEqual(await one(`select status, task_id, decided_by from task_requests where id = $1`, [reqId]),
    { status: 'approved', task_id: taskId, decided_by: U.mgr1 });
  assert.ok(await one(`select 1 from notifications where user_id = $1 and type = 'task_request_decided'`, [U.copy]));
  await rejects(as(U.admin, () => q(`select decide_task_request($1, false)`, [reqId])), /already approved/);

  // Team request (no client): the member's manager decides; another manager cannot.
  const team = (await as(U.copy, () => one(`select submit_task_request('Write brand voice doc', null, array[$1::uuid]) as id`, [copywriter]))).id;
  await rejects(as(U.mgr2, () => q(`select decide_task_request($1, false)`, [team])), /can decide/);
  await as(U.mgr1, () => q(`select decide_task_request($1, false, 'Not this month')`, [team]));
  assert.deepEqual(await one(`select status, decision_note from task_requests where id = $1`, [team]),
    { status: 'declined', decision_note: 'Not this month' });

  // The requester may withdraw only a pending request.
  const pending = (await as(U.copy, () => one(`select submit_task_request('Temp', $1) as id`, [clientA]))).id;
  assert.equal((await as(U.copy, () => q(`delete from task_requests where id = any($1) returning id`, [[pending, reqId]]))).length, 1);
});

await test('skipped/cancelled: managers only; closed like Done for stages, overdue, board and reports', async () => {
  const c = (await as(U.admin, () => one(`select create_client_from_template('Skip Test', $1, ist_today() - 60, $2) as id`, [tplId, U.mgr1]))).id;
  const offer = await one(`select t.id, t.assignee_id, t.client_stage_id s from tasks t where t.client_id = $1 and t.task_no = 5`, [c]);
  assert.equal(offer.assignee_id, U.am);

  await rejects(as(U.am, () => q(`select set_task_status($1, 'skipped')`, [offer.id])), /Ask your manager/);
  await as(U.mgr1, () => q(`select set_task_status($1, 'skipped', 'Client already has an offer')`, [offer.id]));
  const t = await one(`select status, completed_at from tasks where id = $1`, [offer.id]);
  assert.equal(t.status, 'skipped');
  assert.ok(t.completed_at, 'closed tasks get completed_at');
  assert.equal((await one(`select status from client_stages where id = $1`, [offer.s])).status, 'done', 'a skipped blocking task completes the stage');
  await rejects(as(U.am, () => q(`select set_task_status($1, 'in_progress')`, [offer.id])), /Only a manager can reopen/);

  // An overdue task, once cancelled, leaves every open/overdue count.
  const late = await one(`select t.id, t.client_stage_id s from tasks t where t.client_id = $1 and t.task_no = 10`, [c]);
  // Finishing stage 3 late shifted later stages forward; make this one overdue again.
  await q(`update tasks set due_date = ist_today() - 5 where id = $1`, [late.id]);
  const board = () => one(`select overdue_count, closed_other_count, done_count from board_cells where stage_id = $1`, [late.s]);
  const openFor = async (uid) =>
    (await as(U.admin, () => one(`select get_reports() r`))).r.workload.find((w) => w.id === uid);
  const before = await board();
  const amBefore = await openFor(U.am);
  await as(U.mgr1, () => q(`select set_task_status($1, 'cancelled')`, [late.id]));
  const after = await board();
  assert.equal(after.overdue_count, before.overdue_count - 1);
  assert.equal(after.closed_other_count, 1);
  assert.equal(after.done_count, before.done_count + 1, 'board progress counts it as finished');
  const amAfter = await openFor(U.am);
  assert.equal(amAfter.open, amBefore.open - 1);
  assert.equal(amAfter.overdue, amBefore.overdue - 1);
  assert.equal(amAfter.done_30d, amBefore.done_30d, 'Done stays real work only');
  assert.equal(amAfter.skipped_30d, amBefore.skipped_30d + 1);

  await q(`update tasks set overdue_notified_at = null where id = $1`, [late.id]);
  await q(`select private.generate_due_notifications()`);
  assert.equal((await one(`select count(*)::int n from notifications where type = 'task_overdue' and payload->>'task_id' = $1`, [late.id])).n, 0);

  // A manager can reopen; completed_at clears.
  await as(U.mgr1, () => q(`select set_task_status($1, 'in_progress')`, [late.id]));
  const reopened = await one(`select status, completed_at from tasks where id = $1`, [late.id]);
  assert.deepEqual(reopened, { status: 'in_progress', completed_at: null });
});

await test('fresh start: old unassigned tasks stay out of the overdue summary and reports until assigned', async () => {
  const c = (await as(U.admin, () => one(`select create_client_from_template('Old Client', $1, ist_today() - 60, $2) as id`, [tplId, U.mgr1]))).id;
  const old = await one(`select id from tasks where client_id = $1 and task_no = 11`, [c]);
  // Created before go-live, unassigned, overdue and waiting on the client: old data.
  await q(`update tasks set assignee_id = null, created_at = '2026-11-27', due_date = ist_today() - 3, status = 'waiting_on_client',
           waiting_since = now() - interval '2 days', client_wait_days = 4 where id = $1`, [old.id]);
  const summaryFor = async (uid) =>
    (await one(`select coalesce((select (payload->>'count')::int from notifications where user_id = $1 and type = 'overdue_summary'
                order by created_at desc limit 1), 0) n`, [uid])).n;
  const waitingFor = async () => (await as(U.admin, () => one(`select get_reports() r`))).r.waiting.find((w) => w.id === c);

  assert.equal(await waitingFor(), undefined, 'old unassigned waiting time is not reported');
  await q(`update tasks set status = 'in_progress', waiting_since = null where id = $1`, [old.id]);
  await q(`delete from notifications where type = 'overdue_summary'`);
  await q(`select private.generate_manager_overdue_summary()`);
  const before = await summaryFor(U.mgr1);

  // Assigning it makes it live work again.
  await q(`update tasks set assignee_id = $2 where id = $1`, [old.id, U.am]);
  await q(`delete from notifications where type = 'overdue_summary'`);
  await q(`select private.generate_manager_overdue_summary()`);
  assert.equal(await summaryFor(U.mgr1), before + 1, 'the assigned old task now counts as overdue');
  assert.ok(await waitingFor(), 'its client wait days now count');
});

await test('support requests: ask on your own task, the person asked answers, accepting creates a linked task', async () => {
  const c = (await as(U.admin, () => one(`select create_client_from_template('Support Co', $1, ist_today() - 5, $2) as id`, [tplId, U.mgr1]))).id;
  const stage = await one(`select id, status from client_stages where client_id = $1 and position = 3`, [c]);
  const mine = (await as(U.mgr1, () => one(
    `select (create_custom_task('Write hooks', $1, $2, null, $3, ist_today() + 5)).id as id`, [c, stage.id, U.copy]))).id;
  await q(`delete from notifications where type like 'support_request%'`);

  await rejects(as(U.am, () => q(`select submit_support_request($1, $2, 'help')`, [mine, U.outsider])), /your own tasks/);
  await rejects(as(U.copy, () => q(`select submit_support_request($1, $2, 'help')`, [mine, U.copy])), /someone else/);
  await rejects(as(U.copy, () => q(`select submit_support_request($1, $2, '  ')`, [mine, U.outsider])), /what help/);
  await rejects(as(U.copy, () => q(`select submit_support_request($1, $2, 'help', ist_today() - 1)`, [mine, U.outsider])), /later date/);

  const reqId = (await as(U.copy, () => one(
    `select submit_support_request($1, $2, 'Need 5 hook ideas', ist_today() + 2) as id`, [mine, U.outsider]))).id;
  await rejects(as(U.copy, () => q(`select submit_support_request($1, $2, 'again')`, [mine, U.outsider])), /already asked/);
  const notes = await q(`select user_id, type from notifications where type like 'support_request%' order by type`);
  assert.deepEqual(notes.map((n) => [n.type, n.user_id]), [['support_request', U.outsider], ['support_request_info', U.mgr1]]);

  // The person asked can't read the task yet, but the list shows its title and client.
  assert.equal((await as(U.outsider, () => q(`select id from tasks where id = $1`, [mine]))).length, 0);
  const listed = await as(U.outsider, () => q(`select task_title, client_name, requester_name, status from list_support_requests()`));
  assert.deepEqual(listed, [{ task_title: 'Write hooks', client_name: 'Support Co', requester_name: 'Chirag Copy', status: 'pending' }]);
  assert.equal((await as(U.am, () => q(`select id from list_support_requests()`))).length, 0, 'others do not see it');
  assert.equal((await as(U.am, () => q(`select id from support_requests`))).length, 0);

  await rejects(as(U.copy, () => q(`select decide_support_request($1, true)`, [reqId])), /person asked/);
  await rejects(as(U.copy, () => q(`update support_requests set status = 'accepted' where id = $1 returning id`, [reqId]))
    .then((rows) => { if (rows.length) throw new Error('allowed'); throw new Error('blocked'); }), /blocked|row-level|permission/);

  const taskId = (await as(U.outsider, () => one(`select decide_support_request($1, true, 'On it') as id`, [reqId]))).id;
  const t = await one(`select title, client_id, client_stage_id, assignee_id, assigned_by, blocks_stage, is_custom, priority, due_date = ist_today() + 2 as due_ok
    from tasks where id = $1`, [taskId]);
  assert.deepEqual(t, { title: 'Support: Write hooks', client_id: c, client_stage_id: stage.id, assignee_id: U.outsider,
    assigned_by: U.copy, blocks_stage: false, is_custom: true, priority: 'high', due_ok: true });
  assert.equal((await one(`select status from client_stages where id = $1`, [stage.id])).status, stage.status, 'the stage is untouched');
  assert.deepEqual(await one(`select status, support_task_id, decision_note from support_requests where id = $1`, [reqId]),
    { status: 'accepted', support_task_id: taskId, decision_note: 'On it' });
  assert.ok(await one(`select 1 from notifications where user_id = $1 and type = 'support_request_decided'`, [U.copy]));
  assert.equal((await as(U.outsider, () => q(`select id from tasks where id = $1`, [mine]))).length, 1, 'now they can open the original task');
  await rejects(as(U.outsider, () => q(`select decide_support_request($1, false)`, [reqId])), /already accepted/);

  // Declining keeps the note; no task is created.
  const ask2 = (await as(U.copy, () => one(`select submit_support_request($1, $2, 'Cut a reel') as id`, [mine, U.editor]))).id;
  assert.equal((await as(U.editor, () => one(`select decide_support_request($1, false, 'Busy this week') as id`, [ask2]))).id, null);
  assert.deepEqual(await one(`select status, decision_note, support_task_id from support_requests where id = $1`, [ask2]),
    { status: 'declined', decision_note: 'Busy this week', support_task_id: null });

  // The requester may withdraw only a pending request.
  const ask3 = (await as(U.copy, () => one(`select submit_support_request($1, $2, 'Review copy') as id`, [mine, U.am]))).id;
  assert.equal((await as(U.copy, () => q(`delete from support_requests where id = any($1) returning id`, [[ask3, reqId]]))).length, 1);

  // Closed tasks can't get new requests.
  await as(U.mgr1, () => q(`select set_task_status($1, 'cancelled')`, [mine]));
  await rejects(as(U.copy, () => q(`select submit_support_request($1, $2, 'late')`, [mine, U.am])), /already closed/);
});

await test('client type and business: saved on create, editable by the manager, only gold or diamond', async () => {
  const c = (await as(U.admin, () => one(
    `select create_client_from_template('Typed Co', $1, ist_today(), $2, p_business => '  Online yoga coaching ', p_client_type => 'diamond') as id`,
    [tplId, U.mgr1]))).id;
  assert.deepEqual(await one(`select business, client_type, package, notes from clients where id = $1`, [c]),
    { business: 'Online yoga coaching', client_type: 'diamond', package: null, notes: null });
  assert.equal((await one(`select count(*)::int n from tasks where client_id = $1`, [c])).n > 0, true, 'tasks are still created');
  await rejects(as(U.admin, () => q(`select create_client_from_template('Bad Co', $1, ist_today(), p_client_type => 'silver')`, [tplId])), /client_type/);
  await as(U.mgr1, () => q(`update clients set client_type = 'gold', business = 'Yoga' where id = $1`, [c]));
  assert.equal((await one(`select client_type from clients where id = $1`, [c])).client_type, 'gold');
  // The old four-argument call (used by import_client) still works.
  assert.ok((await as(U.admin, () => one(`select create_client_from_template('Plain Co', $1, ist_today(), $2) as id`, [tplId, U.mgr1]))).id);
});

await test('new client tasks: department default person, else its only active member, else unassigned', async () => {
  const mk = async (name) => (await one(`insert into departments (name, position) values ($1, 50) returning id`, [name])).id;
  const solo = await mk('Solo Dept');
  const pair = await mk('Pair Dept');
  await q(`insert into department_members (department_id, user_id) values ($1, $2), ($3, $2), ($3, $4)`, [solo, U.am, pair, U.copy]);
  const who = async (d) => (await one(`select private.department_assignee($1) as id`, [d])).id;
  assert.equal(await who(solo), U.am, 'the only member');
  assert.equal(await who(pair), null, 'two members and no default: unassigned');
  await q(`update departments set default_user_id = $2 where id = $1`, [pair, U.copy]);
  assert.equal(await who(pair), U.copy, 'the default person wins');
  // An inactive member doesn't count: one active member left means that member.
  await addUser('00000000-0000-0000-0000-0000000000c1', 'gone@bc.test', 'member', 'Gone Member');
  await q(`update profiles set is_active = false where id = '00000000-0000-0000-0000-0000000000c1'`);
  await q(`insert into department_members (department_id, user_id) values ($1, '00000000-0000-0000-0000-0000000000c1')`, [solo]);
  assert.equal(await who(solo), U.am);

  // Through client creation: a template task of the solo department goes to its member.
  const tt = await one(`select tt.id, tt.department_id from template_tasks tt join template_stages s on s.id = tt.template_stage_id
    where s.template_id = $1 and tt.task_no = 9`, [tplId]);
  await q(`update template_tasks set department_id = $2 where id = $1`, [tt.id, solo]);
  const c = (await as(U.admin, () => one(`select create_client_from_template('Solo Co', $1, ist_today(), $2) as id`, [tplId, U.mgr1]))).id;
  assert.equal((await one(`select assignee_id from tasks where client_id = $1 and task_no = 9`, [c])).assignee_id, U.am);
  await q(`update template_tasks set department_id = $2 where id = $1`, [tt.id, tt.department_id]);
});

await test('import plans: admin only, every change re-checked, all or nothing, no date shifts, undo', async () => {
  const c = (await as(U.admin, () => one(`select create_client_from_template('Import Co', $1, ist_today() - 40, $2) as id`, [tplId, U.mgr1]))).id;
  const other = (await as(U.admin, () => one(`select create_client_from_template('Other Co', $1, ist_today() - 40, $2) as id`, [tplId, U.mgr1]))).id;
  const task = (no, client = c) => one(`select id, status::text, title, client_stage_id from tasks where client_id = $1 and task_no = $2 and coalesce(occurrence, 1) = 1`, [client, no]);
  const brain = await task(3); // the only task holding stage 2 open
  const offer = await task(5);
  const stageDates = () => q(`select id, start_date::text, due_date::text from client_stages where client_id = $1 order by position`, [c]);
  const datesBefore = await stageDates();
  const deploy = (ops, who = U.admin) => as(who, () => one(`select apply_import_plan($1, $2::jsonb, 'tab.csv', 'test') as id`, [c, JSON.stringify(ops)]));
  const upd = (t, fields, values) => ({ kind: 'update_task', task_id: t.id, expected_status: t.status, set_fields: fields, ...values });

  await rejects(deploy([upd(brain, ['status'], { status: 'done' })], U.mgr1), /Only admins/);
  // Each bad change stops the whole plan; the first (valid) change is not kept.
  const good = upd(brain, ['status'], { status: 'done' });
  await rejects(deploy([good, upd(offer, ['assignee'], { assignee_email: 'nobody@bc.test' })]), /No active user/);
  await rejects(deploy([good, upd(offer, ['due_date'], { due_date: '20261-12-20' })]), /YYYY-MM-DD/);
  await rejects(deploy([good, upd(offer, ['link'], { link: 'drive folder' })]), /http/);
  await rejects(deploy([good, upd(offer, ['status'], { status: 'finished' })]), /Unknown status/);
  await rejects(deploy([good, upd(await task(5, other), ['status'], { status: 'done' })]), /not one of/);
  await rejects(deploy([good, { ...upd(offer, ['status'], { status: 'done' }), expected_status: 'in_review' }]), /changed since the analysis/);
  await rejects(deploy([good, good]), /changed twice/);
  assert.equal((await task(3)).status, brain.status, 'nothing deployed after a refused plan');

  const runId = (await deploy([
    upd(brain, ['status', 'assignee', 'due_date', 'link', 'note'], {
      status: 'done', assignee_email: 'copy@bc.test', due_date: '2026-11-03', link: 'https://example.com/brief', note: 'Remarks (sheet): call notes',
    }),
    upd(offer, ['status'], { status: 'in_progress' }),
    { kind: 'create_task', title: '2nd Shoot', stage_position: 4, department: 'Designer', status: 'todo',
      assignee_email: 'editor@bc.test', due_date: null, link: null, note: 'From the sheet' },
    { kind: 'set_launch_date', date: '2026-12-31' },
  ])).id;

  const b = await one(`select status::text, assignee_id, due_date::text, submission_url, description, completed_at from tasks where id = $1`, [brain.id]);
  assert.deepEqual([b.status, b.assignee_id, b.due_date, b.submission_url], ['done', U.copy, '2026-11-03', 'https://example.com/brief']);
  assert.match(b.description, /call notes/);
  assert.equal(new Date(b.completed_at).toISOString().slice(0, 10), '2026-11-03', 'completed on its date, not today');
  const st2 = await one(`select status::text, completed_at from client_stages where id = $1`, [brain.client_stage_id]);
  assert.equal(st2.status, 'done');
  assert.equal(new Date(st2.completed_at).toISOString().slice(0, 10), '2026-11-03', 'stage dated by its task');
  const created = await one(`select is_custom, blocks_stage, assignee_id, title from tasks where client_id = $1 and title = '2nd Shoot'`, [c]);
  assert.deepEqual(created, { is_custom: true, blocks_stage: false, assignee_id: U.editor, title: '2nd Shoot' });
  assert.equal((await one(`select launch_date::text from clients where id = $1`, [c])).launch_date, '2026-12-31');
  const datesAfter = await stageDates();
  assert.deepEqual(datesAfter.slice(0, 7), datesBefore.slice(0, 7), 'finishing a late stage moved no dates');
  assert.equal((await one(`select count(*)::int n from notifications where payload->>'task_id' = $1`, [brain.id])).n, 0, 'no alert per change');
  assert.equal((await as(U.mgr1, () => q(`select id from import_runs`))).length, 0, 'only admins see import history');

  // A second import, then undo: the newer one goes first; a task changed after the import is kept.
  const offer2 = await task(5);
  const run2 = (await deploy([upd(offer2, ['status'], { status: 'done' })])).id;
  await rejects(as(U.admin, () => q(`select undo_import_run($1)`, [runId])), /newer import/);
  await as(U.admin, () => q(`select undo_import_run($1)`, [run2]));
  assert.equal((await task(5)).status, 'in_progress', 'undo restored the previous status');
  await q(`update tasks set due_date = '2026-11-05' where id = $1`, [brain.id]); // someone edits it after the import
  const report = (await as(U.admin, () => one(`select undo_import_run($1) as r`, [runId]))).r;
  assert.deepEqual(report.kept_because_changed, [brain.title]);
  assert.equal(report.removed, 1, 'the untouched new task is removed');
  assert.equal((await task(5)).status, 'todo');
  assert.equal((await one(`select status::text from tasks where id = $1`, [brain.id])).status, 'done', 'the edited task is left alone');
  assert.equal((await one(`select launch_date::text from clients where id = $1`, [c])).launch_date, datesBefore[7].due_date);
  await rejects(as(U.admin, () => q(`select undo_import_run($1)`, [runId])), /already undone/);
});

await test('alert pop-ups: own devices, muted types skipped, admin edits anyone, never blocks the alert', async () => {
  // Record the calls pg_net would make; invoke_edge_function needs its two Vault secrets.
  await db.exec(`
    create table net.calls (url text, body jsonb);
    create or replace function net.http_post(url text, headers jsonb, body jsonb, timeout_milliseconds int)
    returns bigint language plpgsql as $f$ begin insert into net.calls values (url, body); return 1; end $f$;
    select vault.create_secret('https://proj.supabase.test', 'project_url');
    select vault.create_secret('s3cret', 'cron_secret');`);
  const calls = async () => (await q(`select url, body->>'notification_id' as id from net.calls`)).map((r) => [r.url, r.id]);
  const notify = async (uid, type) => {
    await q(`select private.notify($1, $2, 'T', 'B', '/x')`, [uid, type]);
    return (await one(`select id from notifications where user_id = $1 and type = $2 order by created_at desc limit 1`, [uid, type])).id;
  };
  const device = (n) => [`https://fcm.googleapis.com/fcm/send/dev${n}`, 'BPk3y', 'AuTh'];
  try {
    await rejects(q(`select save_push_subscription($1, $2, $3)`, device(1)), /Not signed in/);
    await rejects(as(U.copy, () => q(`select save_push_subscription('http://evil.test/x', 'k', 'a')`)), /Invalid push/);
    await as(U.copy, () => q(`select save_push_subscription($1, $2, $3, 'Chrome')`, device(1)));
    assert.equal((await as(U.copy, () => q(`select * from push_subscriptions`))).length, 0, 'devices are not readable from the app');

    const n1 = await notify(U.copy, 'task_assigned');
    assert.deepEqual(await calls(), [['https://proj.supabase.test/functions/v1/send-push', n1]]);
    await notify(U.editor, 'task_assigned'); // no device: nothing sent
    assert.equal((await calls()).length, 1);

    await as(U.copy, () => q(`select set_popup_mutes($1, array['task_comment','task_comment'])`, [U.copy]));
    assert.deepEqual((await one(`select popup_mutes from profiles where id = $1`, [U.copy])).popup_mutes, ['task_comment']);
    await notify(U.copy, 'task_comment');
    assert.equal((await calls()).length, 1, 'a muted type is not pushed');
    await rejects(as(U.copy, () => q(`select set_popup_mutes($1, '{}')`, [U.editor])), /Only admins/);
    await rejects(as(U.mgr1, () => q(`select set_popup_mutes($1, '{}')`, [U.copy])), /Only admins/);
    await rejects(as(U.copy, () => q(`select set_popup_mutes($1, array['x; drop'])`, [U.copy])), /Invalid alert types/);
    await as(U.admin, () => q(`select set_popup_mutes($1, '{}')`, [U.copy]));
    const n2 = await notify(U.copy, 'task_comment');
    assert.equal((await calls()).at(-1)[1], n2, 'unmuted by the admin');

    // The same browser signed in as someone else moves to them.
    await as(U.editor, () => q(`select save_push_subscription($1, $2, $3)`, device(1)));
    assert.equal((await one(`select user_id from push_subscriptions`)).user_id, U.editor);
    await as(U.copy, () => q(`select remove_push_subscription($1)`, [device(1)[0]]));
    assert.equal((await one(`select count(*)::int n from push_subscriptions`)).n, 1, 'only the owner can remove it');

    // A failing push call never stops the alert from being saved.
    await db.exec(`create or replace function net.http_post(url text, headers jsonb, body jsonb, timeout_milliseconds int)
      returns bigint language plpgsql as $f$ begin raise exception 'pg_net down'; end $f$;`);
    const before = (await one(`select count(*)::int n from notifications where user_id = $1`, [U.editor])).n;
    await notify(U.editor, 'mention');
    assert.equal((await one(`select count(*)::int n from notifications where user_id = $1`, [U.editor])).n, before + 1);

    await as(U.editor, () => q(`select send_test_popup()`));
    assert.equal((await one(`select type from notifications where user_id = $1 order by created_at desc limit 1`, [U.editor])).type, 'test_popup');
    await as(U.editor, () => q(`select remove_push_subscription($1)`, [device(1)[0]]));
    assert.equal((await one(`select count(*)::int n from push_subscriptions`)).n, 0);
  } finally {
    await db.exec(`
      create or replace function net.http_post(url text, headers jsonb, body jsonb, timeout_milliseconds int)
      returns bigint language sql as $f$ select 1::bigint $f$;
      drop table net.calls;
      delete from vault.secrets where name in ('project_url', 'cron_secret');
      update profiles set popup_mutes = '{}';`);
  }
});

await test('super user: sees and runs every client and task, deletes nothing, no vault, no admin', async () => {
  const su = '00000000-0000-0000-0000-00000000005a';
  await addUser(su, 'super@bc.test', 'super_user', 'Sara Super');
  const me = (sql, params) => as(su, () => q(sql, params));
  const total = async (t) => (await one(`select count(*)::int n from ${t}`)).n;
  for (const t of ['tasks', 'clients', 'templates'])
    assert.equal((await me(`select count(*)::int n from ${t}`))[0].n, await total(t), `sees all ${t}`);

  // Adds a client (the form sends the person adding it as manager), edits it and moves a stage.
  const tpl = (await one(`select id from templates where name = 'Digital Sales Engine'`)).id;
  const mine = (await me(`select create_client_from_template('Super Co', $1, '2027-01-04', $2) as id`, [tpl, su]))[0].id;
  for (const id of [clientA, mine]) {
    assert.equal((await me(`update clients set notes = 'by super' where id = $1 returning id`, [id])).length, 1);
    const st = await one(`select id, start_date::text s, due_date::text d from client_stages where client_id = $1 order by position limit 1`, [id]);
    await me(`select set_stage_dates($1, $2, $3, false)`, [st.id, st.s, st.d]);
  }
  // Gives a task to anyone, on any client or team, and reassigns and closes other people's tasks.
  const custom = (await me(`select (create_custom_task('Super task', p_client_id => $1, p_assignee_id => $2, p_checklist => array['a'])).id`, [clientA, U.editor]))[0].id;
  const dept = (await one(`select id from departments order by position limit 1`)).id;
  const team = (await me(`select (create_custom_task('Super team task', p_department_id => $1)).id`, [dept]))[0].id;
  assert.equal((await me(`update tasks set assignee_id = $2 where id = $1 returning id`, [custom, U.copy])).length, 1);
  await me(`select set_task_status($1, 'done')`, [team]);
  await me(`select get_reports()`);
  assert.equal((await me(`select count(*)::int n from chat_conversations where kind = 'department'`))[0].n,
    (await one(`select count(*)::int n from chat_conversations where kind = 'department'`)).n, 'every department chat');

  // Deletes nothing that is not their own.
  const note = (await as(U.copy, () => q(`insert into comments (task_id, client_id, author_id, body) values ($1, $2, $3, 'hi') returning id`, [custom, clientA, U.copy])))[0].id;
  const own = (await me(`insert into comments (task_id, client_id, author_id, body) values ($1, $2, $3, 'mine') returning id`, [custom, clientA, su]))[0].id;
  for (const [t, id] of [['tasks', custom], ['tasks', team], ['clients', mine], ['clients', clientA], ['comments', note], ['departments', dept], ['templates', tpl]])
    assert.equal((await me(`delete from ${t} where id = $1 returning id`, [id])).length, 0, `cannot delete from ${t}`);
  assert.equal((await me(`delete from task_checklist_items where task_id = $1 returning id`, [custom])).length, 0, 'not on someone else\'s task');
  assert.equal((await me(`delete from comments where id = $1 returning id`, [own])).length, 1, 'own comment');

  // No passwords, not even for a client they manage.
  const cred = (await as(U.admin, () => q(`select save_client_credential($1, 'Meta', 'x', 'pw') as id`, [mine])))[0].id;
  assert.equal((await me(`select id from client_credentials`)).length, 0);
  assert.equal((await me(`select id from credential_reveals`)).length, 0);
  for (const sql of [`select save_client_credential('${mine}', 'Ads', 'y', 'pw')`, `select reveal_client_credential('${cred}')`, `select delete_client_credential('${cred}')`])
    await rejects(me(sql), /./);

  // No admin powers.
  await rejects(me(`insert into departments (name) values ('Nope')`), /row-level security/);
  await rejects(me(`insert into templates (name) values ('Nope')`), /row-level security/);
  assert.equal((await me(`update departments set name = 'Nope' where id = $1 returning id`, [dept])).length, 0);
  assert.equal((await me(`update template_tasks set title = 'Nope' returning id`)).length, 0);
  assert.equal((await me(`update profiles set role = 'admin' where id = $1 returning id`, [su])).length, 0);
  await rejects(me(`select set_popup_mutes($1, '{}')`, [U.copy]), /Only admins/);
  await rejects(me(`select admin_usage()`), /./);

  // An admin moves people in and out of the role; it takes effect at once.
  await as(U.admin, () => q(`update profiles set role = 'member' where id = $1`, [su]));
  assert.ok((await me(`select count(*)::int n from tasks`))[0].n < (await total('tasks')), 'back to member: no longer sees everything');
  assert.equal((await me(`update clients set notes = 'x' where id = $1 returning id`, [clientA])).length, 0);
  await as(U.admin, () => q(`update profiles set role = 'super_user' where id = $1`, [su]));
  assert.equal((await me(`select count(*)::int n from tasks`))[0].n, await total('tasks'));

  // Managers keep exactly what they had: only their own clients, and their own custom tasks can be deleted.
  assert.equal((await as(U.mgr2, () => q(`update clients set notes = 'x' where id = $1 returning id`, [mine]))).length, 0);
  assert.equal((await as(U.admin, () => q(`delete from tasks where id = any($1) returning id`, [[custom, team]]))).length, 2);
});

await test('review alerts skip a manager who was moved to member or deactivated; admins get them instead', async () => {
  const boss = '00000000-0000-0000-0000-00000000005b';
  const worker = '00000000-0000-0000-0000-00000000005c';
  await addUser(boss, 'boss@bc.test', 'super_user', 'Bela Boss');
  await addUser(worker, 'worker@bc.test', 'member', 'Wasim Worker');
  await q(`update profiles set reports_to = $1 where id = $2`, [boss, worker]);
  const dept = (await one(`select id from departments order by position limit 1`)).id;
  const { id } = (await as(U.admin, () => one(`select (create_custom_task('Review me', p_department_id => $1, p_assignee_id => $2, p_needs_review => true)).id`, [dept, worker])));
  const reviewers = async () => (await q(`select * from private.task_reviewers($1) as uid`, [id])).map((r) => r.uid);
  assert.deepEqual(await reviewers(), [boss]);
  const admins = (await q(`select id from profiles where role = 'admin' and is_active`)).map((r) => r.id);
  await q(`update profiles set role = 'member' where id = $1`, [boss]);
  assert.deepEqual((await reviewers()).sort(), admins.sort());
  await q(`update profiles set role = 'manager', is_active = false where id = $1`, [boss]);
  assert.deepEqual((await reviewers()).sort(), admins.sort());
  await q(`update profiles set is_active = true where id = $1`, [boss]);
  await as(worker, () => q(`select set_task_status($1, 'in_review', null, 'https://x.test')`, [id]));
  assert.equal((await q(`select 1 from notifications where user_id = $1 and type = 'review_requested'`, [boss])).length, 1);
  await q(`delete from tasks where id = $1`, [id]);
});

await test('SQL Editor bundle is up to date with the migrations', async () => {
  const onDisk = readFileSync(join(setupDir, bundleFileName()), 'utf8');
  assert.equal(onDisk, buildBundle().sql, 'supabase/setup/full_setup.sql is stale: run npm run sql:bundle');
});

await test('SQL Editor bundle applies cleanly to a fresh project and refuses to run twice', async () => {
  const fresh = new PGlite();
  await fresh.exec(readFileSync(join(root, 'supabase', 'tests', 'stubs.sql'), 'utf8'));
  // Platform extensions are stubbed in PGlite.
  const sql = buildBundle().sql.replace(/^create extension .*$/gm, '');
  await fresh.exec(sql);
  const applied = (await fresh.query(`select count(*)::int n from private.applied_migrations`)).rows[0].n;
  assert.equal(applied, buildBundle().files.length);
  const tasks = (await fresh.query(`select count(*)::int n from template_tasks`)).rows[0].n;
  assert.equal(tasks, 48);
  await rejects(fresh.exec(sql), /already applied/);
  // The SQL Editor ends a failed run's transaction; do the same here.
  await fresh.exec('rollback');
  // The failed second run rolled back completely.
  const after = (await fresh.query(`select count(*)::int n from template_tasks`)).rows[0].n;
  assert.equal(after, 48);
  await fresh.close();
});

console.log(`\n${passed} passed, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
