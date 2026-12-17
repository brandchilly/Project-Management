-- BrandChilly PMS: one-time move of all Editor work to Media (17-12-2026).
-- Paste into Supabase > SQL Editor and click Run. A second run is refused.
--
-- 1. Standard task lists (every service): tasks of the Editor department (VSL Edited Video, Ads Editing)
--    now belong to Media, so new clients' editing tasks go to Media (and its default/only member).
-- 2. Every existing task of the Editor department (any client, open or closed, including custom and
--    team tasks) moves to Media. The person on a task is never changed.
-- The Editor department itself is left as it is. Runs in one transaction: if anything fails, nothing
-- is applied.

begin;

create schema if not exists private;
create table if not exists private.applied_migrations (
  version text primary key,
  name text not null,
  applied_at timestamptz not null default now()
);

do $$ begin
  if exists (select 1 from private.applied_migrations where version = 'editor_to_media_2026-12-17') then
    raise exception 'Editor work was already moved to Media.';
  end if;
  if not exists (select 1 from public.departments where name = 'Editor') then
    raise exception 'Department "Editor" not found.';
  end if;
  if not exists (select 1 from public.departments where name = 'Media') then
    raise exception 'Department "Media" not found.';
  end if;
end $$;

create temp table ids on commit drop as
select (select id from public.departments where name = 'Editor') as editor,
       (select id from public.departments where name = 'Media') as media;

-- The version trigger bumps once per changed row; step each changed service by one.
create temp table versions_before on commit drop as select id, version from public.templates;

update public.template_tasks tt
   set department_id = ids.media,
       extra_department_ids = private.clean_department_ids(array_remove(tt.extra_department_ids, ids.editor), ids.media)
  from ids
 where tt.department_id = ids.editor;

-- A task listing Editor only as an extra department gets Media instead (unless Media is already its main one).
update public.template_tasks tt
   set extra_department_ids = private.clean_department_ids(array_append(array_remove(tt.extra_department_ids, ids.editor), ids.media), tt.department_id)
  from ids
 where ids.editor = any(tt.extra_department_ids);

update public.templates t
   set version = v.version + 1
  from versions_before v
 where v.id = t.id and t.version <> v.version;

update public.tasks k
   set department_id = ids.media
  from ids
 where k.department_id = ids.editor;

insert into private.applied_migrations (version, name)
values ('editor_to_media_2026-12-17', 'editor_to_media_2026-12-17.sql');

commit;

-- Result to check: nothing should be left under Editor.
select 'standard tasks still under Editor' as what,
       count(*) as n from public.template_tasks tt join public.departments d on d.id = tt.department_id where d.name = 'Editor'
union all
select 'client tasks still under Editor', count(*) from public.tasks k join public.departments d on d.id = k.department_id where d.name = 'Editor'
union all
select 'standard tasks under Media', count(*) from public.template_tasks tt join public.departments d on d.id = tt.department_id where d.name = 'Media'
union all
select 'client tasks under Media', count(*) from public.tasks k join public.departments d on d.id = k.department_id where d.name = 'Media';
