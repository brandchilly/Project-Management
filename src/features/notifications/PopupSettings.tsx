import { useEffect, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { BellRing, X } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/Card';
import { Switch } from '@/components/ui/Switch';
import { useToast } from '@/components/ui/Toast';
import { useAuth } from '@/hooks/useAuth';
import { supabase, errorMessage } from '@/lib/supabase';
import { queryKeys } from '@/lib/query-keys';
import { POPUP_TYPES, type UserRole } from '@/lib/constants';
import {
  dismissPopupPrompt,
  popupStatus,
  showPopupPrompt,
  turnOffPopups,
  turnOnPopups,
  type PopupStatus,
} from './popups';

// Which alert types pop up for a person. Used by Account (yourself) and Admin > Users (anyone).
export function PopupTypeSwitches({
  userId,
  role,
  mutes,
}: {
  userId: string;
  role: UserRole | null;
  mutes: string[];
}) {
  const { profile, refreshProfile } = useAuth();
  const { toast } = useToast();
  const qc = useQueryClient();
  const [muted, setMuted] = useState(() => new Set(mutes));
  const mutesKey = mutes.join(',');
  useEffect(() => setMuted(new Set(mutesKey ? mutesKey.split(',') : [])), [userId, mutesKey]);

  const save = useMutation({
    mutationFn: async (next: Set<string>) => {
      const { error } = await supabase.rpc('set_popup_mutes', { p_user_id: userId, p_mutes: [...next] });
      if (error) throw new Error(errorMessage(error));
    },
    onSuccess: () => {
      if (userId === profile?.id) void refreshProfile();
      void qc.invalidateQueries({ queryKey: queryKeys.profiles });
    },
    onError: (e: Error) => {
      setMuted(new Set(mutes));
      toast({ type: 'error', title: 'Could not save', description: e.message });
    },
  });

  const managers = role === 'admin' || role === 'manager';
  const toggle = (type: string, on: boolean) => {
    const next = new Set(muted);
    if (on) next.delete(type);
    else next.add(type);
    setMuted(next);
    save.mutate(next);
  };

  return (
    <ul className="divide-y divide-graphite-800">
      {POPUP_TYPES.filter((t) => managers || !t.managers).map((t) => (
        <li key={t.type}>
          <label className="flex min-h-[48px] items-center justify-between gap-4">
            <span className="text-sm text-graphite-200">{t.label}</span>
            <Switch
              checked={!muted.has(t.type)}
              disabled={save.isPending}
              onCheckedChange={(on) => toggle(t.type, on)}
            />
          </label>
        </li>
      ))}
    </ul>
  );
}

const STATUS_TEXT: Record<PopupStatus, string> = {
  on: 'On for this device.',
  off: 'Off for this device.',
  ask: 'Not turned on for this device yet.',
  blocked:
    'Blocked for this site in the browser. Click the icon left of the web address › Site settings › Notifications › Allow, then reload.',
  unsupported:
    'This browser cannot show pop-ups. On iPhone or iPad: open BrandChilly in Safari › Share › Add to Home Screen, then open it from the Home Screen and turn pop-ups on there.',
};

export function PopupSettingsCard() {
  const { profile } = useAuth();
  const { toast } = useToast();
  const [status, setStatus] = useState(popupStatus);
  const [busy, setBusy] = useState(false);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
    } finally {
      setStatus(popupStatus());
      setBusy(false);
    }
  };
  const test = () =>
    run(async () => {
      const { error } = await supabase.rpc('send_test_popup');
      if (error) toast({ type: 'error', title: 'Could not send the test', description: errorMessage(error) });
    });

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <BellRing className="h-4 w-4 text-gold-400" />
          Pop-ups on this computer or phone
        </CardTitle>
        <CardDescription>
          A pop-up for each new alert, even when BrandChilly is closed. Everything still shows in Alerts.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <p className="text-sm text-graphite-300">{STATUS_TEXT[status]}</p>
        <div className="flex flex-wrap gap-2">
          {(status === 'ask' || status === 'off') && (
            <Button disabled={busy} onClick={() => run(turnOnPopups)}>
              Turn on for this device
            </Button>
          )}
          {status === 'on' && (
            <>
              <Button variant="secondary" disabled={busy} onClick={test}>
                Send a test
              </Button>
              <Button variant="ghost" disabled={busy} onClick={() => run(turnOffPopups)}>
                Turn off for this device
              </Button>
            </>
          )}
        </div>
        {profile && (
          <div>
            <p className="mb-1 text-xs font-medium uppercase tracking-wider text-graphite-500">
              Which alerts pop up
            </p>
            <PopupTypeSwitches userId={profile.id} role={profile.role} mutes={profile.popup_mutes ?? []} />
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// One-time invitation after login. Browsers only allow the permission question after a click.
export function PopupPrompt() {
  const [show, setShow] = useState(showPopupPrompt);
  if (!show) return null;
  const close = () => {
    dismissPopupPrompt();
    setShow(false);
  };
  return (
    <div className="mb-4 flex flex-wrap items-center gap-3 rounded-2xl border border-crimson-600/30 bg-crimson-600/10 px-4 py-3">
      <BellRing className="h-5 w-5 shrink-0 text-crimson-500" />
      <p className="min-w-0 flex-1 text-sm text-graphite-200">
        Get a pop-up for new tasks, support requests and other alerts, even when BrandChilly is closed.
      </p>
      <div className="flex items-center gap-2">
        <Button size="sm" onClick={() => void turnOnPopups().then(close)}>
          Turn on
        </Button>
        <Button size="icon-sm" variant="ghost" aria-label="Not now" title="Not now" onClick={close}>
          <X className="h-4 w-4" />
        </Button>
      </div>
    </div>
  );
}
