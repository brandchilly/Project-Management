-- More than one department per task, task requests from members, and task updates that
-- notify the people behind a task. Additive: single-department tasks behave exactly as before.
--
--   * template_tasks.extra_department_ids: departments besides department_id. A client created
--     from the template gets one copy of the task per department (each for that department's
--     default person). Copies share tasks.split_group (the first copy's id).
--   * create_custom_task gains p_extra_department_ids (optional, so older callers keep working).
--   * tasks.assigned_by: who set the current assignee. Kept by a trigger; old tasks get created_by.
--   * A task comment from the assignee notifies whoever assigned it, the client's manager and the
--     assignee's manager; anyone else's comment notifies the assignee ('task_comment').
--   * task_requests: a member asks for a task; an admin, the client's manager or the member's
--     manager approves it into a real task (through create_custom_task) or declines it.

---------------------------------------------------------------------------
-- Columns
---------------------------------------------------------------------------
alter table public.template_tasks add column extra_department_ids uuid[] not null default '{}';

alter table public.tasks
  add column split_group uuid,
  add column assigned_by uuid references public.profiles (id) on delete set null;
create index tasks_split_group_idx on public.tasks (split_group) where split_group is not null;

-- Back-fill without firing the task triggers (no activity-log rows, updated_at untouched).
alter table public.tasks disable trigger user;
update public.tasks set assigned_by = created_by where assignee_id is not null and created_by is not null;
alter table public.tasks enable trigger user;

---------------------------------------------------------------------------
-- Extra departments on template tasks: existing departments only, no duplicates, never the
-- main department. Deleting a department removes it from the lists.
---------------------------------------------------------------------------
create function private.clean_department_ids(p_ids uuid[], p_main uuid) returns uuid[]
language sql stable security definer set search_path = public as $$
  select coalesce(array_agg(d.id order by d.position, d.name), '{}')
  from public.departments d
  where d.id = any (coalesce(p_ids, '{}')) and d.id is distinct from p_main
$$;

create function private.template_task_departments_clean() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.extra_department_ids := private.clean_department_ids(new.extra_department_ids, new.department_id);
  if cardinality(new.extra_department_ids) > 0 and new.department_id is null then
    raise exception 'Pick the main department first';
  end if;
  return new;
end $$;

create trigger template_tasks_clean_departments before insert or update of extra_department_ids, department_id
  on public.template_tasks
  for each row execute function private.template_task_departments_clean();

create function private.department_removed_from_templates() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update public.template_tasks
  set extra_department_ids = array_remove(extra_department_ids, old.id)
  where old.id = any (extra_department_ids);
  return null;
end $$;

create trigger departments_removed_from_templates after delete on public.departments
  for each row execute function private.department_removed_from_templates();

-- Duplicating a template keeps the extra departments.
create or replace function private.copy_template(p_source uuid, p_name text, p_description text default null)
returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_new uuid;
  st record;
  v_stage uuid;
begin
  insert into public.templates (name, description)
  select p_name, coalesce(p_description, t.description) from public.templates t where t.id = p_source
  returning id into v_new;
  if v_new is null then
    raise exception 'Source template not found';
  end if;
  for st in select * from public.template_stages where template_id = p_source order by position loop
    insert into public.template_stages (template_id, position, name, duration_days, is_post_launch)
    values (v_new, st.position, st.name, st.duration_days, st.is_post_launch)
    returning id into v_stage;
    insert into public.template_tasks (template_stage_id, position, task_no, milestone, title, description,
                                       department_id, due_day_offset, needs_review, client_dependent,
                                       blocks_stage, is_recurring, recurrence, checklist, extra_department_ids)
    select v_stage, position, task_no, milestone, title, description, department_id, due_day_offset,
           needs_review, client_dependent, blocks_stage, is_recurring, recurrence, checklist,
           extra_department_ids
    from public.template_tasks where template_stage_id = st.id;
  end loop;
  -- Copying bumps the version once per row; a fresh template starts at version 1.
  update public.templates set version = 1 where id = v_new;
  return v_new;
end $$;

---------------------------------------------------------------------------
-- One copy per department for template tasks. Runs for every way a client is created
-- (create_client_from_template, import_client). Repeats (occurrence > 1) are never split: each
-- copy repeats on its own series, and later occurrences inherit the copy's group.
---------------------------------------------------------------------------
create function private.tasks_split_prepare() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.split_group is null and new.template_task_id is not null then
    if coalesce(new.occurrence, 1) = 1 then
      if exists (select 1 from public.template_tasks tt
                 where tt.id = new.template_task_id
                   and cardinality(private.clean_department_ids(tt.extra_department_ids, new.department_id)) > 0) then
        new.split_group := new.id;
      end if;
    elsif new.series_id is not null then
      select t.split_group into new.split_group from public.tasks t where t.id = new.series_id;
    end if;
  end if;
  return new;
end $$;

create trigger tasks_split_prepare before insert on public.tasks
  for each row execute function private.tasks_split_prepare();

create function private.tasks_split_copies() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  v_dept uuid;
  v_id uuid;
  v_checklist text[];
begin
  if new.split_group is distinct from new.id or new.template_task_id is null then
    return null;
  end if;
  select tt.checklist into v_checklist from public.template_tasks tt where tt.id = new.template_task_id;
  for v_dept in
    select unnest(private.clean_department_ids(tt.extra_department_ids, new.department_id))
    from public.template_tasks tt where tt.id = new.template_task_id
  loop
    v_id := gen_random_uuid();
    insert into public.tasks
    select (jsonb_populate_record(new, jsonb_build_object(
      'id', v_id,
      'department_id', v_dept,
      'assignee_id', (select d.default_user_id from public.departments d
                      join public.profiles p on p.id = d.default_user_id and p.is_active
                      where d.id = v_dept),
      'series_id', case when new.is_recurring then v_id end,
      'series_anchor', case when new.is_recurring then new.due_date end
    ))).*;
    insert into public.task_checklist_items (task_id, label, position)
    select v_id, u.item, u.ord::int
    from unnest(coalesce(v_checklist, '{}')) with ordinality as u(item, ord);
  end loop;
  return null;
end $$;

create trigger tasks_split_copies after insert on public.tasks
  for each row execute function private.tasks_split_copies();

---------------------------------------------------------------------------
-- Who assigned a task. Set from the signed-in person whenever the assignee is set or changes;
-- repeats keep the series' value. Direct API writes cannot change it or split_group.
---------------------------------------------------------------------------
-- Invoker on purpose: current_user tells direct API writes apart from workflow functions.
create function private.tasks_set_assigned_by() returns trigger
language plpgsql set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if new.assignee_id is null then
      new.assigned_by := null;
    else
      new.assigned_by := coalesce(new.assigned_by, auth.uid(),
        (select t.assigned_by from public.tasks t where t.id = new.series_id), new.created_by);
    end if;
    return new;
  end if;

  if new.assignee_id is distinct from old.assignee_id then
    new.assigned_by := case when new.assignee_id is not null then coalesce(auth.uid(), old.assigned_by) end;
  elsif current_user in ('authenticated', 'anon') then
    new.assigned_by := old.assigned_by;
  end if;
  if current_user in ('authenticated', 'anon') then
    new.split_group := old.split_group;
  end if;
  return new;
end $$;

create trigger tasks_set_assigned_by before insert or update on public.tasks
  for each row execute function private.tasks_set_assigned_by();

---------------------------------------------------------------------------
-- Custom tasks: same as before plus optional extra departments. The chosen assignee works for
-- the main department; each extra department's copy goes to its default person.
---------------------------------------------------------------------------
drop function public.create_custom_task(text, uuid, uuid, uuid, uuid, date, text, boolean, boolean, boolean, text[], public.task_priority);

create function public.create_custom_task(
  p_title text,
  p_client_id uuid default null,
  p_client_stage_id uuid default null,
  p_department_id uuid default null,
  p_assignee_id uuid default null,
  p_due_date date default null,
  p_description text default null,
  p_needs_review boolean default false,
  p_client_dependent boolean default false,
  p_blocks_stage boolean default true,
  p_checklist text[] default '{}',
  p_priority public.task_priority default 'normal',
  p_extra_department_ids uuid[] default '{}'
) returns public.tasks
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  t public.tasks%rowtype;
  v_extra uuid[];
  v_dept uuid;
  v_id uuid := gen_random_uuid();
  v_copy uuid;
begin
  if coalesce(trim(p_title), '') = '' then
    raise exception 'Task title is required';
  end if;
  if p_client_id is null and p_department_id is null then
    raise exception 'A custom task belongs to a client or a department';
  end if;
  if p_client_id is null and p_client_stage_id is not null then
    raise exception 'A stage needs a client';
  end if;
  if p_department_id is not null and not exists (select 1 from public.departments d where d.id = p_department_id) then
    raise exception 'Department not found';
  end if;
  if p_client_id is not null then
    if not private.is_client_manager(p_client_id) then
      raise exception 'Only this client''s manager or an admin can add tasks' using errcode = '42501';
    end if;
    if p_client_stage_id is not null and not exists (
        select 1 from public.client_stages s where s.id = p_client_stage_id and s.client_id = p_client_id) then
      raise exception 'Stage belongs to a different client';
    end if;
  elsif not private.is_manager_or_admin() then
    raise exception 'Only managers and admins can add team tasks' using errcode = '42501';
  end if;
  if p_assignee_id is not null and not exists (
      select 1 from public.profiles p where p.id = p_assignee_id and p.is_active) then
    raise exception 'Assignee is not an active user';
  end if;

  v_extra := case when p_department_id is null then '{}'
                  else private.clean_department_ids(p_extra_department_ids, p_department_id) end;
  if cardinality(coalesce(p_extra_department_ids, '{}')) > 0 and p_department_id is null then
    raise exception 'Pick the main department first';
  end if;

  insert into public.tasks (id, client_id, client_stage_id, department_id, title, description, assignee_id,
                            due_date, original_due_date, needs_review, client_dependent, blocks_stage,
                            is_custom, position, created_by, priority, split_group)
  values (v_id, p_client_id, p_client_stage_id, p_department_id, trim(p_title), nullif(trim(p_description), ''),
          p_assignee_id, p_due_date, p_due_date, coalesce(p_needs_review, false),
          coalesce(p_client_dependent, false) and p_client_id is not null,
          coalesce(p_blocks_stage, true), true,
          coalesce((select max(x.position) + 1 from public.tasks x
                    where x.client_stage_id is not distinct from p_client_stage_id
                      and x.client_id is not distinct from p_client_id
                      and (p_client_id is not null or x.department_id = p_department_id)), 1),
          v_uid, coalesce(p_priority, 'normal'),
          case when cardinality(v_extra) > 0 then v_id end)
  returning * into t;

  insert into public.task_checklist_items (task_id, label, position)
  select t.id, trim(u.item), u.ord::int
  from unnest(coalesce(p_checklist, '{}')) with ordinality as u(item, ord)
  where trim(u.item) <> '';

  foreach v_dept in array v_extra loop
    insert into public.tasks (client_id, client_stage_id, department_id, title, description, assignee_id,
                              due_date, original_due_date, needs_review, client_dependent, blocks_stage,
                              is_custom, position, created_by, priority, split_group)
    values (t.client_id, t.client_stage_id, v_dept, t.title, t.description,
            (select d.default_user_id from public.departments d
             join public.profiles p on p.id = d.default_user_id and p.is_active
             where d.id = v_dept),
            t.due_date, t.due_date, t.needs_review, t.client_dependent, t.blocks_stage,
            true, t.position, v_uid, t.priority, t.id)
    returning id into v_copy;
    insert into public.task_checklist_items (task_id, label, position)
    select v_copy, trim(u.item), u.ord::int
    from unnest(coalesce(p_checklist, '{}')) with ordinality as u(item, ord)
    where trim(u.item) <> '';
  end loop;

  return t;
end $$;

revoke execute on function public.create_custom_task(text, uuid, uuid, uuid, uuid, date, text, boolean, boolean, boolean, text[], public.task_priority, uuid[]) from public, anon;
grant execute on function public.create_custom_task(text, uuid, uuid, uuid, uuid, date, text, boolean, boolean, boolean, text[], public.task_priority, uuid[]) to authenticated;

---------------------------------------------------------------------------
-- Member edits also reach the person who assigned the task (otherwise unchanged).
---------------------------------------------------------------------------
create or replace function private.notify_member_edit(p_task_id uuid, p_what text) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_editor uuid := auth.uid();
  v_name text;
  v_uid uuid;
  t public.tasks%rowtype;
begin
  if v_editor is null or private.my_role() is distinct from 'member'
     or not private.is_task_worker(p_task_id) then
    return;
  end if;
  select * into t from public.tasks where id = p_task_id;
  if not found then
    return;
  end if;
  select full_name into v_name from public.profiles where id = v_editor;
  for v_uid in
    select p.id from public.profiles p where p.role = 'admin' and p.is_active
    union
    select c.manager_id from public.clients c where c.id = t.client_id and c.manager_id is not null
    union
    select e.reports_to from public.profiles e where e.id = v_editor and e.reports_to is not null
    union
    select t.assigned_by where t.assigned_by is not null
  loop
    if v_uid <> v_editor then
      perform private.notify(v_uid, 'member_edit', coalesce(nullif(v_name, ''), 'A member') || ' edited a task',
        private.task_label(t) || ': ' || p_what, '/tasks/' || t.id,
        jsonb_build_object('task_id', t.id, 'editor_id', v_editor, 'change', p_what));
    end if;
  end loop;
end $$;

---------------------------------------------------------------------------
-- Task updates. Only comments typed in the app count (current_user = 'authenticated');
-- comments written by workflow functions (send for review, request changes) already notify.
-- People @mentioned in the comment get the mention notice instead, never both.
---------------------------------------------------------------------------
create function private.notify_task_comment(p_comment_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  c public.comments%rowtype;
  t public.tasks%rowtype;
  v_name text;
  v_uid uuid;
begin
  select * into c from public.comments where id = p_comment_id;
  if not found or c.task_id is null or c.author_id is distinct from auth.uid() then
    return;
  end if;
  select * into t from public.tasks where id = c.task_id;
  if not found then
    return;
  end if;
  v_name := coalesce(nullif((select full_name from public.profiles where id = c.author_id), ''), 'Someone');

  if c.author_id = t.assignee_id then
    for v_uid in
      select t.assigned_by where t.assigned_by is not null
      union
      select cl.manager_id from public.clients cl where cl.id = t.client_id and cl.manager_id is not null
      union
      select a.reports_to from public.profiles a where a.id = c.author_id and a.reports_to is not null
    loop
      if v_uid <> c.author_id and not (v_uid = any (c.mentions)) then
        perform private.notify(v_uid, 'task_comment', v_name || ' posted an update',
          private.task_label(t) || ': ' || left(c.body, 140), '/tasks/' || t.id,
          jsonb_build_object('task_id', t.id, 'comment_id', c.id));
      end if;
    end loop;
  elsif t.assignee_id is not null and not (t.assignee_id = any (c.mentions)) then
    perform private.notify(t.assignee_id, 'task_comment', v_name || ' replied on your task',
      private.task_label(t) || ': ' || left(c.body, 140), '/tasks/' || t.id,
      jsonb_build_object('task_id', t.id, 'comment_id', c.id));
  end if;
end $$;

create function private.comments_notify_task() returns trigger
language plpgsql set search_path = public as $$
begin
  if current_user = 'authenticated' and new.task_id is not null then
    perform private.notify_task_comment(new.id);
  end if;
  return null;
end $$;

create trigger comments_notify_task after insert on public.comments
  for each row execute function private.comments_notify_task();

---------------------------------------------------------------------------
-- Task requests
---------------------------------------------------------------------------
create table public.task_requests (
  id uuid primary key default gen_random_uuid(),
  requested_by uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  title text not null check (length(trim(title)) between 1 and 200),
  description text check (description is null or length(description) <= 5000),
  pointers text[] not null default '{}',
  client_id uuid references public.clients (id) on delete cascade,
  department_ids uuid[] not null default '{}',
  due_date date,
  priority public.task_priority not null default 'normal',
  status text not null default 'pending' check (status in ('pending', 'approved', 'declined')),
  decided_by uuid references public.profiles (id) on delete set null,
  decided_at timestamptz,
  decision_note text,
  task_id uuid references public.tasks (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index task_requests_requester_idx on public.task_requests (requested_by, created_at desc);
create index task_requests_pending_idx on public.task_requests (created_at desc) where status = 'pending';

create trigger task_requests_updated_at before update on public.task_requests
  for each row execute function private.set_updated_at();
create trigger audit_task_requests after insert or update or delete on public.task_requests
  for each row execute function private.log_activity();

-- Who decides: an admin; for a client request, that client's manager; for a team request, the
-- requester's reporting manager. (create_custom_task applies the same rules on approval.)
create function private.can_decide_task_request(p_request_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select private.is_admin()
      or (private.my_role() = 'manager'
          and exists (
            select 1 from public.task_requests r
            left join public.clients c on c.id = r.client_id
            left join public.profiles p on p.id = r.requested_by
            where r.id = p_request_id
              and ((r.client_id is not null and c.manager_id = auth.uid())
                   or (r.client_id is null and p.reports_to = auth.uid()))))
$$;

alter table public.task_requests enable row level security;

-- Writes go through the RPCs; the requester may withdraw (delete) a pending request.
create policy task_requests_select on public.task_requests for select to authenticated
  using (requested_by = auth.uid() or private.can_decide_task_request(id));
create policy task_requests_withdraw on public.task_requests for delete to authenticated
  using (requested_by = auth.uid() and status = 'pending');

create function public.submit_task_request(
  p_title text,
  p_client_id uuid default null,
  p_department_ids uuid[] default '{}',
  p_description text default null,
  p_pointers text[] default '{}',
  p_due_date date default null,
  p_priority public.task_priority default 'normal'
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_id uuid;
  v_depts uuid[];
  v_name text;
  v_label text;
  v_uid_to uuid;
begin
  perform private.require_active_user();
  if coalesce(trim(p_title), '') = '' then
    raise exception 'Task title is required';
  end if;
  if p_client_id is not null and not private.can_access_client(p_client_id) then
    raise exception 'You can only request tasks for clients you work on' using errcode = '42501';
  end if;
  v_depts := private.clean_department_ids(p_department_ids, null);
  if p_client_id is null and cardinality(v_depts) = 0 then
    raise exception 'Pick a client or a department';
  end if;

  insert into public.task_requests (requested_by, title, description, pointers, client_id, department_ids,
                                    due_date, priority)
  values (v_uid, trim(p_title), nullif(trim(p_description), ''),
          coalesce((select array_agg(trim(u.item) order by u.ord)
                    from unnest(coalesce(p_pointers, '{}')) with ordinality as u(item, ord)
                    where trim(u.item) <> ''), '{}'),
          p_client_id, v_depts, p_due_date, coalesce(p_priority, 'normal'))
  returning id into v_id;

  v_name := coalesce(nullif((select full_name from public.profiles where id = v_uid), ''), 'A member');
  v_label := trim(p_title) || coalesce(' · ' || (select c.name from public.clients c where c.id = p_client_id), '');
  for v_uid_to in
    select p.id from public.profiles p where p.role = 'admin' and p.is_active
    union
    select c.manager_id from public.clients c where c.id = p_client_id and c.manager_id is not null
    union
    select p.reports_to from public.profiles p where p.id = v_uid and p.reports_to is not null
  loop
    if v_uid_to <> v_uid then
      perform private.notify(v_uid_to, 'task_request', v_name || ' requested a task', v_label,
        '/requests', jsonb_build_object('request_id', v_id));
    end if;
  end loop;
  return v_id;
end $$;

-- Approve (creates the task) or decline. On approval the decider may change any detail and picks
-- the assignee (default: the requester); pointers become the checklist. Null keeps the request's value.
create function public.decide_task_request(
  p_request_id uuid,
  p_approve boolean,
  p_note text default null,
  p_title text default null,
  p_description text default null,
  p_client_id uuid default null,
  p_client_stage_id uuid default null,
  p_department_ids uuid[] default null,
  p_assignee_id uuid default null,
  p_due_date date default null,
  p_priority public.task_priority default null,
  p_checklist text[] default null,
  p_needs_review boolean default false
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  r public.task_requests%rowtype;
  t public.tasks%rowtype;
  v_depts uuid[];
  v_client uuid;
begin
  select * into r from public.task_requests where id = p_request_id for update;
  if not found then
    raise exception 'Request not found' using errcode = 'P0002';
  end if;
  if not private.can_decide_task_request(r.id) then
    raise exception 'Only an admin, the client''s manager or the member''s manager can decide this request'
      using errcode = '42501';
  end if;
  if r.status <> 'pending' then
    raise exception 'This request was already %', r.status;
  end if;

  if not coalesce(p_approve, false) then
    update public.task_requests
    set status = 'declined', decided_by = auth.uid(), decided_at = now(), decision_note = nullif(trim(p_note), '')
    where id = r.id;
    perform private.notify(r.requested_by, 'task_request_decided', 'Task request declined',
      r.title || coalesce(': ' || nullif(trim(p_note), ''), ''), '/requests',
      jsonb_build_object('request_id', r.id, 'approved', false));
    return null;
  end if;

  v_client := coalesce(p_client_id, r.client_id);
  v_depts := private.clean_department_ids(coalesce(p_department_ids, r.department_ids), null);

  t := public.create_custom_task(
    p_title => coalesce(nullif(trim(p_title), ''), r.title),
    p_client_id => v_client,
    p_client_stage_id => p_client_stage_id,
    p_department_id => v_depts[1],
    p_assignee_id => coalesce(p_assignee_id, r.requested_by),
    p_due_date => coalesce(p_due_date, r.due_date),
    p_description => coalesce(p_description, r.description),
    p_needs_review => coalesce(p_needs_review, false),
    p_client_dependent => false,
    p_blocks_stage => p_client_stage_id is not null,
    p_checklist => coalesce(p_checklist, r.pointers),
    p_priority => coalesce(p_priority, r.priority),
    p_extra_department_ids => coalesce(v_depts[2:], '{}')
  );

  update public.task_requests
  set status = 'approved', decided_by = auth.uid(), decided_at = now(),
      decision_note = nullif(trim(p_note), ''), task_id = t.id
  where id = r.id;
  perform private.notify(r.requested_by, 'task_request_decided', 'Task request approved',
    t.title || coalesce(': ' || nullif(trim(p_note), ''), ''), '/tasks/' || t.id,
    jsonb_build_object('request_id', r.id, 'approved', true, 'task_id', t.id));
  return t.id;
end $$;

---------------------------------------------------------------------------
-- Grants
---------------------------------------------------------------------------
revoke execute on all functions in schema private from public;
grant execute on function private.notify_task_comment(uuid) to authenticated;
grant execute on function private.can_decide_task_request(uuid) to authenticated;

revoke execute on function public.submit_task_request(text, uuid, uuid[], text, text[], date, public.task_priority) from public, anon;
revoke execute on function public.decide_task_request(uuid, boolean, text, text, text, uuid, uuid, uuid[], uuid, date, public.task_priority, text[], boolean) from public, anon;
grant execute on function public.submit_task_request(text, uuid, uuid[], text, text[], date, public.task_priority) to authenticated;
grant execute on function public.decide_task_request(uuid, boolean, text, text, text, uuid, uuid, uuid[], uuid, date, public.task_priority, text[], boolean) to authenticated;
