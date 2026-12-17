-- Client type (Gold / Diamond) and the client's business. Both are new, optional columns: existing
-- clients keep working without them; the Add/Edit client forms ask for them. The old free-text
-- package column stays as it is.

alter table public.clients
  add column business text check (business is null or length(business) <= 2000),
  add column client_type text check (client_type is null or client_type in ('gold', 'diamond'));

-- create_client_from_template gains p_business and p_client_type; everything else is unchanged.
drop function public.create_client_from_template(text, uuid, date, uuid, text, text, text, text, text, text);

create function public.create_client_from_template(
  p_name text,
  p_template_id uuid,
  p_onboarding_date date,
  p_manager_id uuid default null,
  p_contact_name text default null,
  p_phone text default null,
  p_whatsapp text default null,
  p_email text default null,
  p_package text default null,
  p_notes text default null,
  p_business text default null,
  p_client_type text default null
) returns uuid
language plpgsql security definer set search_path = public as $$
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

  v_manager := coalesce(p_manager_id, case when private.my_role() = 'manager' then v_uid end);
  if v_manager is not null and not exists (
      select 1 from public.profiles p where p.id = v_manager and p.role in ('admin', 'manager') and p.is_active) then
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
      select t.*, (select d.default_user_id from public.departments d
                   join public.profiles p on p.id = d.default_user_id and p.is_active
                   where d.id = t.department_id) as default_assignee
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
end $$;

revoke execute on function public.create_client_from_template(text, uuid, date, uuid, text, text, text, text, text, text, text, text) from public, anon;
grant execute on function public.create_client_from_template(text, uuid, date, uuid, text, text, text, text, text, text, text, text) to authenticated;
