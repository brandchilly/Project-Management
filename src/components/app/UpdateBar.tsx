import { useEffect, useState } from 'react';
import { registerSW } from 'virtual:pwa-register';
import { Button } from '@/components/ui/Button';

// New versions. Opening the app always gets the newest one (vite.config.ts); this is for tabs left open. Looks
// every 30 minutes and when the tab comes back into view, then offers a button instead of interrupting typing.
let ready = false;
registerSW({
  immediate: true,
  onRegisteredSW(_url, reg) {
    if (!reg) return;
    const check = () => void reg.update().catch(() => undefined);
    setInterval(check, 30 * 60 * 1000);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') check();
    });
  },
  async onNeedReload() {
    // Also fires when the page itself is already the new version and only its saved copy was behind.
    const page = await fetch(import.meta.env.BASE_URL + 'index.html').then((r) => r.text()).catch(() => '');
    if (page.includes(new URL(import.meta.url).pathname)) return;
    ready = true;
    window.dispatchEvent(new Event('pms-update-ready'));
  },
});

export function UpdateBar() {
  const [show, setShow] = useState(ready);
  useEffect(() => {
    const on = () => setShow(true);
    window.addEventListener('pms-update-ready', on);
    return () => window.removeEventListener('pms-update-ready', on);
  }, []);
  if (!show) return null;
  return (
    <div
      role="status"
      className="fixed inset-x-4 bottom-24 z-[60] mx-auto flex max-w-md items-center gap-3 rounded-2xl border border-graphite-700 bg-ink-100 px-4 py-3 shadow-card lg:bottom-6"
    >
      <p className="flex-1 text-sm text-graphite-200">A new version of BrandChilly is ready.</p>
      <Button size="sm" onClick={() => window.location.reload()}>
        Reload
      </Button>
    </div>
  );
}
