-- Import assistant: an admin uploads a sheet CSV, the AI agent proposes changes, the admin reviews them,
-- and only an approved plan is deployed here. The agent never writes to the database: this function
-- re-checks every change, applies the whole plan in one transaction or nothing, and keeps the previous
-- values so the latest import of a client can be undone.

create table public.import_runs (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.clients (id) on delete cascade,
  file_name text,
  summary text,
  operations jsonb not null,
  -- Per updated task: its values before and after the deploy (undo restores "before" only while the
  -- task still has the "after" values, so later work is never overwritten).
  before jsonb not null default '[]',
  after jsonb not null default '[]',
  created_task_ids uuid[] not null default '{}',
  launch_before jsonb,
  launch_after jsonb,
  status text not null default 'applied' check (status in ('applied', 'undone')),
  created_by uuid default auth.uid() references public.profiles (id) on delete set null,
  created_at timestamptz not null default now(),
  undone_by uuid references public.profiles (id) on delete set null,
  undone_at timestamptz,
  undo_report jsonb
);
create index import_runs_client_idx on public.import_runs (client_id, created_at desc);

alter table public.import_runs enable row level security;
create policy import_runs_select on public.import_runs for select to authenticated using (private.is_admin());
grant select on public.import_runs to authenticated;
grant all on public.import_runs to service_role;

-- An active user's id from an email the agent proposed; null when no person is set.
create function private.import_person(p_email text) returns uuid
language plpgsql stable security definer set search_path = public as $$
declare
  v_id uuid;
begin
  if coalesce(trim(p_email), '') = '' then
    return null;
  end if;
  select id into v_id from public.profiles where lower(email) = lower(trim(p_email)) and is_active;
  if v_id is null then
    raise exception 'No active user with the email %. Nothing was deployed.', p_email;
  end if;
  return v_id;
end $$;

-- A YYYY-MM-DD date from the plan (null clears it). Dates outside 2000-2100 are refused.
create function private.import_date(p_value text) returns date
language plpgsql immutable set search_path = public as $$
declare
  v date;
begin
  if coalesce(trim(p_value), '') = '' then
    return null;
  end if;
  if trim(p_value) !~ '^\d{4}-\d{2}-\d{2}$' then
    raise exception 'Date "%" is not YYYY-MM-DD. Nothing was deployed.', p_value;
  end if;
  v := trim(p_value)::date;
  if v < date '2000-01-01' or v > date '2100-12-31' then
    raise exception 'Date % is out of range. Nothing was deployed.', v;
  end if;
  return v;
end $$;

-- The task's completed date when it closes: its due date (or the planned one), never "today" unless
-- there is no date at all. Already-closed tasks keep their date.
create function private.import_completed_at(t public.tasks, p_status text, p_due date) returns timestamptz
language sql stable security definer set search_path = public as $$
  select case
    when not private.task_closed(p_status::public.task_status) then null
    when private.task_closed(t.status) and t.completed_at is not null then t.completed_at
    else (coalesce(p_due, t.original_due_date,
                   (select s.due_date from public.client_stages s where s.id = t.client_stage_id),
                   public.ist_today()) + time '12:00') at time zone 'Asia/Kolkata'
  end
$$;

create function public.apply_import_plan(
  p_client_id uuid,
  p_operations jsonb,
  p_file_name text default null,
  p_summary text default null
) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  c public.clients%rowtype;
  op jsonb;
  t public.tasks%rowtype;
  s public.client_stages%rowtype;
  v_fields text[];
  v_status text;
  v_assignee uuid;
  v_due date;
  v_link text;
  v_note text;
  v_dept uuid;
  v_new uuid;
  v_date date;
  v_days int;
  v_before jsonb := '[]';
  v_after jsonb := '[]';
  v_created uuid[] := '{}';
  v_launch_before jsonb;
  v_launch_after jsonb;
  v_run uuid;
  k_statuses constant text[] := array['todo', 'in_progress', 'in_review', 'done', 'waiting_on_client', 'skipped', 'cancelled'];
begin
  if not private.is_admin() then
    raise exception 'Only admins can deploy an import' using errcode = '42501';
  end if;
  select * into c from public.clients where id = p_client_id;
  if not found then
    raise exception 'Client not found. Nothing was deployed.';
  end if;
  if jsonb_typeof(p_operations) is distinct from 'array' or jsonb_array_length(p_operations) = 0 then
    raise exception 'The plan has no changes to deploy.';
  end if;
  if jsonb_array_length(p_operations) > 500 then
    raise exception 'The plan has more than 500 changes; split the file.';
  end if;

  -- No alert per change, and finishing old stages never shifts later dates.
  perform set_config('app.bulk_create', 'on', true);
  perform set_config('app.skip_shift', 'on', true);

  for op in select value from jsonb_array_elements(p_operations) loop
    v_fields := array(select jsonb_array_elements_text(coalesce(op -> 'set_fields', '[]'::jsonb)));

    if op ->> 'kind' = 'update_task' then
      select * into t from public.tasks where id = (op ->> 'task_id')::uuid for update;
      if not found or t.client_id is distinct from p_client_id then
        raise exception 'A change points at a task that is not one of % tasks. Nothing was deployed.', c.name;
      end if;
      if v_before @> jsonb_build_array(jsonb_build_object('id', t.id)) then
        raise exception 'Task "%" is changed twice in the plan. Nothing was deployed.', t.title;
      end if;
      if t.status::text is distinct from op ->> 'expected_status' then
        raise exception 'Task "%" changed since the analysis (it is now %). Nothing was deployed; run the analysis again.',
          t.title, t.status;
      end if;
      if cardinality(v_fields) = 0 then
        continue;
      end if;
      v_status := case when 'status' = any(v_fields) then op ->> 'status' else t.status::text end;
      if not v_status = any(k_statuses) then
        raise exception 'Unknown status "%" for "%". Nothing was deployed.', v_status, t.title;
      end if;
      v_assignee := case when 'assignee' = any(v_fields) then private.import_person(op ->> 'assignee_email') else t.assignee_id end;
      v_due := case when 'due_date' = any(v_fields) then private.import_date(op ->> 'due_date') else t.due_date end;
      v_link := case when 'link' = any(v_fields) then nullif(trim(op ->> 'link'), '') else t.submission_url end;
      if v_link is not null and v_link !~* '^https?://' then
        raise exception 'Link for "%" must start with http:// or https://. Nothing was deployed.', t.title;
      end if;
      v_note := case when 'note' = any(v_fields) then nullif(trim(op ->> 'note'), '') end;

      v_before := v_before || jsonb_build_array(jsonb_build_object(
        'id', t.id, 'title', t.title, 'status', t.status, 'assignee_id', t.assignee_id, 'due_date', t.due_date,
        'completed_at', t.completed_at, 'waiting_since', t.waiting_since, 'submission_url', t.submission_url,
        'description', t.description));

      update public.tasks
         set status = v_status::public.task_status,
             assignee_id = v_assignee,
             due_date = v_due,
             completed_at = private.import_completed_at(t, v_status, v_due),
             waiting_since = case when v_status = 'waiting_on_client' then coalesce(t.waiting_since, now()) end,
             submission_url = v_link,
             description = case when v_note is null then t.description else concat_ws(E'\n\n', t.description, v_note) end
       where id = t.id
      returning * into t;

      v_after := v_after || jsonb_build_array(jsonb_build_object(
        'id', t.id, 'status', t.status, 'assignee_id', t.assignee_id, 'due_date', t.due_date,
        'submission_url', t.submission_url, 'description', t.description));

    elsif op ->> 'kind' = 'create_task' then
      if coalesce(trim(op ->> 'title'), '') = '' then
        raise exception 'A new task has no name. Nothing was deployed.';
      end if;
      s := null;
      if op ->> 'stage_position' is not null then
        select * into s from public.client_stages
         where client_id = p_client_id and position = (op ->> 'stage_position')::int;
        if not found then
          raise exception 'Stage % does not exist for %. Nothing was deployed.', op ->> 'stage_position', c.name;
        end if;
      end if;
      v_dept := null;
      if coalesce(trim(op ->> 'department'), '') <> '' then
        select id into v_dept from public.departments where lower(name) = lower(trim(op ->> 'department'));
        if v_dept is null then
          raise exception 'Department "%" not found. Nothing was deployed.', op ->> 'department';
        end if;
      end if;
      v_status := coalesce(nullif(op ->> 'status', ''), 'todo');
      if not v_status = any(k_statuses) then
        raise exception 'Unknown status "%" for new task "%". Nothing was deployed.', v_status, op ->> 'title';
      end if;
      v_assignee := private.import_person(op ->> 'assignee_email');
      v_due := private.import_date(op ->> 'due_date');
      v_link := nullif(trim(op ->> 'link'), '');
      if v_link is not null and v_link !~* '^https?://' then
        raise exception 'Link for new task "%" must start with http:// or https://. Nothing was deployed.', op ->> 'title';
      end if;
      v_days := v_due - public.ist_today();

      insert into public.tasks (client_id, client_stage_id, department_id, title, description, assignee_id,
                                due_date, original_due_date, status, waiting_since, submission_url,
                                needs_review, client_dependent, blocks_stage, is_custom, position, created_by, priority)
      values (p_client_id, s.id, v_dept, trim(op ->> 'title'), nullif(trim(op ->> 'note'), ''), v_assignee,
              v_due, v_due, v_status::public.task_status,
              case when v_status = 'waiting_on_client' then now() end, v_link,
              false, false, false, true,
              coalesce((select max(x.position) + 1 from public.tasks x
                        where x.client_id = p_client_id and x.client_stage_id is not distinct from s.id), 1),
              v_uid,
              case when v_days is null then 'normal'
                   when v_days <= 1 then 'urgent'
                   when v_days = 2 then 'high'
                   when v_days <= 4 then 'normal'
                   else 'low' end::public.task_priority)
      returning id into v_new;
      select * into t from public.tasks where id = v_new;
      update public.tasks set completed_at = private.import_completed_at(t, v_status, v_due) where id = v_new;
      v_created := v_created || v_new;

    elsif op ->> 'kind' = 'set_launch_date' then
      v_date := private.import_date(op ->> 'date');
      if v_date is null then
        raise exception 'The launch date change has no date. Nothing was deployed.';
      end if;
      if v_launch_before is not null then
        raise exception 'The plan sets the launch date twice. Nothing was deployed.';
      end if;
      select * into s from public.client_stages
       where client_id = p_client_id and not is_post_launch
       order by position desc limit 1;
      if not found then
        raise exception '% has no launch stage. Nothing was deployed.', c.name;
      end if;
      v_launch_before := jsonb_build_object('stage_id', s.id, 'start_date', s.start_date, 'due_date', s.due_date);
      perform public.set_stage_dates(s.id, least(coalesce(s.start_date, v_date), v_date), v_date, false);
      v_launch_after := jsonb_build_object('stage_id', s.id, 'start_date', least(coalesce(s.start_date, v_date), v_date), 'due_date', v_date);

    else
      raise exception 'Unknown change type "%". Nothing was deployed.', op ->> 'kind';
    end if;
  end loop;

  -- Stages that finished in this deploy are dated by the tasks that hold them open, not today.
  update public.client_stages st
     set completed_at = x.done_at
    from (select k.client_stage_id, max(k.completed_at) as done_at
            from public.tasks k
           where k.client_id = p_client_id and k.client_stage_id is not null and k.blocks_stage
             and private.task_closed(k.status)
           group by k.client_stage_id) x
   where x.client_stage_id = st.id and st.client_id = p_client_id and st.status = 'done' and st.completed_at = now();

  insert into public.import_runs (client_id, file_name, summary, operations, before, after, created_task_ids,
                                  launch_before, launch_after, created_by)
  values (p_client_id, p_file_name, p_summary, p_operations, v_before, v_after, v_created,
          v_launch_before, v_launch_after, v_uid)
  returning id into v_run;
  return v_run;
end $$;

-- Undo the latest import of a client. A task is restored only while it still has exactly the values the
-- import gave it; a new task is removed only if nobody touched, commented on or attached files to it.
-- Anything changed since is left alone and listed in the report.
create function public.undo_import_run(p_run_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  r public.import_runs%rowtype;
  b jsonb;
  a jsonb;
  t public.tasks%rowtype;
  v_id uuid;
  v_restored int := 0;
  v_removed int := 0;
  v_kept text[] := '{}';
  v_report jsonb;
  s public.client_stages%rowtype;
begin
  if not private.is_admin() then
    raise exception 'Only admins can undo an import' using errcode = '42501';
  end if;
  select * into r from public.import_runs where id = p_run_id for update;
  if not found then
    raise exception 'Import not found';
  end if;
  if r.status <> 'applied' then
    raise exception 'This import is already undone';
  end if;
  if exists (select 1 from public.import_runs x
             where x.client_id = r.client_id and x.status = 'applied' and x.created_at > r.created_at) then
    raise exception 'Undo the newer import of this client first';
  end if;

  perform set_config('app.bulk_create', 'on', true);
  perform set_config('app.skip_shift', 'on', true);

  for b in select value from jsonb_array_elements(r.before) loop
    select value into a from jsonb_array_elements(r.after) where value ->> 'id' = b ->> 'id';
    select * into t from public.tasks where id = (b ->> 'id')::uuid for update;
    if not found then
      continue;
    end if;
    if t.status::text is distinct from a ->> 'status'
       or t.assignee_id is distinct from (a ->> 'assignee_id')::uuid
       or t.due_date is distinct from (a ->> 'due_date')::date
       or t.submission_url is distinct from a ->> 'submission_url'
       or t.description is distinct from a ->> 'description' then
      v_kept := v_kept || t.title;
      continue;
    end if;
    update public.tasks
       set status = (b ->> 'status')::public.task_status,
           assignee_id = (b ->> 'assignee_id')::uuid,
           due_date = (b ->> 'due_date')::date,
           completed_at = (b ->> 'completed_at')::timestamptz,
           waiting_since = (b ->> 'waiting_since')::timestamptz,
           submission_url = b ->> 'submission_url',
           description = b ->> 'description'
     where id = t.id;
    v_restored := v_restored + 1;
  end loop;

  foreach v_id in array r.created_task_ids loop
    select * into t from public.tasks where id = v_id;
    if not found then
      continue;
    end if;
    if t.updated_at > r.created_at
       or exists (select 1 from public.comments m where m.task_id = t.id)
       or exists (select 1 from public.files f where f.task_id = t.id) then
      v_kept := v_kept || t.title;
      continue;
    end if;
    delete from public.tasks where id = t.id;
    v_removed := v_removed + 1;
  end loop;

  if r.launch_before is not null then
    select * into s from public.client_stages where id = (r.launch_before ->> 'stage_id')::uuid;
    if found and s.due_date = (r.launch_after ->> 'due_date')::date then
      perform public.set_stage_dates(s.id, (r.launch_before ->> 'start_date')::date,
                                     (r.launch_before ->> 'due_date')::date, false);
    elsif found then
      v_kept := v_kept || 'Ads launch date';
    end if;
  end if;

  v_report := jsonb_build_object('restored', v_restored, 'removed', v_removed, 'kept_because_changed', to_jsonb(v_kept));
  update public.import_runs
     set status = 'undone', undone_by = auth.uid(), undone_at = now(), undo_report = v_report
   where id = r.id;
  return v_report;
end $$;

revoke execute on function private.import_person(text) from public;
revoke execute on function private.import_completed_at(public.tasks, text, date) from public;
revoke execute on function public.apply_import_plan(uuid, jsonb, text, text) from public, anon;
revoke execute on function public.undo_import_run(uuid) from public, anon;
grant execute on function public.apply_import_plan(uuid, jsonb, text, text) to authenticated;
grant execute on function public.undo_import_run(uuid) to authenticated;
