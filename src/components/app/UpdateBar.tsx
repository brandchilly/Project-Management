import { useEffect, useState } from 'react';
import { registerSW } from 'virtual:pwa-register';
import { Button } from '@/components/ui/Button';

// New versions. Without this, a tab left open all day kept the old version (the browser only looks for one
// when the page is opened). Looks on start, every 30 minutes and when the tab comes back into view. Right
// after opening, nothing can be lost, so it reloads; later it offers a button instead of interrupting typing.
const opened = Date.now();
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
  onNeedReload() {
    if (Date.now() - opened < 20_000) window.location.reload();
    else {
      ready = true;
      window.dispatchEvent(new Event('pms-update-ready'));
    }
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
