-- BrandChilly PMS: fix-up for standard_tasks_update_2026-12-17.sql (17-12-2026).
-- When that script was pasted, its long dashes were garbled, so the four access requests kept their old
-- team and the new task's name got a broken dash. This file uses only plain characters (the dash is
-- written as chr(8211)), so it can be copied safely.
-- Paste into Supabase > SQL Editor and click Run. A second run is refused. Runs in one transaction.
--
-- 1. Access Request Domain -> Tech; Access Requests IG / Meta Ads Manager / FB Page -> Advertising,
--    in every service; existing clients' open tasks follow (people unchanged).
-- 2. The new task's name becomes "Client Contact Details <dash> WhatsApp No. & Email ID".

begin;

create schema if not exists private;
create table if not exists private.applied_migrations (
  version text primary key,
  name text not null,
  applied_at timestamptz not null default now()
);

do $$ begin
  if exists (select 1 from private.applied_migrations where version = 'standard_tasks_fix_2026-12-17') then
    raise exception 'This fix was already applied.';
  end if;
  if not exists (select 1 from public.departments where name = 'Tech')
     or not exists (select 1 from public.departments where name = 'Advertising') then
    raise exception 'Department Tech or Advertising not found.';
  end if;
end $$;

-- Matched by task number and the start of the name, so the dash in the name doesn't matter.
create temp table fix_map (task_no int, dept text) on commit drop;
insert into fix_map (task_no, dept) values (12, 'Tech'), (18, 'Advertising'), (19, 'Advertising'), (20, 'Advertising');

create temp table versions_before on commit drop as select id, version from public.templates;

update public.template_tasks tt
   set department_id = d.id,
       extra_department_ids = private.clean_department_ids(tt.extra_department_ids, d.id)
  from fix_map m
  join public.departments d on d.name = m.dept
 where tt.task_no = m.task_no and tt.title like 'Access Request %'
   and tt.department_id is distinct from d.id;

update public.template_tasks
   set title = 'Client Contact Details ' || chr(8211) || ' WhatsApp No. & Email ID'
 where task_no = 25 and title like 'Client Contact Details %'
   and title <> 'Client Contact Details ' || chr(8211) || ' WhatsApp No. & Email ID';

update public.templates t
   set version = v.version + 1
  from versions_before v
 where v.id = t.id and t.version <> v.version;

update public.tasks k
   set department_id = tt.department_id
  from public.template_tasks tt
  join fix_map m on m.task_no = tt.task_no
 where k.template_task_id = tt.id and tt.title like 'Access Request %'
   and k.department_id is distinct from tt.department_id
   and (k.split_group is null or k.split_group = k.id)
   and not private.task_closed(k.status);

insert into private.applied_migrations (version, name)
values ('standard_tasks_fix_2026-12-17', 'standard_tasks_fix_2026-12-17.sql');

commit;

-- Result to check: tasks per team in each service. Expect Foundation 5, Content 5, Tech 3, Media 5,
-- Advertising 6.
select t.name as service, coalesce(d.name, '(none)') as department, count(*) as tasks,
       string_agg(tt.title, ' | ' order by s.position, tt.position) as titles
from public.template_tasks tt
join public.template_stages s on s.id = tt.template_stage_id
join public.templates t on t.id = s.template_id
left join public.departments d on d.id = tt.department_id
group by t.name, d.name
order by t.name, d.name;
