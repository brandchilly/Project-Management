-- Work sent for review went only to the client's manager and the reporting manager, even when that person had
-- been moved down to member or deactivated and could no longer approve: nobody else heard about it. Now only
-- people who can still approve count, and if none is left the admins are told.
create or replace function private.task_reviewers(p_task_id uuid) returns setof uuid
language sql stable security definer set search_path = public as $$
  with r as (
    select p.id as uid
    from public.tasks t
    left join public.clients c on c.id = t.client_id
    left join public.profiles a on a.id = t.assignee_id
    join public.profiles p on p.id in (c.manager_id, a.reports_to)
    where t.id = p_task_id and p.is_active and p.role <> 'member'
  )
  select uid from r
  union
  select p.id from public.profiles p
  where p.role = 'admin' and p.is_active and not exists (select 1 from r)
$$;
