-- BrandChilly PMS: one-time update of the standard tasks from the team sheet (17-12-2026).
-- Paste into Supabase > SQL Editor and click Run. A second run is refused. Runs in one transaction:
-- if anything fails (a department or person not found), nothing is applied.
--
-- Every service (Digital Sales Engine, Personal Branding):
--  1. Departments: Brainstorming and Client Testimonials -> Foundation; Brand Color Theme -> Content;
--     Access Request Domain -> Tech; Client Photos -> Media; Access Requests IG / Meta / FB -> Advertising.
--     Existing clients' open tasks (and the latest copy of a repeating one) follow; people unchanged.
--  2. New task in Onboarding, after the call: "Client Contact Details – WhatsApp No. & Email ID"
--     (Foundation, onboarding day, depends on the client, holds the stage). New clients only.
--  3. Monthly Performance Review is removed: new clients don't get it; existing clients' open copies
--     are Cancelled (history kept) and no further monthly copies are created.
--  4. Default people: Foundation Saurabh, Content Alok, Tech Tushar, Media Rudra, Advertising Priyansh.

begin;

create schema if not exists private;
create table if not exists private.applied_migrations (
  version text primary key,
  name text not null,
  applied_at timestamptz not null default now()
);

do $$ begin
  if exists (select 1 from private.applied_migrations where version = 'standard_tasks_update_2026-12-17') then
    raise exception 'The standard task update of 17-12-2026 is already applied.';
  end if;
end $$;

create temp table dept_map (task_no int, title text, dept text) on commit drop;
insert into dept_map (task_no, title, dept) values
  (3,  'Client Brainstorming / Niche Discussion, Problem-to-Solution Roadmap', 'Foundation'),
  (4,  'Client Testimonials', 'Foundation'),
  (9,  'Brand Color Theme', 'Content'),
  (12, 'Access Request – Domain', 'Tech'),
  (13, 'Client Photos', 'Media'),
  (18, 'Access Request – IG', 'Advertising'),
  (19, 'Access Request – Meta Ads Manager', 'Advertising'),
  (20, 'Access Request – FB Page', 'Advertising');

-- Default person per department, by first name among that department's active members.
create temp table default_map (dept text, first_name text) on commit drop;
insert into default_map (dept, first_name) values
  ('Foundation', 'Saurabh'), ('Content', 'Alok'), ('Tech', 'Tushar'), ('Media', 'Rudra'), ('Advertising', 'Priyansh');

do $$
declare
  v_missing text;
  r record;
  v_n int;
begin
  select string_agg(distinct x.dept, ', ') into v_missing
  from (select dept from dept_map union select dept from default_map) x
  where not exists (select 1 from public.departments d where d.name = x.dept);
  if v_missing is not null then
    raise exception 'Department(s) not found: %', v_missing;
  end if;
  for r in select * from default_map loop
    select count(*) into v_n
    from public.departments d
    join public.department_members m on m.department_id = d.id
    join public.profiles p on p.id = m.user_id and p.is_active
    where d.name = r.dept and lower(split_part(trim(p.full_name), ' ', 1)) = lower(r.first_name);
    if v_n <> 1 then
      raise exception 'Expected exactly one active member named % in %, found %', r.first_name, r.dept, v_n;
    end if;
  end loop;
end $$;

-- The version trigger bumps once per changed row; step each changed service by one at the end.
create temp table versions_before on commit drop as select id, version from public.templates;

-- 1. Departments of the standard tasks, then existing clients' open tasks (people unchanged).
update public.template_tasks tt
   set department_id = d.id,
       extra_department_ids = private.clean_department_ids(tt.extra_department_ids, d.id)
  from dept_map m
  join public.departments d on d.name = m.dept
 where tt.task_no = m.task_no and tt.title = m.title
   and tt.department_id is distinct from d.id;

update public.tasks k
   set department_id = tt.department_id
  from public.template_tasks tt
  join dept_map m on m.task_no = tt.task_no and m.title = tt.title
 where k.template_task_id = tt.id
   and k.department_id is distinct from tt.department_id
   and (k.split_group is null or k.split_group = k.id)
   and (not private.task_closed(k.status)
        or (k.is_recurring and k.occurrence = (select max(o.occurrence) from public.tasks o where o.series_id = k.series_id)));

-- 2. New Onboarding task after the onboarding call, in every service's Onboarding stage.
update public.template_tasks tt
   set position = tt.position + 1
  from public.template_stages s
 where s.id = tt.template_stage_id and s.position = 1 and not s.is_post_launch
   and tt.position >= 3
   and not exists (select 1 from public.template_tasks x where x.template_stage_id = s.id and x.task_no = 25);

insert into public.template_tasks
  (template_stage_id, position, task_no, milestone, title, department_id, due_day_offset,
   needs_review, client_dependent, blocks_stage, is_recurring, recurrence, checklist)
select s.id, 3, 25, 'Foundation', 'Client Contact Details – WhatsApp No. & Email ID',
       (select id from public.departments where name = 'Foundation'), 0,
       false, true, true, false, null, '{}'
from public.template_stages s
where s.position = 1 and not s.is_post_launch
  and not exists (select 1 from public.template_tasks x where x.template_stage_id = s.id and x.task_no = 25);

-- 3. Monthly Performance Review: cancel open copies, stop the series (keep history), remove from the lists.
create temp table monthly on commit drop as
select tt.id from public.template_tasks tt
where tt.task_no = 24 and tt.title = 'Monthly Performance Review';

update public.tasks k
   set status = 'cancelled', completed_at = now(), waiting_since = null
 where k.template_task_id in (select id from monthly)
   and not private.task_closed(k.status);

-- Repeats are created from the latest copy of a series, so every copy stops repeating.
update public.tasks k
   set is_recurring = false
 where k.template_task_id in (select id from monthly)
   and k.is_recurring;

delete from public.template_tasks where id in (select id from monthly);

update public.templates t
   set version = v.version + 1
  from versions_before v
 where v.id = t.id and t.version <> v.version;

-- 4. Default people.
update public.departments d
   set default_user_id = p.id
  from default_map dm
  join public.department_members m on true
  join public.profiles p on p.id = m.user_id and p.is_active
 where d.name = dm.dept
   and m.department_id = d.id
   and lower(split_part(trim(p.full_name), ' ', 1)) = lower(dm.first_name)
   and d.default_user_id is distinct from p.id;

insert into private.applied_migrations (version, name)
values ('standard_tasks_update_2026-12-17', 'standard_tasks_update_2026-12-17.sql');

commit;

-- Result to check: every standard task with its department and who new clients' copies go to.
select t.name as service, s.position as stage, tt.task_no, tt.title, d.name as department,
       coalesce(p.full_name, '(unassigned)') as new_clients_get
from public.template_tasks tt
join public.template_stages s on s.id = tt.template_stage_id
join public.templates t on t.id = s.template_id
left join public.departments d on d.id = tt.department_id
left join public.profiles p on p.id = private.department_assignee(tt.department_id)
order by t.name, s.position, tt.position;
