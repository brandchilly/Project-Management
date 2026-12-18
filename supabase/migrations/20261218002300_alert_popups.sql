-- Alert pop-ups on computers and phones. Every alert already lands in public.notifications; the app shows a
-- pop-up for it while BrandChilly is open, and web push (edge function send-push) delivers it while closed.
-- Each person chooses which alert types pop up (popup_mutes); an admin can change anyone's choice.

alter table public.profiles add column popup_mutes text[] not null default '{}';

-- One row per device (browser) that allowed pop-ups. Only the functions below and send-push
-- (service role) touch it, so there are no policies.
create table public.push_subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  endpoint text not null unique,
  p256dh text not null,
  auth text not null,
  user_agent text,
  created_at timestamptz not null default now()
);
create index push_subscriptions_user_idx on public.push_subscriptions (user_id);
alter table public.push_subscriptions enable row level security;

-- Saves this device for the signed-in person. A device that someone else used before moves to them.
create function public.save_push_subscription(p_endpoint text, p_p256dh text, p_auth text, p_user_agent text default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  if private.my_role() is null then
    raise exception 'Not signed in';
  end if;
  if coalesce(p_endpoint, '') !~ '^https://' or length(p_endpoint) > 1000
     or coalesce(p_p256dh, '') = '' or length(p_p256dh) > 200
     or coalesce(p_auth, '') = '' or length(p_auth) > 100 then
    raise exception 'Invalid push subscription';
  end if;
  insert into push_subscriptions (user_id, endpoint, p256dh, auth, user_agent)
  values (auth.uid(), p_endpoint, p_p256dh, p_auth, left(p_user_agent, 300))
  on conflict (endpoint) do update
    set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, user_agent = excluded.user_agent;
end $$;

-- Sign-out or "turn off on this device".
create function public.remove_push_subscription(p_endpoint text) returns void
language sql security definer set search_path = public as $$
  delete from push_subscriptions where endpoint = p_endpoint and user_id = auth.uid();
$$;

-- Which alert types do NOT pop up for a person. Themselves, or any person for an admin.
create function public.set_popup_mutes(p_user_id uuid, p_mutes text[]) returns void
language plpgsql security definer set search_path = public as $$
begin
  if private.my_role() is null then
    raise exception 'Not signed in';
  end if;
  if p_user_id is distinct from auth.uid() and not private.is_admin() then
    raise exception 'Only admins can change someone else''s alert settings';
  end if;
  if coalesce(array_length(p_mutes, 1), 0) > 50 or exists (select 1 from unnest(p_mutes) m where m !~ '^[a-z_]{1,40}$') then
    raise exception 'Invalid alert types';
  end if;
  update profiles set popup_mutes = coalesce(array(select distinct m from unnest(p_mutes) m order by m), '{}')
  where id = p_user_id;
  if not found then
    raise exception 'Person not found';
  end if;
end $$;

-- Account > "Send a test": a real alert, so it travels the same way as every other one.
create function public.send_test_popup() returns void
language plpgsql security definer set search_path = public as $$
begin
  if private.my_role() is null then
    raise exception 'Not signed in';
  end if;
  perform private.notify(auth.uid(), 'test_popup', 'Test pop-up from BrandChilly',
    'Pop-ups are working on this device.', '/account', '{}');
end $$;

-- A new alert for someone with a registered device, of a type they did not switch off: hand it to send-push.
-- invoke_edge_function only queues the call (pg_net) and does nothing until its Vault secrets exist.
-- Any failure here is swallowed: saving the alert must never fail because of a pop-up.
create function private.push_notification() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from push_subscriptions s where s.user_id = new.user_id)
     and not exists (select 1 from profiles p where p.id = new.user_id and new.type = any (p.popup_mutes)) then
    begin
      perform private.invoke_edge_function('send-push', jsonb_build_object('notification_id', new.id));
    exception when others then
      raise warning 'push for notification % not queued: %', new.id, sqlerrm;
    end;
  end if;
  return null;
end $$;

create trigger notifications_push after insert on public.notifications
  for each row execute function private.push_notification();

revoke execute on function public.save_push_subscription(text, text, text, text) from public, anon;
revoke execute on function public.remove_push_subscription(text) from public, anon;
revoke execute on function public.set_popup_mutes(uuid, text[]) from public, anon;
revoke execute on function public.send_test_popup() from public, anon;
grant execute on function public.save_push_subscription(text, text, text, text) to authenticated;
grant execute on function public.remove_push_subscription(text) to authenticated;
grant execute on function public.set_popup_mutes(uuid, text[]) to authenticated;
grant execute on function public.send_test_popup() to authenticated;
