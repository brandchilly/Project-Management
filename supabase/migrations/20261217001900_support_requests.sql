-- Support requests: on a task you work on, ask another person for help. The person asked
-- accepts (they get a linked "Support: <task>" task) or declines. Replaces task requests in the
-- app; the task_requests table and its functions stay as they are.

create table public.support_requests (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references public.tasks (id) on delete cascade,
  requested_by uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  helper_id uuid not null references public.profiles (id) on delete cascade,
  message text not null check (length(trim(message)) between 1 and 2000),
  due_date date,
  status text not null default 'pending' check (status in ('pending', 'accepted', 'declined')),
  decided_at timestamptz,
  decision_note text check (decision_note is null or length(decision_note) <= 2000),
  support_task_id uuid references public.tasks (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index support_requests_helper_idx on public.support_requests (helper_id, status);
create index support_requests_requester_idx on public.support_requests (requested_by, created_at desc);
create index support_requests_task_idx on public.support_requests (task_id);
-- One open ask per task and person.
create unique index support_requests_one_pending on public.support_requests (task_id, helper_id) where status = 'pending';

create trigger support_requests_updated_at before update on public.support_requests
  for each row execute function private.set_updated_at();

alter table public.support_requests enable row level security;

-- Seen by the requester, the person asked, admins and whoever manages the task. Writes go through
-- the functions below; the requester may withdraw (delete) a pending request.
create policy support_requests_select on public.support_requests for select to authenticated
  using (requested_by = auth.uid() or helper_id = auth.uid() or private.is_admin()
         or private.can_manage_task(task_id));
create policy support_requests_withdraw on public.support_requests for delete to authenticated
  using (requested_by = auth.uid() and status = 'pending');

grant select, delete on public.support_requests to authenticated;
grant all on public.support_requests to service_role;

-- The list with task, client and people names. The person asked may not see the task itself
-- until they accept, so the names come from here rather than from table embeds.
create function public.list_support_requests()
returns table (
  id uuid,
  task_id uuid,
  task_title text,
  client_id uuid,
  client_name text,
  requested_by uuid,
  requester_name text,
  helper_id uuid,
  helper_name text,
  message text,
  due_date date,
  status text,
  decided_at timestamptz,
  decision_note text,
  support_task_id uuid,
  created_at timestamptz
)
language sql stable security definer set search_path = public as $$
  select r.id, r.task_id, t.title, t.client_id, c.name,
         r.requested_by, coalesce(nullif(rp.full_name, ''), rp.email),
         r.helper_id, coalesce(nullif(hp.full_name, ''), hp.email),
         r.message, r.due_date, r.status, r.decided_at, r.decision_note, r.support_task_id, r.created_at
  from public.support_requests r
  join public.tasks t on t.id = r.task_id
  left join public.clients c on c.id = t.client_id
  join public.profiles rp on rp.id = r.requested_by
  join public.profiles hp on hp.id = r.helper_id
  where private.my_role() is not null
    and (r.requested_by = auth.uid() or r.helper_id = auth.uid() or private.is_admin()
         or private.can_manage_task(r.task_id))
  order by r.created_at desc
  limit 300
$$;

create function public.submit_support_request(
  p_task_id uuid,
  p_helper_id uuid,
  p_message text,
  p_due_date date default null
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  t public.tasks%rowtype;
  v_id uuid;
  v_name text;
  v_helper text;
  v_manager uuid;
begin
  perform private.require_active_user();
  select * into t from public.tasks where id = p_task_id;
  if not found then
    raise exception 'Task not found';
  end if;
  if not private.can_work_on_task(p_task_id) then
    raise exception 'You can only ask for support on your own tasks' using errcode = '42501';
  end if;
  if private.task_closed(t.status) then
    raise exception 'This task is already closed';
  end if;
  if coalesce(trim(p_message), '') = '' then
    raise exception 'Say what help you need';
  end if;
  if p_helper_id is null or p_helper_id = v_uid then
    raise exception 'Pick someone else to help';
  end if;
  if not exists (select 1 from public.profiles p where p.id = p_helper_id and p.is_active) then
    raise exception 'That person is not an active user';
  end if;
  if p_due_date is not null and p_due_date < public.ist_today() then
    raise exception 'Pick today or a later date';
  end if;

  begin
    insert into public.support_requests (task_id, requested_by, helper_id, message, due_date)
    values (p_task_id, v_uid, p_helper_id, trim(p_message), p_due_date)
    returning id into v_id;
  exception when unique_violation then
    raise exception 'You already asked this person for help on this task';
  end;

  select coalesce(nullif(full_name, ''), email) into v_name from public.profiles where id = v_uid;
  select coalesce(nullif(full_name, ''), email) into v_helper from public.profiles where id = p_helper_id;
  perform private.notify(p_helper_id, 'support_request', v_name || ' asked for your help',
    private.task_label(t), '/requests', jsonb_build_object('request_id', v_id, 'task_id', t.id));

  -- The requester's manager is kept informed; no approval is needed.
  select reports_to into v_manager from public.profiles where id = v_uid;
  if v_manager is not null and v_manager <> p_helper_id then
    perform private.notify(v_manager, 'support_request_info', v_name || ' asked ' || v_helper || ' for help',
      private.task_label(t), '/requests', jsonb_build_object('request_id', v_id, 'task_id', t.id));
  end if;
  return v_id;
end $$;

-- The person asked answers. Accepting creates their "Support: <task>" task on the same client and
-- stage (never blocking the stage) and returns its id; declining returns null.
create function public.decide_support_request(
  p_request_id uuid,
  p_accept boolean,
  p_note text default null
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  r public.support_requests%rowtype;
  t public.tasks%rowtype;
  v_helper text;
  v_requester text;
  v_dept uuid;
  v_task uuid;
  v_days int;
begin
  perform private.require_active_user();
  select * into r from public.support_requests where id = p_request_id for update;
  if not found then
    raise exception 'Request not found';
  end if;
  if r.helper_id <> v_uid then
    raise exception 'Only the person asked can answer this request' using errcode = '42501';
  end if;
  if r.status <> 'pending' then
    raise exception 'This request is already %', r.status;
  end if;

  select * into t from public.tasks where id = r.task_id;
  select coalesce(nullif(full_name, ''), email) into v_helper from public.profiles where id = v_uid;

  if not coalesce(p_accept, false) then
    update public.support_requests
       set status = 'declined', decided_at = now(), decision_note = nullif(trim(p_note), '')
     where id = r.id;
    perform private.notify(r.requested_by, 'support_request_decided', v_helper || ' declined your support request',
      coalesce(nullif(trim(p_note), ''), private.task_label(t)), '/requests', jsonb_build_object('request_id', r.id));
    return null;
  end if;

  if private.task_closed(t.status) then
    raise exception 'That task is already closed, so there is nothing to help with. Decline the request instead.';
  end if;

  -- Department follows the helper (their first by order); a team task keeps its own if they have none.
  select d.id into v_dept
  from public.department_members dm join public.departments d on d.id = dm.department_id
  where dm.user_id = v_uid order by d.position limit 1;
  v_dept := coalesce(v_dept, case when t.client_id is null then t.department_id end);

  select coalesce(nullif(full_name, ''), email) into v_requester from public.profiles where id = r.requested_by;
  v_days := r.due_date - public.ist_today();

  insert into public.tasks (client_id, client_stage_id, department_id, title, description, assignee_id, assigned_by,
                            due_date, original_due_date, needs_review, client_dependent, blocks_stage, is_custom,
                            position, created_by, priority)
  values (t.client_id, t.client_stage_id, v_dept, 'Support: ' || t.title,
          r.message || E'\n\nSupport for "' || t.title || '", requested by ' || v_requester || '.',
          v_uid, r.requested_by, r.due_date, r.due_date, false, false, false, true,
          coalesce((select max(x.position) + 1 from public.tasks x
                    where x.client_stage_id is not distinct from t.client_stage_id
                      and x.client_id is not distinct from t.client_id
                      and (t.client_id is not null or x.department_id = v_dept)), 1),
          r.requested_by,
          -- Same rule as the task form: today/tomorrow urgent, 2 days high, 3-4 normal, later low.
          case when v_days is null then 'normal'
               when v_days <= 1 then 'urgent'
               when v_days = 2 then 'high'
               when v_days <= 4 then 'normal'
               else 'low' end::public.task_priority)
  returning id into v_task;

  update public.support_requests
     set status = 'accepted', decided_at = now(), decision_note = nullif(trim(p_note), ''), support_task_id = v_task
   where id = r.id;
  perform private.notify(r.requested_by, 'support_request_decided', v_helper || ' accepted your support request',
    private.task_label(t), '/tasks/' || v_task, jsonb_build_object('request_id', r.id, 'task_id', v_task));
  return v_task;
end $$;

revoke execute on function public.list_support_requests() from public, anon;
revoke execute on function public.submit_support_request(uuid, uuid, text, date) from public, anon;
revoke execute on function public.decide_support_request(uuid, boolean, text) from public, anon;
grant execute on function public.list_support_requests() to authenticated;
grant execute on function public.submit_support_request(uuid, uuid, text, date) to authenticated;
grant execute on function public.decide_support_request(uuid, boolean, text) to authenticated;
