import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { supabase } from '@/lib/supabase';
import { VAPID_PUBLIC_KEY } from '@/lib/constants';

// Alert pop-ups. While BrandChilly is open, the realtime feed calls showPopup; while it is closed, the server
// pushes the alert (edge function send-push) and public/push-sw.js shows it. Both use the alert id as the
// tag, so one alert is one pop-up however many tabs are open.

const DEVICE_OFF = 'pms-popups-off'; // turned off for this device in Account
const PROMPT_DISMISSED = 'pms-popups-prompt-dismissed';
const ICON = `${import.meta.env.BASE_URL}pwa-192x192.png`;

// unsupported: e.g. iPhone Safari outside the Home Screen app. ask: the browser has not asked yet.
export type PopupStatus = 'unsupported' | 'blocked' | 'ask' | 'off' | 'on';

function flag(key: string, value?: boolean) {
  try {
    if (value === undefined) return localStorage.getItem(key) === '1';
    if (value) localStorage.setItem(key, '1');
    else localStorage.removeItem(key);
  } catch {
    // Blocked storage: treated as "not set".
  }
  return false;
}

export function popupStatus(): PopupStatus {
  if (!('Notification' in window) || !('serviceWorker' in navigator)) return 'unsupported';
  if (Notification.permission === 'denied') return 'blocked';
  if (Notification.permission === 'default') return 'ask';
  return flag(DEVICE_OFF) ? 'off' : 'on';
}

export const showPopupPrompt = () => popupStatus() === 'ask' && !flag(PROMPT_DISMISSED);
export const dismissPopupPrompt = () => flag(PROMPT_DISMISSED, true);

// The dev server has no service worker; the built app always has one.
const registration = async () => (await navigator.serviceWorker.getRegistration()) ?? null;

function keyBytes(b64u: string) {
  const bin = atob(b64u.replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

// Registers this device for pop-ups while BrandChilly is closed. Safe on every start (same device = same row).
async function syncDevice() {
  if (popupStatus() !== 'on' || !('PushManager' in window)) return;
  const reg = await registration();
  if (!reg) return;
  const sub =
    (await reg.pushManager.getSubscription()) ??
    (await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: keyBytes(VAPID_PUBLIC_KEY),
    }));
  const keys = sub.toJSON().keys ?? {};
  const { error } = await supabase.rpc('save_push_subscription', {
    p_endpoint: sub.endpoint,
    p_p256dh: keys.p256dh ?? '',
    p_auth: keys.auth ?? '',
    p_user_agent: navigator.userAgent,
  });
  if (error) throw error;
}

const warn = (e: unknown) =>
  console.warn('Pop-ups while BrandChilly is closed are not set up on this device:', e);

export async function turnOnPopups(): Promise<PopupStatus> {
  if (popupStatus() === 'unsupported') return 'unsupported';
  flag(DEVICE_OFF, false);
  if (Notification.permission === 'default') await Notification.requestPermission();
  // Pop-ups while open work without this; a failure here only affects the closed-browser ones.
  await syncDevice().catch(warn);
  return popupStatus();
}

// Stops pushes to this device for the signed-in person. Used by sign-out, so it never throws or hangs.
export async function forgetDevice() {
  const work = (async () => {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) return;
    const sub = await (await registration())?.pushManager.getSubscription();
    if (!sub) return;
    await supabase.rpc('remove_push_subscription', { p_endpoint: sub.endpoint });
    await sub.unsubscribe();
  })().catch(() => undefined);
  await Promise.race([work, new Promise((r) => setTimeout(r, 3000))]);
}

export async function turnOffPopups() {
  flag(DEVICE_OFF, true);
  await forgetDevice();
}

export interface PopupAlert {
  id: string;
  type: string;
  title: string;
  body: string | null;
  link: string | null;
}

export async function showPopup(n: PopupAlert, mutes: readonly string[]) {
  if (popupStatus() !== 'on' || mutes.includes(n.type)) return;
  const link = n.link ?? '/notifications';
  const options = { body: n.body ?? '', tag: n.id, icon: ICON, badge: ICON, data: { link } };
  const reg = await registration();
  if (reg) return reg.showNotification(n.title, options);
  const popup = new Notification(n.title, options);
  popup.onclick = () => {
    window.focus();
    window.location.hash = `#${link}`;
    popup.close();
  };
}

// Keeps this device registered, and opens the page a clicked pop-up points to (sent by push-sw.js).
export function usePopups(userId: string | undefined) {
  const navigate = useNavigate();
  useEffect(() => {
    if (userId) syncDevice().catch(warn);
  }, [userId]);
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    const onMessage = (e: MessageEvent) => {
      const link = e.data?.type === 'pms-open' ? e.data.link : null;
      if (typeof link === 'string' && link.startsWith('/')) navigate(link);
    };
    navigator.serviceWorker.addEventListener('message', onMessage);
    navigator.serviceWorker.startMessages();
    return () => navigator.serviceWorker.removeEventListener('message', onMessage);
  }, [navigate]);
}
