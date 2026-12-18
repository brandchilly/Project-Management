-- BrandChilly PMS: stages as in the team sheet (18-12-2026).
-- Paste into Supabase > SQL Editor and click Run. A second run is refused. Runs in one transaction: if a
-- service or client doesn't look as expected, it stops and changes nothing. Plain characters only.
--
-- Every service (what new clients get):
--  1. The "Offer Creation" stage is removed. "Landing Page, VSL Content, Ads Script" becomes stage 3 and takes
--     over its days (Day 3-6), so the later stages and the launch day don't move. Later stages move up one
--     number: 4 Tech, 5 VSL Shoot & Ads Edit, 6 Campaign Setup, 7 Ads Launch, then Post-launch.
--  2. Stage 3 holds tasks 4-10: Client Contact Details (from Onboarding, due on the stage's first day),
--     Client Testimonials (from Post-launch, due on its last day), Offer Creation (due day unchanged) and
--     7-10 as before. Client Photos (14) moves to VSL Shoot & Ads Edit, due on that stage's first day.
-- Every existing client:
--  3. Same stages. The Landing Page stage now starts on the old Offer Creation start date; no other stage
--     date and no launch date changes. Offer Creation's tasks move into it.
--  4. Contact Details, Testimonials and Client Photos move to their new stage; open ones get the due day
--     above, in the client's own stage. Exception: an open one whose new stage is already finished stays
--     where it is, so no finished stage reopens. Closed ones move and keep their dates.
-- People, teams, statuses and task numbers are not changed. Nothing shifts anyone's schedule.

begin;

create schema if not exists private;
create table if not exists private.applied_migrations (
  version text primary key,
  name text not null,
  applied_at timestamptz not null default now()
);

do $$ begin
  if exists (select 1 from private.applied_migrations where version = 'stages_from_sheet_2026-12-18') then
    raise exception 'The stages from the sheet of 18-12-2026 are already applied.';
  end if;
end $$;

-- Moving tasks between stages must never shift a client's schedule.
select set_config('app.skip_shift', 'on', true);

-- Names are compared on letters and digits only, so dashes and spaces don't matter.
create function pg_temp.k(p text) returns text language sql immutable as $$
  select lower(regexp_replace(coalesce(p, ''), '[^A-Za-z0-9]', '', 'g'))
$$;

-- The three moving standard tasks, by sheet number and name.
create temp table moving (no int, key text, what text, to_stage text) on commit drop;
insert into moving values
  (4,  'clientcontactdetailswhatsappnoemailid', 'contact', 'landing'),
  (5,  'clienttestimonials', 'testimonials', 'landing'),
  (14, 'clientphotos', 'photos', 'vsl');

---------------------------------------------------------------------------
-- Services
---------------------------------------------------------------------------
create temp table tpl on commit drop as
select t.id as template_id, t.name, t.version,
  (select s.id from public.template_stages s where s.template_id = t.id and not s.is_post_launch
      and s.position = 3 and pg_temp.k(s.name) = 'offercreation') as offer_id,
  (select s.id from public.template_stages s where s.template_id = t.id and not s.is_post_launch
      and s.position = 4 and pg_temp.k(s.name) = 'landingpagevslcontentadsscript') as landing_id,
  (select s.id from public.template_stages s where s.template_id = t.id and not s.is_post_launch
      and s.position = 6 and pg_temp.k(s.name) = 'vslshootadsedit') as vsl_id
from public.templates t;

create temp table ttask on commit drop as
select tt.id, s.template_id, m.what, m.to_stage
from public.template_tasks tt
join public.template_stages s on s.id = tt.template_stage_id
join moving m on m.no = tt.task_no and m.key = pg_temp.k(tt.title);

do $$
declare r record;
begin
  for r in select * from tpl loop
    if r.offer_id is null or r.landing_id is null or r.vsl_id is null then
      raise exception 'Service "%": stages 3 Offer Creation, 4 Landing Page... and 6 VSL Shoot... not found as expected. Nothing was changed.', r.name;
    end if;
    if (select count(distinct what) from ttask where template_id = r.template_id) <> 3
       or (select count(*) from ttask where template_id = r.template_id) <> 3 then
      raise exception 'Service "%": tasks 4 Contact Details, 5 Testimonials and 14 Client Photos not found once each. Nothing was changed.', r.name;
    end if;
  end loop;
end $$;

-- 1. Stage 3 takes over Offer Creation's days, gets its tasks; the empty stage goes; later stages move up.
update public.template_stages l
   set duration_days = l.duration_days + greatest(o.duration_days, 1)
  from tpl, public.template_stages o
 where l.id = tpl.landing_id and o.id = tpl.offer_id;

update public.template_tasks tt set template_stage_id = tpl.landing_id
  from tpl where tt.template_stage_id = tpl.offer_id;

delete from public.template_stages s using tpl where s.id = tpl.offer_id;

update public.template_stages s set position = s.position - 1
  from tpl where s.template_id = tpl.template_id and s.position > 3;

-- 2. The three moving tasks: new stage, and the due day from the new stage plan.
update public.template_tasks tt
   set template_stage_id = case x.to_stage when 'landing' then tpl.landing_id else tpl.vsl_id end
  from ttask x join tpl on tpl.template_id = x.template_id
 where tt.id = x.id;

update public.template_tasks tt
   set due_day_offset = case x.what when 'testimonials' then o.end_offset else o.start_offset end
  from ttask x
  join tpl on tpl.template_id = x.template_id
  join lateral private.template_stage_offsets(x.template_id) o
    on o.template_stage_id = case x.to_stage when 'landing' then tpl.landing_id else tpl.vsl_id end
 where tt.id = x.id;

-- Order inside every stage by task number (tasks without a number come after, in their old order).
update public.template_tasks tt
   set position = x.rn
  from (select t.id, row_number() over (partition by t.template_stage_id order by t.task_no nulls last, t.position) as rn
          from public.template_tasks t
          join public.template_stages s on s.id = t.template_stage_id
          join tpl on tpl.template_id = s.template_id) x
 where x.id = tt.id and tt.position <> x.rn;

-- The version trigger bumps once per changed row; step each service by one.
update public.templates t set version = tpl.version + 1 from tpl where tpl.template_id = t.id;

---------------------------------------------------------------------------
-- Existing clients
---------------------------------------------------------------------------
create temp table cl on commit drop as
select c.id as client_id, c.name,
  (select s.id from public.client_stages s where s.client_id = c.id and not s.is_post_launch
      and s.position = 3 and pg_temp.k(s.name) = 'offercreation') as offer_id,
  (select s.id from public.client_stages s where s.client_id = c.id and not s.is_post_launch
      and s.position = 4 and pg_temp.k(s.name) = 'landingpagevslcontentadsscript') as landing_id,
  (select s.id from public.client_stages s where s.client_id = c.id and not s.is_post_launch
      and s.position = 6 and pg_temp.k(s.name) = 'vslshootadsedit') as vsl_id,
  exists (select 1 from public.client_stages s where s.client_id = c.id) as has_stages
from public.clients c;

do $$
declare r record;
begin
  for r in select * from cl where has_stages and (offer_id is null or landing_id is null or vsl_id is null) loop
    raise exception 'Client "%": stages 3 Offer Creation, 4 Landing Page... and 6 VSL Shoot... not found as expected. Nothing was changed.', r.name;
  end loop;
end $$;
delete from cl where not has_stages;

-- What happened per client, shown at the end.
create temp table report (client text, what text, detail text);

-- 3. The Landing Page stage starts where Offer Creation started, and takes its tasks.
update public.client_stages l
   set start_date = least(o.start_date, l.start_date)
  from cl, public.client_stages o
 where l.id = cl.landing_id and o.id = cl.offer_id
   and o.start_date is not null and o.start_date < coalesce(l.start_date, o.start_date + 1);

update public.tasks t set client_stage_id = cl.landing_id
  from cl where t.client_stage_id = cl.offer_id;

-- 4. The moving tasks: every copy (also split copies), by standard task or, if unlinked, number and name.
create temp table kmove on commit drop as
select t.id, t.title, cl.client_id, cl.name as client, m.what,
       case m.to_stage when 'landing' then cl.landing_id else cl.vsl_id end as target_id,
       private.task_closed(t.status) as closed, t.client_stage_id
from public.tasks t
join cl on cl.client_id = t.client_id
join moving m on (t.template_task_id in (select id from ttask where what = m.what))
              or (t.template_task_id is null and t.task_no = m.no and pg_temp.k(t.title) = m.key);

insert into report
select k.client, 'kept in its stage (new stage already finished)', k.title
from kmove k join public.client_stages s on s.id = k.target_id
where not k.closed and s.status = 'done' and k.client_stage_id is distinct from k.target_id;

update public.tasks t
   set client_stage_id = k.target_id,
       due_date = case
         when k.closed then t.due_date
         when k.what = 'testimonials' then coalesce(s.due_date, t.due_date)
         else coalesce(s.start_date, t.due_date) end
  from kmove k join public.client_stages s on s.id = k.target_id
 where t.id = k.id
   and k.client_stage_id is distinct from k.target_id
   and (k.closed or s.status <> 'done');

insert into report
select k.client, case when k.closed then 'moved (closed, dates kept)' else 'moved, due ' || to_char(t.due_date, 'DD-MM-YYYY') end, k.title
from kmove k join public.tasks t on t.id = k.id
where t.client_stage_id = k.target_id and k.client_stage_id is distinct from k.target_id;

-- The empty Offer Creation stage goes; later stages move up one number (in two steps: numbers are unique).
do $$ begin
  if exists (select 1 from public.tasks t join cl on cl.offer_id = t.client_stage_id) then
    raise exception 'A task is still in an Offer Creation stage. Nothing was changed.';
  end if;
end $$;
delete from public.client_stages s using cl where s.id = cl.offer_id;
update public.client_stages s set position = s.position + 1000
  from cl where s.client_id = cl.client_id and s.position > 3;
update public.client_stages s set position = s.position - 1001
  from cl where s.client_id = cl.client_id and s.position > 1000;

-- Stage 3 now starts earlier: bring its status up to date (no schedule shift, see above).
do $$
declare v uuid;
begin
  for v in select landing_id from cl loop
    perform private.recompute_stage(v);
  end loop;
end $$;

insert into report
select cl.name, 'stages', string_agg(s.position || ' ' || s.name || ' (' || s.status || ')', ', ' order by s.is_post_launch, s.position)
from cl join public.client_stages s on s.client_id = cl.client_id
group by cl.name;

insert into private.applied_migrations (version, name)
values ('stages_from_sheet_2026-12-18', 'stages_from_sheet_2026-12-18.sql');

commit;

-- Result to check: every client's new stages, and each moved or kept task.
select client, what, detail from report order by client, what = 'stages' desc, what, detail;
