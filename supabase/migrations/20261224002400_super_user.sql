-- Super user: a role between admin and manager. Sees every task and client, adds and edits clients, gives any
-- task to anyone and approves work, like a manager of every client. Deletes nothing but their own comments,
-- files and messages, cannot open the password vault, and has no Admin section (is_admin stays false).
-- Rules compare the role as text: a new enum value cannot be used in the transaction that adds it.

alter type public.user_role add value if not exists 'super_user' before 'manager';

create function private.is_super_user() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(private.my_role()::text = 'super_user', false)
$$;

create or replace function private.is_manager_or_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(private.my_role()::text in ('admin', 'super_user', 'manager'), false)
$$;

-- Who may change a client and its stages and add its tasks. is_client_manager now only guards the vault,
-- which super users do not get.
create function private.can_manage_client(p_client_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select private.is_super_user() or private.is_client_manager(p_client_id)
$$;

revoke execute on function private.is_super_user() from public;
revoke execute on function private.can_manage_client(uuid) from public;
grant execute on function private.is_super_user() to authenticated;
grant execute on function private.can_manage_client(uuid) to authenticated;

CREATE OR REPLACE FUNCTION private.can_manage_task(p_task_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select private.is_admin()
      or private.is_super_user()
      or (private.my_role() = 'manager'
          and exists (
            select 1 from public.tasks t
            left join public.clients c on c.id = t.client_id
            left join public.profiles a on a.id = t.assignee_id
            where t.id = p_task_id
              and (c.manager_id = auth.uid()
                   or a.reports_to = auth.uid()
                   or t.client_id is null)))
$function$;

drop policy clients_update on public.clients;
create policy clients_update on public.clients for update to authenticated
  using (private.can_manage_client(id)) with check (private.can_manage_client(id));

-- No deleting: managing a task is not enough for a super user.
drop policy tasks_delete on public.tasks;
create policy tasks_delete on public.tasks for delete to authenticated
  using (private.is_admin() or (is_custom and private.can_manage_task(id) and not private.is_super_user()));

-- Checklist items carry no author, so a super user removes them only on their own tasks, like a member.
drop policy checklist_delete on public.task_checklist_items;
create policy checklist_delete on public.task_checklist_items for delete to authenticated
  using (private.is_task_worker(task_id) or (private.can_manage_task(task_id) and not private.is_super_user()));

-- Department chats: every department, like managers.
CREATE OR REPLACE FUNCTION private.user_can_access_chat(p_conversation_id uuid, p_user_id uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select exists (
    select 1
    from public.chat_conversations c
    join public.profiles u on u.id = p_user_id and u.is_active
    where c.id = p_conversation_id
      and case
            when c.kind = 'department' then
              u.role::text in ('admin', 'super_user', 'manager')
              or exists (select 1 from public.department_members dm
                         where dm.department_id = c.department_id and dm.user_id = u.id)
            else
              exists (select 1 from public.chat_participants p
                      where p.conversation_id = c.id and p.user_id = u.id)
          end)
$function$;

-- A super user can be a client's manager (adding a client makes them one).
CREATE OR REPLACE FUNCTION private.guard_client_columns()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
begin
  if current_user in ('authenticated', 'anon') then
    if new.template_id is distinct from old.template_id
       or new.template_version is distinct from old.template_version
       or new.service is distinct from old.service
       or new.onboarding_date is distinct from old.onboarding_date
       or new.launch_date is distinct from old.launch_date
       or new.original_launch_date is distinct from old.original_launch_date
       or new.delay_days is distinct from old.delay_days
       or new.created_by is distinct from old.created_by then
      raise exception 'These client fields are managed by the system' using errcode = '42501';
    end if;
    if new.manager_id is distinct from old.manager_id and new.manager_id is not null
       and not exists (select 1 from public.profiles p
                       where p.id = new.manager_id and p.role::text in ('admin', 'super_user', 'manager') and p.is_active) then
      raise exception 'Manager must be an active manager or admin';
    end if;
  end if;
  return new;
end $function$;

CREATE OR REPLACE FUNCTION public.create_client_from_template(p_name text, p_template_id uuid, p_onboarding_date date, p_manager_id uuid DEFAULT NULL::uuid, p_contact_name text DEFAULT NULL::text, p_phone text DEFAULT NULL::text, p_whatsapp text DEFAULT NULL::text, p_email text DEFAULT NULL::text, p_package text DEFAULT NULL::text, p_notes text DEFAULT NULL::text, p_business text DEFAULT NULL::text, p_client_type text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_uid uuid := auth.uid();
  v_tpl public.templates%rowtype;
  v_day0 date;
  v_client uuid;
  v_manager uuid;
  v_stage_id uuid;
  v_task_id uuid;
  v_launch date;
  o record;
  tt record;
begin
  if not private.is_manager_or_admin() then
    raise exception 'Only admins and managers can add clients' using errcode = '42501';
  end if;
  if coalesce(trim(p_name), '') = '' then
    raise exception 'Client name is required';
  end if;
  if p_onboarding_date is null then
    raise exception 'Onboarding date is required';
  end if;
  select * into v_tpl from public.templates where id = p_template_id and is_active;
  if not found then
    raise exception 'Template not found or inactive';
  end if;

  v_manager := coalesce(p_manager_id, case when private.my_role()::text in ('super_user', 'manager') then v_uid end);
  if v_manager is not null and not exists (
      select 1 from public.profiles p where p.id = v_manager and p.role::text in ('admin', 'super_user', 'manager') and p.is_active) then
    raise exception 'Manager must be an active manager or admin';
  end if;

  v_day0 := public.next_working_day(p_onboarding_date);
  perform set_config('app.bulk_create', 'on', true);

  insert into public.clients (name, service, template_id, template_version, onboarding_date, manager_id,
                              contact_name, phone, whatsapp, email, package, notes, created_by,
                              business, client_type)
  values (trim(p_name), v_tpl.name, v_tpl.id, v_tpl.version, v_day0, v_manager,
          nullif(trim(p_contact_name), ''), nullif(trim(p_phone), ''), nullif(trim(p_whatsapp), ''),
          nullif(trim(p_email), ''), nullif(trim(p_package), ''), nullif(trim(p_notes), ''), v_uid,
          nullif(trim(p_business), ''), nullif(trim(p_client_type), ''))
  returning id into v_client;

  for o in select * from private.template_stage_offsets(v_tpl.id) loop
    insert into public.client_stages (client_id, template_stage_id, position, name, is_post_launch,
                                      start_date, due_date, original_due_date)
    values (v_client, o.template_stage_id, o.stage_position, o.name, o.is_post_launch,
            public.add_working_days(v_day0, o.start_offset),
            public.add_working_days(v_day0, o.end_offset),
            public.add_working_days(v_day0, o.end_offset))
    returning id into v_stage_id;

    for tt in
      select t.*, private.department_assignee(t.department_id) as default_assignee
      from public.template_tasks t
      where t.template_stage_id = o.template_stage_id
      order by t.position
    loop
      insert into public.tasks (client_id, client_stage_id, template_task_id, position, task_no, milestone,
                                title, description, department_id, assignee_id, due_date, original_due_date,
                                needs_review, client_dependent, blocks_stage, is_recurring, recurrence,
                                occurrence, created_by)
      values (v_client, v_stage_id, tt.id, tt.position, tt.task_no, tt.milestone,
              tt.title, tt.description, tt.department_id, tt.default_assignee,
              public.add_working_days(v_day0, tt.due_day_offset),
              public.add_working_days(v_day0, tt.due_day_offset),
              tt.needs_review, tt.client_dependent, tt.blocks_stage, tt.is_recurring, tt.recurrence,
              case when tt.is_recurring then 1 end, v_uid)
      returning id into v_task_id;

      if tt.is_recurring then
        update public.tasks set series_id = v_task_id, series_anchor = due_date where id = v_task_id;
      end if;

      insert into public.task_checklist_items (task_id, label, position)
      select v_task_id, u.item, u.ord::int
      from unnest(tt.checklist) with ordinality as u(item, ord);
    end loop;
  end loop;

  select s.due_date into v_launch from public.client_stages s
  where s.client_id = v_client and not s.is_post_launch
  order by s.position desc limit 1;
  update public.clients set launch_date = v_launch, original_launch_date = v_launch where id = v_client;

  -- One grouped notification per assignee, plus the manager.
  insert into public.notifications (user_id, type, title, body, link, payload)
  select t.assignee_id, 'task_assigned', 'New client: ' || trim(p_name),
         count(*) || ' task' || case when count(*) > 1 then 's' else '' end || ' assigned to you',
         '/clients/' || v_client, jsonb_build_object('client_id', v_client, 'count', count(*))
  from public.tasks t
  where t.client_id = v_client and t.assignee_id is not null and t.assignee_id is distinct from v_uid
  group by t.assignee_id;

  if v_manager is distinct from v_uid then
    perform private.notify(v_manager, 'client_assigned', 'You are managing ' || trim(p_name),
      'Launch date ' || to_char(v_launch, 'DD-MM-YY'), '/clients/' || v_client,
      jsonb_build_object('client_id', v_client));
  end if;

  perform set_config('app.bulk_create', 'off', true);
  return v_client;
end $function$;

CREATE OR REPLACE FUNCTION public.create_custom_task(p_title text, p_client_id uuid DEFAULT NULL::uuid, p_client_stage_id uuid DEFAULT NULL::uuid, p_department_id uuid DEFAULT NULL::uuid, p_assignee_id uuid DEFAULT NULL::uuid, p_due_date date DEFAULT NULL::date, p_description text DEFAULT NULL::text, p_needs_review boolean DEFAULT false, p_client_dependent boolean DEFAULT false, p_blocks_stage boolean DEFAULT true, p_checklist text[] DEFAULT '{}'::text[], p_priority task_priority DEFAULT 'normal'::task_priority, p_extra_department_ids uuid[] DEFAULT '{}'::uuid[])
 RETURNS tasks
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
    if not private.can_manage_client(p_client_id) then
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
end $function$;

CREATE OR REPLACE FUNCTION public.set_stage_dates(p_stage_id uuid, p_start_date date, p_due_date date, p_move_tasks boolean DEFAULT true)
 RETURNS client_stages
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
  if not private.can_manage_client(s.client_id) then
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
end $function$;

-- End-of-day overdue alert: every client, like admins.
CREATE OR REPLACE FUNCTION private.generate_manager_overdue_summary()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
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
    where m.is_active and m.role::text in ('admin', 'super_user', 'manager')
      and (m.role::text in ('admin', 'super_user') or c.manager_id = m.id or a.reports_to = m.id)
    group by m.id
  loop
    perform private.notify(r.manager_id, 'overdue_summary',
      r.n || ' overdue task' || case when r.n > 1 then 's' else '' end || ' today',
      'End-of-day summary for your clients and team', '/board?filter=delayed',
      jsonb_build_object('count', r.n, 'date', v_today));
    v_count := v_count + 1;
  end loop;
  return v_count;
end $function$;
