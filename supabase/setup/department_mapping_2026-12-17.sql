-- BrandChilly PMS: one-time department mapping for the standard tasks (17-12-2026).
-- Paste into Supabase > SQL Editor and click Run. A second run is refused.
--
-- 1. Every service's standard task list (Digital Sales Engine and Personal Branding) gets the agreed
--    department per task. New clients' tasks then go to that department (and its default person).
-- 2. Existing clients' OPEN tasks from those standard tasks move to the same department. The person on
--    a task is never changed. Closed tasks stay as they are, except the latest copy of a repeating
--    review: the next copy is created from it, so it must carry the new department.
-- Tasks are matched by their number AND exact title, so nothing else is touched. Client Testimonials
-- is not in the list and keeps its department. Runs in one transaction: if anything fails, nothing
-- is applied.

begin;

create schema if not exists private;
create table if not exists private.applied_migrations (
  version text primary key,
  name text not null,
  applied_at timestamptz not null default now()
);

do $$ begin
  if exists (select 1 from private.applied_migrations where version = 'department_mapping_2026-12-17') then
    raise exception 'The department mapping of 17-12-2026 is already applied.';
  end if;
end $$;

create temp table dept_map (task_no int, title text, dept text) on commit drop;
insert into dept_map (task_no, title, dept) values
  (1,  'Client Onboarding Sheet Creation', 'Foundation'),
  (2,  'Client Onboarding Call', 'Foundation'),
  (12, 'Access Request – Domain', 'Foundation'),
  (18, 'Access Request – IG', 'Foundation'),
  (19, 'Access Request – Meta Ads Manager', 'Foundation'),
  (20, 'Access Request – FB Page', 'Foundation'),
  (13, 'Client Photos', 'Foundation'),
  (3,  'Client Brainstorming / Niche Discussion, Problem-to-Solution Roadmap', 'Content'),
  (5,  'Offer Creation', 'Content'),
  (6,  'Landing Page (copy)', 'Content'),
  (7,  'VSL Long Script', 'Content'),
  (8,  'Ads Short Scripts', 'Content'),
  (10, 'Landing Page (LP) / Forms', 'Tech'),
  (11, 'CRM', 'Tech'),
  (9,  'Brand Color Theme', 'Media'),
  (14, 'Video Shoot', 'Media'),
  (17, 'Still Graphics', 'Media'),
  (15, 'VSL Edited Video', 'Editor'),
  (16, 'Ads Editing', 'Editor'),
  (21, 'Campaign Setup', 'Advertising'),
  (22, 'Ads Launch', 'Advertising'),
  (23, 'Ads Performance Review', 'Advertising'),
  (24, 'Monthly Performance Review', 'Advertising');

do $$
declare
  v_missing text;
begin
  select string_agg(distinct m.dept, ', ') into v_missing
  from dept_map m where not exists (select 1 from public.departments d where d.name = m.dept);
  if v_missing is not null then
    raise exception 'Department(s) not found: %. Create them in Admin > Departments first.', v_missing;
  end if;
end $$;

-- The version trigger bumps once per changed row; record the versions to step each service by one.
create temp table versions_before on commit drop as select id, version from public.templates;

update public.template_tasks tt
   set department_id = d.id,
       extra_department_ids = private.clean_department_ids(tt.extra_department_ids, d.id)
  from dept_map m
  join public.departments d on d.name = m.dept
 where tt.task_no = m.task_no and tt.title = m.title
   and tt.department_id is distinct from d.id;

update public.templates t
   set version = v.version + 1
  from versions_before v
 where v.id = t.id and t.version <> v.version;

-- Existing clients: open tasks (the main copy only, if a task was split across departments), plus the
-- latest copy of each repeating review.
update public.tasks k
   set department_id = tt.department_id
  from public.template_tasks tt
  join dept_map m on m.task_no = tt.task_no and m.title = tt.title
 where k.template_task_id = tt.id
   and k.department_id is distinct from tt.department_id
   and (k.split_group is null or k.split_group = k.id)
   and (not private.task_closed(k.status)
        or (k.is_recurring and k.occurrence = (select max(o.occurrence) from public.tasks o where o.series_id = k.series_id)));

insert into private.applied_migrations (version, name)
values ('department_mapping_2026-12-17', 'department_mapping_2026-12-17.sql');

commit;

-- Result to check: each standard task, its department now, and its open client tasks per department.
select t.name as service, tt.task_no, tt.title, d.name as department,
       (select string_agg(x.name || ': ' || x.n, ', ')
          from (select coalesce(kd.name, '(none)') as name, count(*) as n
                  from public.tasks k left join public.departments kd on kd.id = k.department_id
                 where k.template_task_id = tt.id and not private.task_closed(k.status)
                 group by 1) x) as open_client_tasks
from public.template_tasks tt
join public.template_stages s on s.id = tt.template_stage_id
join public.templates t on t.id = s.template_id
left join public.departments d on d.id = tt.department_id
order by t.name, s.position, tt.position;
