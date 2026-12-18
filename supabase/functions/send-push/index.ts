// Sends one alert to its person's devices as a pop-up (web push), so it arrives even with BrandChilly closed.
// Called by the database when an alert is saved (trigger notifications_push -> private.invoke_edge_function),
// never by the browser. "Verify JWT" must be off; the x-cron-secret header is checked instead.
// Secrets: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, CRON_SECRET (same value as the Vault secret cron_secret).
// Deploy with both files.
import { createClient } from 'npm:@supabase/supabase-js@2.57.4';
import { sendWebPush } from './webpush.ts';

const SUBJECT = 'https://brandchilly.github.io/Project-Management/';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

Deno.serve(async (req) => {
  const secret = Deno.env.get('CRON_SECRET');
  if (!secret || req.headers.get('x-cron-secret') !== secret) return json({ error: 'Forbidden' }, 403);
  const vapid = {
    publicKey: Deno.env.get('VAPID_PUBLIC_KEY') ?? '',
    privateKey: Deno.env.get('VAPID_PRIVATE_KEY') ?? '',
    subject: SUBJECT,
  };
  if (!vapid.publicKey || !vapid.privateKey) return json({ error: 'Push keys are not set' }, 500);

  let id: unknown;
  try {
    id = (await req.json()).notification_id;
  } catch {
    // handled below
  }
  if (typeof id !== 'string') return json({ error: 'Missing notification_id' }, 400);

  const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: n, error } = await db
    .from('notifications')
    .select('id, user_id, title, body, link')
    .eq('id', id)
    .maybeSingle();
  if (error) return json({ error: error.message }, 500);
  if (!n) return json({ sent: 0 });
  const { data: devices } = await db
    .from('push_subscriptions')
    .select('id, endpoint, p256dh, auth')
    .eq('user_id', n.user_id);

  // The service worker (public/push-sw.js) shows this; the id doubles as the tag, so the same alert never shows twice.
  const payload = JSON.stringify({
    id: n.id,
    title: n.title.slice(0, 200),
    body: (n.body ?? '').slice(0, 400),
    link: n.link ?? '/notifications',
  });
  let sent = 0;
  const gone: string[] = [];
  await Promise.all(
    (devices ?? []).map(async (d) => {
      try {
        const res = await sendWebPush(d, payload, vapid);
        if (res.ok) sent++;
        else if (res.status === 404 || res.status === 410) gone.push(d.id);
        else
          console.error(
            `push ${res.status} ${new URL(d.endpoint).host}: ${(await res.text()).slice(0, 200)}`
          );
      } catch (e) {
        console.error(`push failed ${new URL(d.endpoint).host}: ${e instanceof Error ? e.message : e}`);
      }
    })
  );
  if (gone.length) await db.from('push_subscriptions').delete().in('id', gone);
  return json({ sent, removed: gone.length });
});
