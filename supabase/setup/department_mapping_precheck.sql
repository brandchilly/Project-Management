-- READ-ONLY. Paste into Supabase > SQL Editor, Run, then export the result as CSV (or copy it).
-- Shows the departments and every standard task of each service with its current department,
-- so the department mapping can be applied by exact names. Changes nothing.
select 'department' as kind,
       d.position::text as pos,
       null::text as task_no,
       d.name as name,
       coalesce(p.full_name, p.email, '(no default person)') as detail,
       (select count(*) from public.department_members m where m.department_id = d.id)::text as extra
from public.departments d
left join public.profiles p on p.id = d.default_user_id
union all
select 'task ' || t.name,
       s.position::text,
       tt.task_no::text,
       tt.title,
       coalesce(d.name, '(no department)'),
       coalesce((select string_agg(x.name, ' + ') from public.departments x where x.id = any(tt.extra_department_ids)), '')
       || ' | open client tasks: '
       || (select count(*) from public.tasks k where k.template_task_id = tt.id
             and k.status::text not in ('done', 'skipped', 'cancelled'))::text
from public.template_tasks tt
join public.template_stages s on s.id = tt.template_stage_id
join public.templates t on t.id = s.template_id
left join public.departments d on d.id = tt.department_id
order by 1, 2, 3;
