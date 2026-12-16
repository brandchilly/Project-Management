-- BrandChilly PMS: sheet task import, step B2 pre-check. READ-ONLY: it changes nothing.
--
-- 1. Paste into the Supabase SQL Editor and Run.
-- 2. Make sure every row is shown (if the editor offers a row limit, choose "No limit").
--    Every row carries total_rows, so a cut-off export is caught.
-- 3. Results > Export > Download CSV. Save it as supabase/setup/sheet_precheck.csv
--    (git-ignored: it holds client data). Don't paste it into chat.
--
-- Sections:
--   0 meta     today (IST) and whether the Skipped/Cancelled update is applied
--   1 client   every client: dates, manager, lifecycle
--   2 person   every login: email, role, active, reports_to, departments
--   3 department  names, default person, members (milestone -> department map)
--   4 stage    every client stage: dates and status
--   5 task     every client task as it is now (the rows the sheet will be matched against)
--   6 changed  every task change made by a person since that client was imported
--              (scheduled jobs are excluded); the sheet would overwrite these

select section, client, ref, detail::text as detail, count(*) over () as total_rows
from (
  select '0 meta' as section, '' as client, 'today' as ref,
         jsonb_build_object(
           'ist_today', public.ist_today(),
           'last_migration', (select max(version) from private.applied_migrations),
           'skipped_cancelled_applied',
             exists (select 1 from private.applied_migrations where version = '20261204001700')) as detail

  union all
  select '1 client', c.name, c.id::text,
         jsonb_build_object(
           'service', c.service, 'lifecycle', c.lifecycle,
           'onboarding_date', c.onboarding_date, 'launch_date', c.launch_date,
           'original_launch_date', c.original_launch_date, 'delay_days', c.delay_days,
           'manager', m.email, 'template', tp.name, 'created_at', c.created_at)
  from public.clients c
  left join public.profiles m on m.id = c.manager_id
  left join public.templates tp on tp.id = c.template_id

  union all
  select '2 person', '', p.full_name,
         jsonb_build_object(
           'id', p.id, 'email', p.email, 'role', p.role, 'active', p.is_active,
           'reports_to', r.email,
           'departments', (select jsonb_agg(d.name order by d.position)
                           from public.department_members dm
                           join public.departments d on d.id = dm.department_id
                           where dm.user_id = p.id))
  from public.profiles p
  left join public.profiles r on r.id = p.reports_to

  union all
  select '3 department', '', d.name,
         jsonb_build_object(
           'id', d.id, 'position', d.position, 'default_person', dp.email,
           'members', (select jsonb_agg(p.email order by p.email)
                       from public.department_members dm
                       join public.profiles p on p.id = dm.user_id
                       where dm.department_id = d.id))
  from public.departments d
  left join public.profiles dp on dp.id = d.default_user_id

  union all
  select '4 stage', c.name, lpad(s.position::text, 2, '0'),
         jsonb_build_object(
           'id', s.id, 'name', s.name, 'post_launch', s.is_post_launch,
           'start_date', s.start_date, 'due_date', s.due_date,
           'original_due_date', s.original_due_date, 'status', s.status,
           'completed_at', s.completed_at, 'slip_days', s.slip_days)
  from public.client_stages s
  join public.clients c on c.id = s.client_id

  union all
  select '5 task', c.name,
         lpad(coalesce(t.task_no, 0)::text, 3, '0') || '.' || lpad(coalesce(t.occurrence, 1)::text, 3, '0'),
         jsonb_build_object(
           'id', t.id, 'task_no', t.task_no, 'title', t.title, 'milestone', t.milestone,
           'stage', s.position, 'department', d.name, 'assignee', a.email,
           'status', t.status, 'due_date', t.due_date, 'original_due_date', t.original_due_date,
           'completed_at', t.completed_at, 'is_custom', t.is_custom,
           'from_template', t.template_task_id is not null,
           'recurring', t.recurrence, 'series_id', t.series_id, 'occurrence', t.occurrence,
           'has_link', t.submission_url is not null, 'has_description', coalesce(t.description, '') <> '',
           'split_group', t.split_group, 'updated_at', t.updated_at)
  from public.tasks t
  join public.clients c on c.id = t.client_id
  left join public.client_stages s on s.id = t.client_stage_id
  left join public.departments d on d.id = t.department_id
  left join public.profiles a on a.id = t.assignee_id

  union all
  select '6 changed', c.name,
         to_char(l.created_at at time zone 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI:SS'),
         jsonb_build_object(
           'by', p.email, 'action', l.action, 'task_id', l.entity_id,
           'task', coalesce(t.title, l.diff ->> 'title'),
           'fields', case when l.action = 'update'
                          then (select jsonb_agg(k order by k) from jsonb_object_keys(l.diff) k) end)
  from public.activity_log l
  join public.clients c on c.id = l.client_id
  left join public.profiles p on p.id = l.actor_id
  left join public.tasks t on t.id = l.entity_id
  where l.entity = 'tasks'
    and l.actor_id is not null
    and l.created_at > c.created_at
) x
order by section, client, ref;
