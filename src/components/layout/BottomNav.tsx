import { useState } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { LogOut, Menu } from 'lucide-react';
import { mobileNavFor } from '@/components/nav-config';
import { Sheet, SheetBody, SheetContent, SheetHeader, SheetTitle, SheetDescription } from '@/components/ui/Sheet';
import { cn } from '@/lib/cn';
import { ROLE_LABELS, type NavItem, type UserRole } from '@/lib/constants';

interface BottomNavProps {
  role: UserRole | null;
  userName: string;
  unreadCount?: number;
  chatUnread?: number;
  requestsPending?: number;
  onSignOut: () => void;
}

// Phones and tablets: four screens plus "More", which opens every other screen the role can see.
export function BottomNav({ role, userName, unreadCount = 0, chatUnread = 0, requestsPending = 0, onSignOut }: BottomNavProps) {
  const location = useLocation();
  const [moreOpen, setMoreOpen] = useState(false);
  if (!role) return null;
  const { bar, more } = mobileNavFor(role);

  const isActive = (item: NavItem) =>
    location.pathname === item.to ||
    (item.to !== '/my-tasks' && location.pathname.startsWith(item.match ?? item.to));
  const badgeOf = (item: NavItem) =>
    item.to === '/notifications' ? unreadCount : item.to === '/chat' ? chatUnread : item.to === '/requests' ? requestsPending : 0;
  const moreActive = more.some(isActive);
  const moreBadge = more.reduce((n, i) => n + badgeOf(i), 0);

  const tab = (label: string, Icon: NavItem['icon'], active: boolean, badge: number) => (
    <>
      <div className="relative">
        <Icon className={cn('h-5 w-5 transition-colors', active ? 'text-crimson-500' : 'text-graphite-400')} strokeWidth={active ? 2.5 : 2} />
        {badge > 0 && (
          <span className="absolute -top-1.5 -right-2 flex h-4 min-w-4 items-center justify-center rounded-full bg-crimson-600 px-1 text-[10px] font-bold text-snow">
            {badge > 9 ? '9+' : badge}
          </span>
        )}
      </div>
      <span className={cn('text-[10px] font-medium transition-colors', active ? 'text-crimson-400' : 'text-graphite-500')}>{label}</span>
    </>
  );
  const tabClass = 'flex min-h-[44px] min-w-[56px] flex-col items-center justify-center gap-1 rounded-lg px-1.5 py-1.5 transition-colors';

  return (
    <>
      <nav className="lg:hidden fixed bottom-0 left-0 right-0 z-30 border-t border-graphite-800 bg-ink-200/95 backdrop-blur-md safe-bottom">
        <div className="mx-auto flex max-w-2xl items-center justify-around px-2 py-1.5">
          {bar.map((item) => (
            <NavLink key={item.to} to={item.to} className={tabClass}>
              {tab(item.label, item.icon, isActive(item), badgeOf(item))}
            </NavLink>
          ))}
          <button type="button" className={tabClass} onClick={() => setMoreOpen(true)} aria-haspopup="dialog">
            {tab('More', Menu, moreActive, moreBadge)}
          </button>
        </div>
      </nav>

      <Sheet open={moreOpen} onOpenChange={setMoreOpen}>
        <SheetContent className="sm:max-w-sm lg:hidden">
          <SheetHeader>
            <SheetTitle>{userName}</SheetTitle>
            <SheetDescription>{ROLE_LABELS[role]}</SheetDescription>
          </SheetHeader>
          <SheetBody className="space-y-1 px-3">
            {more.map((item) => {
              const badge = badgeOf(item);
              return (
                <NavLink
                  key={item.to}
                  to={item.to}
                  onClick={() => setMoreOpen(false)}
                  className={cn(
                    'flex min-h-[48px] items-center gap-3 rounded-xl px-3 text-sm font-medium transition-colors',
                    isActive(item) ? 'bg-crimson-600/10 text-crimson-400' : 'text-graphite-200 hover:bg-graphite-800'
                  )}
                >
                  <item.icon className="h-5 w-5 shrink-0" />
                  <span className="flex-1">{item.label}</span>
                  {badge > 0 && (
                    <span className="rounded-full bg-crimson-600 px-1.5 text-[11px] font-bold leading-5 text-snow">{badge > 99 ? '99+' : badge}</span>
                  )}
                </NavLink>
              );
            })}
            <button
              type="button"
              onClick={() => {
                setMoreOpen(false);
                onSignOut();
              }}
              className="flex min-h-[48px] w-full items-center gap-3 rounded-xl px-3 text-sm font-medium text-graphite-300 transition-colors hover:bg-graphite-800"
            >
              <LogOut className="h-5 w-5 shrink-0" />
              Sign out
            </button>
          </SheetBody>
        </SheetContent>
      </Sheet>
    </>
  );
}
