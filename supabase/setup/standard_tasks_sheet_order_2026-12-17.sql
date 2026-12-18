-- BrandChilly PMS: standard tasks numbered and named exactly as the team sheet (17-12-2026).
-- Paste into Supabase > SQL Editor and click Run. A second run is refused. Runs in one transaction:
-- if any of the 24 standard tasks isn't found in a service, it stops and changes nothing.
-- Plain characters only, so it can be copied safely.
--
-- In both services and on every client:
--  1. Numbers 1-24 as in the sheet (Client Contact Details #4, Client Testimonials #5, ... Ads performance Review #24).
--  2. Names exactly as in the sheet.
--  3. Access Request - Domain moves to stage 5 (Tech); Access Requests IG / Meta Ads Mgr / FB page move to
--     stage 7 (Campaign Setup), before Campaign Setup. New clients get them due on that stage's first day;
--     existing clients' open copies move to that stage's start date (closed copies keep their dates).
--  4. Tasks are ordered inside each stage by the new numbers.
-- People, teams and statuses are not changed.

begin;

create schema if not exists private;
create table if not exists private.applied_migrations (
  version text primary key,
  name text not null,
  applied_at timestamptz not null default now()
);

do $$ begin
  if exists (select 1 from private.applied_migrations where version = 'standard_tasks_sheet_order_2026-12-17') then
    raise exception 'The sheet numbering and names of 17-12-2026 are already applied.';
  end if;
end $$;

-- Moving tasks between stages must never shift a client's schedule.
select set_config('app.skip_shift', 'on', true);

-- Current task (number + name, compared on letters and digits only, so dashes don't matter) -> sheet
-- number, sheet name and, for the access requests, the stage they move to.
create temp table sheet_map (old_no int, old_key text, new_no int, new_title text, to_stage int) on commit drop;
insert into sheet_map (old_no, old_key, new_no, new_title, to_stage) values
  (1,  'clientonboardingsheetcreation', 1, 'Client Onboarding Sheet Creation', null),
  (2,  'clientonboardingcall', 2, 'Client Onboarding call', null),
  (3,  'clientbrainstormingnichediscussionproblemtosolutionroadmap', 3, 'Client Brainstoming / Niche Dis, Problem to solution road map', null),
  (25, 'clientcontactdetailswhatsappnoemailid', 4, 'Client Contact Details - WhatsApp No. & Email ID', null),
  (4,  'clienttestimonials', 5, 'Client Testimonials', null),
  (5,  'offercreation', 6, 'Offer Creation', null),
  (6,  'landingpagecopy', 7, 'Landing Page', null),
  (7,  'vsllongscript', 8, 'VSL(Video Sales Letter) Long Script', null),
  (8,  'adsshortscripts', 9, 'Ads Short Scripts', null),
  (9,  'brandcolortheme', 10, 'Brand Color Theme', null),
  (10, 'landingpagelpforms', 11, 'Landing Page (LP) / Forms', null),
  (11, 'crm', 12, 'CRM', null),
  (12, 'accessrequestdomain', 13, 'Access Request - Domain', 5),
  (13, 'clientphotos', 14, 'Client Photos', null),
  (14, 'videoshoot', 15, 'Video Shoot', null),
  (15, 'vsleditedvideo', 16, 'VSL (Video Sales Letter) Edited Video', null),
  (16, 'adsediting', 17, 'Ads Editing', null),
  (17, 'stillgraphics', 18, 'Still Graphics', null),
  (18, 'accessrequestig', 19, 'Access Request - IG', 7),
  (19, 'accessrequestmetaadsmanager', 20, 'Access Request - Meta Ads Mgr', 7),
  (20, 'accessrequestfbpage', 21, 'Access Request - FB page', 7),
  (21, 'campaignsetup', 22, 'Campaign Setup', null),
  (22, 'adslaunch', 23, 'Ads Launch', null),
  (23, 'adsperformancereview', 24, 'Ads performance Review', null);

-- The standard tasks of every service, found by current number and name.
create temp table tmap on commit drop as
select tt.id, tt.template_stage_id, s.template_id, m.*
from public.template_tasks tt
join public.template_stages s on s.id = tt.template_stage_id
join sheet_map m on m.old_no = tt.task_no
                and m.old_key = lower(regexp_replace(tt.title, '[^A-Za-z0-9]', '', 'g'));

do $$
declare
  r record;
  v_n int;
begin
  for r in select t.id, t.name from public.templates t loop
    select count(*) into v_n from tmap where template_id = r.id;
    if v_n <> 24 then
      raise exception 'Service "%": found % of the 24 standard tasks. Nothing was changed.', r.name, v_n;
    end if;
  end loop;
end $$;

create temp table versions_before on commit drop as select id, version from public.templates;

-- Target stage and its first working day (offset from Day 0) for the moved access requests.
create temp table stage_target on commit drop as
select m.id as template_task_id, o.template_stage_id, o.start_offset
from tmap m
join lateral private.template_stage_offsets(m.template_id) o on o.stage_position = m.to_stage and not o.is_post_launch
where m.to_stage is not null;

do $$ begin
  if (select count(*) from stage_target) <> (select count(*) from tmap where to_stage is not null) then
    raise exception 'A target stage (Tech or Campaign Setup) is missing in a service. Nothing was changed.';
  end if;
end $$;

-- 1-3 on the standard lists.
update public.template_tasks tt
   set task_no = m.new_no,
       title = m.new_title,
       template_stage_id = coalesce(st.template_stage_id, tt.template_stage_id),
       due_day_offset = coalesce(st.start_offset, tt.due_day_offset)
  from tmap m
  left join stage_target st on st.template_task_id = m.id
 where tt.id = m.id;

-- 4. Order inside each stage by number (tasks without a number keep coming after, in their old order).
update public.template_tasks tt
   set position = x.rn
  from (select id, row_number() over (partition by template_stage_id order by task_no nulls last, position) as rn
          from public.template_tasks
         where template_stage_id in (select s.id from public.template_stages s join tmap m on m.template_id = s.template_id)) x
 where x.id = tt.id and tt.position <> x.rn;

update public.templates t
   set version = v.version + 1
  from versions_before v
 where v.id = t.id and t.version <> v.version;

-- Every client's copies of the standard tasks: number, name and order.
update public.tasks k
   set task_no = tt.task_no,
       title = tt.title,
       position = tt.position
  from tmap m
  join public.template_tasks tt on tt.id = m.id
 where k.template_task_id = m.id
   and (k.task_no is distinct from tt.task_no or k.title is distinct from tt.title or k.position is distinct from tt.position);

-- Access requests on existing clients: into the client's matching stage; open copies due on its first day.
update public.tasks k
   set client_stage_id = cs.id,
       due_date = case when private.task_closed(k.status) then k.due_date else coalesce(cs.start_date, k.due_date) end
  from tmap m
  join public.client_stages cs on true
 where k.template_task_id = m.id
   and m.to_stage is not null
   and cs.client_id = k.client_id and cs.position = m.to_stage and not cs.is_post_launch
   and k.client_stage_id is distinct from cs.id;

insert into private.applied_migrations (version, name)
values ('standard_tasks_sheet_order_2026-12-17', 'standard_tasks_sheet_order_2026-12-17.sql');

commit;

-- Result to check: each service's standard list in stage order.
select t.name as service, s.position as stage, tt.position, tt.task_no, tt.title, d.name as department, tt.due_day_offset as due_day
from public.template_tasks tt
join public.template_stages s on s.id = tt.template_stage_id
join public.templates t on t.id = s.template_id
left join public.departments d on d.id = tt.department_id
order by t.name, s.position, tt.position;
