-- Skipped and Cancelled task statuses. Both are "closed" like Done: they never block a stage,
-- never count as open or overdue, and are not shifted by a late stage. Reports keep Done as real
-- output and count skipped/cancelled separately. Only managers and admins may skip, cancel or
-- reopen them. Every function below is re-created from its current text; only the "is it
-- finished?" checks change (to private.task_closed).

alter type public.task_status add value if not exists 'skipped';
alter type public.task_status add value if not exists 'cancelled';

-- Text comparison on purpose: a value added by ALTER TYPE cannot be used as an enum literal in
-- the same transaction, and the update file runs as one transaction.
create function private.task_closed(p_status public.task_status) returns boolean
language sql immutable set search_path = public as $$
  select p_status::text in ('done', 'skipped', 'cancelled')
$$;
grant execute on function private.task_closed(public.task_status) to authenticated;

create or replace function private.shift_client_schedule(p_client_id uuid, p_after_position int, p_delay int)
returns void
language plpgsql security definer set search_path = public as $$
declare
  v_launch date;
  v_manager uuid;
  v_name text;
begin
  if p_delay is null or p_delay <= 0 then
    return;
  end if;

  update public.tasks t
  set due_date = public.add_working_days(t.due_date, p_delay),
      series_anchor = case when t.series_anchor is not null
                           then public.add_working_days(t.series_anchor, p_delay) end
  from public.client_stages s
  where t.client_stage_id = s.id
    and s.client_id = p_client_id
    and s.position > p_after_position
    and s.status <> 'done'
    and not private.task_closed(t.status)
    and t.due_date is not null;

  update public.client_stages
  set start_date = public.add_working_days(start_date, p_delay),
      due_date = public.add_working_days(due_date, p_delay)
  where client_id = p_client_id and position > p_after_position and status <> 'done';

  select s.due_date into v_launch from public.client_stages s
  where s.client_id = p_client_id and not s.is_post_launch
  order by s.position desc limit 1;

  update public.clients
  set launch_date = v_launch,
      delay_days = public.working_days_between(original_launch_date, v_launch)
  where id = p_client_id
  returning manager_id, name into v_manager, v_name;

  insert into public.activity_log (actor_id, entity, entity_id, client_id, action, diff)
  values (auth.uid(), 'clients', p_client_id, p_client_id, 'schedule_shifted',
          jsonb_build_object('after_stage', p_after_position, 'delay_days', p_delay, 'launch_date', v_launch));

  perform private.notify(v_manager, 'schedule_shifted', v_name || ' slipped ' || p_delay || ' working day(s)',
    'New launch date: ' || to_char(v_launch, 'DD-MM-YY'), '/clients/' || p_client_id,
    jsonb_build_object('client_id', p_client_id, 'delay_days', p_delay));
end $$;

create or replace function private.recompute_stage(p_stage_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  s public.client_stages%rowtype;
  v_blocking int;
  v_blocking_done int;
  v_started int;
  v_new public.stage_status;
  v_delay int;
begin
  select * into s from public.client_stages where id = p_stage_id;
  if not found or not exists (select 1 from public.clients c where c.id = s.client_id) then
    return;
  end if;

  select count(*) filter (where t.blocks_stage),
         count(*) filter (where t.blocks_stage and private.task_closed(t.status)),
         count(*) filter (where t.status <> 'todo')
  into v_blocking, v_blocking_done, v_started
  from public.tasks t where t.client_stage_id = p_stage_id;

  if v_blocking > 0 and v_blocking = v_blocking_done then
    v_new := 'done';
  elsif v_started > 0 or (s.start_date is not null and s.start_date <= public.ist_today()) then
    v_new := 'in_progress';
  else
    v_new := 'todo';
  end if;

  if v_new = s.status then
    return;
  end if;

  if v_new = 'done' then
    update public.client_stages set status = 'done', completed_at = now() where id = s.id;
    if not s.is_post_launch and s.due_date is not null
       and coalesce(current_setting('app.skip_shift', true), '') <> 'on' then
      v_delay := public.working_days_between(s.due_date, public.ist_today()) - s.slip_days;
      if v_delay > 0 then
        update public.client_stages set slip_days = slip_days + v_delay where id = s.id;
        perform private.shift_client_schedule(s.client_id, s.position, v_delay);
      end if;
    end if;
  else
    update public.client_stages set status = v_new, completed_at = null where id = s.id;
  end if;

  perform private.refresh_client_lifecycle(s.client_id);
end $$;

create or replace function public.set_task_status(
  p_task_id uuid,
  p_status public.task_status,
  p_note text default null,
  p_submission_url text default null
) returns public.tasks
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  t public.tasks%rowtype;
  v_can_manage boolean;
  v_wait int;
  v_reviewer uuid;
begin
  if v_uid is null or private.my_role() is null then
    raise exception 'Not signed in' using errcode = '42501';
  end if;
  select * into t from public.tasks where id = p_task_id for update;
  if not found then
    raise exception 'Task not found' using errcode = 'P0002';
  end if;
  if not private.can_work_on_task(p_task_id) then
    raise exception 'You can only update your own tasks' using errcode = '42501';
  end if;
  v_can_manage := private.can_manage_task(p_task_id);

  if p_submission_url is not null then
    t.submission_url := nullif(trim(p_submission_url), '');
  end if;

  if p_status = t.status then
    update public.tasks set submission_url = t.submission_url where id = t.id returning * into t;
    return t;
  end if;

  if t.status = 'done' and t.needs_review and not v_can_manage then
    raise exception 'Only a manager can reopen an approved task' using errcode = '42501';
  end if;
  if t.status::text in ('skipped', 'cancelled') and not v_can_manage then
    raise exception 'Only a manager can reopen a skipped or cancelled task' using errcode = '42501';
  end if;
  if p_status::text in ('skipped', 'cancelled') and not v_can_manage then
    raise exception 'Ask your manager to skip or cancel this task' using errcode = '42501';
  end if;

  case p_status
    when 'done' then
      if t.needs_review and not v_can_manage then
        raise exception 'This task needs manager approval. Send it for review instead.' using errcode = '42501';
      end if;
    when 'in_review' then
      if not t.needs_review then
        raise exception 'This task does not need review. Mark it Done instead.';
      end if;
      if t.submission_url is null and not exists (select 1 from public.files f where f.task_id = t.id) then
        raise exception 'Attach a link or a file before sending for review.';
      end if;
    when 'waiting_on_client' then
      if not t.client_dependent or t.client_id is null then
        raise exception 'Only client-dependent tasks can wait on the client.';
      end if;
    else
      null;
  end case;

  -- Leaving Waiting on Client: credit the waited working days back to the due date.
  if t.status = 'waiting_on_client' then
    v_wait := greatest(public.working_days_between(
      (t.waiting_since at time zone 'Asia/Kolkata')::date, public.ist_today()), 0);
    t.client_wait_days := t.client_wait_days + v_wait;
    if v_wait > 0 and t.due_date is not null then
      t.due_date := public.add_working_days(t.due_date, v_wait);
    end if;
    t.waiting_since := null;
  end if;
  if p_status = 'waiting_on_client' then
    t.waiting_since := now();
    t.last_client_reminder_at := null;
  end if;
  if p_status = 'in_review' then
    t.review_rounds := t.review_rounds + 1;
  end if;

  update public.tasks
  set status = p_status,
      submission_url = t.submission_url,
      due_date = t.due_date,
      waiting_since = t.waiting_since,
      client_wait_days = t.client_wait_days,
      last_client_reminder_at = t.last_client_reminder_at,
      review_rounds = t.review_rounds,
      completed_at = case when private.task_closed(p_status) then now() end
  where id = t.id
  returning * into t;

  if coalesce(trim(p_note), '') <> '' then
    insert into public.comments (task_id, client_id, author_id, body)
    values (t.id, t.client_id, v_uid, trim(p_note));
  end if;

  if p_status = 'in_review' then
    for v_reviewer in select * from private.task_reviewers(t.id) loop
      if v_reviewer <> v_uid then
        perform private.notify(v_reviewer, 'review_requested', 'Review requested',
          private.task_label(t), '/tasks/' || t.id, jsonb_build_object('task_id', t.id));
      end if;
    end loop;
  elsif p_status = 'done' and t.needs_review and t.assignee_id is distinct from v_uid then
    perform private.notify(t.assignee_id, 'review_approved', 'Approved',
      private.task_label(t), '/tasks/' || t.id, jsonb_build_object('task_id', t.id));
  end if;

  return t;
end $$;

create or replace view public.board_cells with (security_invoker = true) as
select
  s.id as stage_id,
  s.client_id,
  s.position,
  s.name,
  s.is_post_launch,
  s.start_date,
  s.due_date,
  s.original_due_date,
  s.status,
  s.completed_at,
  count(t.id)::int as task_count,
  (count(t.id) filter (where private.task_closed(t.status)))::int as done_count,
  (count(t.id) filter (where t.blocks_stage))::int as blocking_count,
  (count(t.id) filter (where t.blocks_stage and private.task_closed(t.status)))::int as blocking_done_count,
  (count(t.id) filter (where t.status = 'waiting_on_client'))::int as waiting_count,
  min(t.waiting_since) filter (where t.status = 'waiting_on_client') as oldest_waiting_since,
  (count(t.id) filter (where t.status = 'in_review'))::int as review_count,
  (count(t.id) filter (where not private.task_closed(t.status) and t.status <> 'waiting_on_client'
                         and t.due_date < public.ist_today()))::int as overdue_count,
  (count(t.id) filter (where not t.blocks_stage and not t.is_recurring and not private.task_closed(t.status)))::int
    as pending_nonblocking_count,
  (count(t.id) filter (where t.status::text in ('skipped', 'cancelled')))::int as closed_other_count
from public.client_stages s
left join public.tasks t on t.client_stage_id = s.id
group by s.id;

create or replace function private.generate_due_notifications() returns int
language plpgsql security definer set search_path = public as $$
declare
  v_today date := public.ist_today();
  v_count int := 0;
  r record;
  t public.tasks%rowtype;
begin
  for r in
    select x.assignee_id, count(*) as n, array_agg(x.id) as ids
    from public.tasks x
    join public.profiles p on p.id = x.assignee_id and p.is_active
    where x.due_date = v_today and not private.task_closed(x.status) and x.status <> 'waiting_on_client'
    group by x.assignee_id
  loop
    perform private.notify(r.assignee_id, 'due_today',
      r.n || ' task' || case when r.n > 1 then 's' else '' end || ' due today',
      null, '/my-tasks', jsonb_build_object('task_ids', to_jsonb(r.ids)));
    v_count := v_count + 1;
  end loop;

  for t in
    select x.* from public.tasks x
    where x.due_date < v_today and not private.task_closed(x.status) and x.status <> 'waiting_on_client'
      and x.overdue_notified_at is null and x.assignee_id is not null
  loop
    perform private.notify(t.assignee_id, 'task_overdue', 'Overdue: ' || t.title,
      private.task_label(t) || ' was due ' || to_char(t.due_date, 'DD-MM-YY'),
      '/tasks/' || t.id, jsonb_build_object('task_id', t.id));
    update public.tasks set overdue_notified_at = now() where id = t.id;
    v_count := v_count + 1;
  end loop;
  return v_count;
end $$;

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
               count(*) filter (where s.status = 'done') as finished,
               round(avg(public.working_days_between(s.start_date - 1, (s.completed_at at time zone 'Asia/Kolkata')::date))
                     filter (where s.status = 'done' and s.completed_at is not null), 1) as avg_actual_days,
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
                                     and (t.completed_at at time zone 'Asia/Kolkata')::date > v_today - 30) as done_30d,
               count(t.id) filter (where t.status::text in ('skipped', 'cancelled')
                                     and (t.completed_at at time zone 'Asia/Kolkata')::date > v_today - 30) as skipped_30d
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
        join public.tasks t on t.client_id = cl.id
        group by cl.id
        having sum(t.client_wait_days) > 0 or bool_or(t.status = 'waiting_on_client')
      ) c), '[]'::jsonb)
  ) into result;
  return result;
end $$;

revoke execute on function public.get_reports() from public, anon;
grant execute on function public.get_reports() to authenticated;

---------------------------------------------------------------------------
-- CSV import of a client already in progress (admin). Creates the client from the template

create or replace function public.set_stage_dates(
  p_stage_id uuid,
  p_start_date date,
  p_due_date date,
  p_move_tasks boolean default true
) returns public.client_stages
language plpgsql security definer set search_path = public as $$
declare
  s public.client_stages%rowtype;
  v_old_due date;
  v_last_launch int;
  c public.clients%rowtype;
begin
  select * into s from public.client_stages where id = p_stage_id;
  if not found then
    raise exception 'Stage not found' using errcode = 'P0002';
  end if;
  if not private.is_client_manager(s.client_id) then
    raise exception 'Only this client''s manager or an admin can change stage dates' using errcode = '42501';
  end if;
  if p_start_date is null or p_due_date is null then
    raise exception 'Both dates are required';
  end if;
  if p_due_date < p_start_date then
    raise exception 'The due date cannot be before the start date';
  end if;

  v_old_due := s.due_date;
  update public.client_stages
  set start_date = p_start_date, due_date = p_due_date
  where id = s.id
  returning * into s;

  if coalesce(p_move_tasks, true) then
    update public.tasks t
    set due_date = p_due_date
    where t.client_stage_id = s.id
      and not private.task_closed(t.status)
      and not t.is_recurring
      and (t.due_date is null or t.due_date = v_old_due or t.due_date > p_due_date);
  end if;

  select max(x.position) into v_last_launch
  from public.client_stages x where x.client_id = s.client_id and not x.is_post_launch;
  if not s.is_post_launch and s.position = v_last_launch then
    select * into c from public.clients where id = s.client_id;
    update public.clients
    set launch_date = p_due_date,
        delay_days = greatest(0, public.working_days_between(coalesce(c.original_launch_date, p_due_date), p_due_date))
    where id = s.client_id;
  end if;

  -- A stage whose new start date has arrived is under way (Done stages stay Done).
  if s.status = 'todo' and p_start_date <= public.ist_today() then
    update public.client_stages set status = 'in_progress' where id = s.id returning * into s;
  end if;

  return s;
end $$;
