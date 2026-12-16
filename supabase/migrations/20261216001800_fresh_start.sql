-- Fresh start on 16-12-2026 (go-live). Older data stays in the database but no longer drives
-- reports or the daily overdue summary. Old work = created before go-live and still unassigned;
-- assigning an old task makes it live again. Clients and their stages are not changed.
-- The app's Alerts and Requests lists apply the same date (GO_LIVE_AT in src/lib/constants.ts).

create function private.go_live_date() returns date
language sql immutable as $$ select date '2026-12-16' $$;

create function private.is_live_task(t public.tasks) returns boolean
language sql stable set search_path = public as $$
  select t.assignee_id is not null
      or (t.created_at at time zone 'Asia/Kolkata')::date >= private.go_live_date()
$$;

grant execute on function private.go_live_date() to authenticated;
grant execute on function private.is_live_task(public.tasks) to authenticated;

create or replace function private.generate_manager_overdue_summary() returns int
language plpgsql security definer set search_path = public as $$
declare
  v_today date := public.ist_today();
  v_count int := 0;
  r record;
begin
  for r in
    select m.id as manager_id, count(distinct t.id) as n
    from public.profiles m
    join public.tasks t on t.due_date < v_today and not private.task_closed(t.status) and t.status <> 'waiting_on_client'
                       and private.is_live_task(t)
    left join public.clients c on c.id = t.client_id
    left join public.profiles a on a.id = t.assignee_id
    where m.is_active and m.role in ('admin', 'manager')
      and (m.role = 'admin' or c.manager_id = m.id or a.reports_to = m.id)
    group by m.id
  loop
    perform private.notify(r.manager_id, 'overdue_summary',
      r.n || ' overdue task' || case when r.n > 1 then 's' else '' end || ' today',
      'End-of-day summary for your clients and team', '/board?filter=delayed',
      jsonb_build_object('count', r.n, 'date', v_today));
    v_count := v_count + 1;
  end loop;
  return v_count;
end $$;

create or replace function public.get_reports() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_today date := public.ist_today();
  v_week_end date := v_today + (7 - extract(isodow from v_today)::int);
  -- Done/skipped counts look back 30 days, but never before the go-live day.
  v_since date := greatest(v_today - 29, private.go_live_date());
  result jsonb;
begin
  if not private.is_manager_or_admin() then
    raise exception 'Reports are for managers and admins' using errcode = '42501';
  end if;

  select jsonb_build_object(
    'generated_at', now(),
    'clients', (
      select jsonb_build_object(
        'active', count(*) filter (where lifecycle in ('onboarding', 'active', 'launched')),
        'onboarding', count(*) filter (where lifecycle = 'onboarding'),
        'in_launch', count(*) filter (where lifecycle = 'active'),
        'launched', count(*) filter (where lifecycle = 'launched'),
        'paused', count(*) filter (where lifecycle = 'paused'),
        'completed', count(*) filter (where lifecycle = 'completed'),
        'launching_this_week', count(*) filter (where lifecycle in ('onboarding', 'active')
                                                  and launch_date between v_today and v_week_end))
      from public.clients),
    -- Launched clients: on time = launched with no slip. In progress: currently delayed or not.
    'launches', (
      select jsonb_build_object(
        'launched_on_time', count(*) filter (where lifecycle in ('launched', 'completed') and delay_days <= 0),
        'launched_late', count(*) filter (where lifecycle in ('launched', 'completed') and delay_days > 0),
        'in_progress_on_track', count(*) filter (where lifecycle in ('onboarding', 'active') and delay_days <= 0),
        'in_progress_delayed', count(*) filter (where lifecycle in ('onboarding', 'active') and delay_days > 0),
        'avg_delay_days', coalesce(round(avg(delay_days) filter (where delay_days > 0), 1), 0))
      from public.clients),
    -- Working days each launch stage actually took vs planned, over finished stages.
    'stages', coalesce((
      select jsonb_agg(row_to_json(x) order by x.position)
      from (
        select s.position, min(s.name) as name,
               count(*) filter (where s.status = 'done' and (s.completed_at at time zone 'Asia/Kolkata')::date >= private.go_live_date()) as finished,
               round(avg(public.working_days_between(s.start_date - 1, (s.completed_at at time zone 'Asia/Kolkata')::date))
                     filter (where s.status = 'done' and (s.completed_at at time zone 'Asia/Kolkata')::date >= private.go_live_date()), 1) as avg_actual_days,
               round(avg(public.working_days_between(s.start_date - 1, s.original_due_date)), 1) as avg_planned_days
        from public.client_stages s
        where not s.is_post_launch and s.start_date is not null
        group by s.position
      ) x), '[]'::jsonb),
    -- Open work per active person.
    'workload', coalesce((
      select jsonb_agg(row_to_json(w) order by w.overdue desc, w.open desc, w.name)
      from (
        select p.id, coalesce(nullif(p.full_name, ''), p.email) as name, p.role, p.reports_to,
               count(t.id) filter (where not private.task_closed(t.status)) as open,
               count(t.id) filter (where not private.task_closed(t.status) and t.status <> 'waiting_on_client' and t.due_date < v_today) as overdue,
               count(t.id) filter (where not private.task_closed(t.status) and t.due_date between v_today and v_week_end) as due_this_week,
               count(t.id) filter (where t.status = 'in_review') as in_review,
               count(t.id) filter (where t.status = 'waiting_on_client') as waiting,
               count(t.id) filter (where t.status = 'done'
                                     and (t.completed_at at time zone 'Asia/Kolkata')::date >= v_since) as done_30d,
               count(t.id) filter (where t.status::text in ('skipped', 'cancelled')
                                     and (t.completed_at at time zone 'Asia/Kolkata')::date >= v_since) as skipped_30d
        from public.profiles p
        left join public.tasks t on t.assignee_id = p.id
        where p.is_active
        group by p.id
      ) w), '[]'::jsonb),
    -- Working days lost waiting on each client (closed waits + the ones still open).
    'waiting', coalesce((
      select jsonb_agg(row_to_json(c) order by c.days desc)
      from (
        select cl.id, cl.name,
               sum(t.client_wait_days)
                 + coalesce(sum(public.working_days_between((t.waiting_since at time zone 'Asia/Kolkata')::date, v_today))
                              filter (where t.status = 'waiting_on_client'), 0) as days,
               count(*) filter (where t.status = 'waiting_on_client') as waiting_now
        from public.clients cl
        join public.tasks t on t.client_id = cl.id and private.is_live_task(t)
        group by cl.id
        having sum(t.client_wait_days) > 0 or bool_or(t.status = 'waiting_on_client')
      ) c), '[]'::jsonb)
  ) into result;
  return result;
end $$;

revoke execute on function public.get_reports() from public, anon;
grant execute on function public.get_reports() to authenticated;
