import { NavLink, useLocation } from 'react-router-dom';
import { LogOut } from 'lucide-react';
import { BrandLogo } from '@/components/brand/BrandLogo';
import { Separator } from '@/components/ui/Separator';
import { Avatar, AvatarFallback } from '@/components/ui/Avatar';
import { navItemsForRole } from '@/components/nav-config';
import { cn } from '@/lib/cn';
import { ROLE_LABELS, type UserRole } from '@/lib/constants';

interface SidebarProps {
  role: UserRole | null;
  userName: string;
  unreadCount?: number;
  chatUnread?: number;
  requestsPending?: number;
  onSignOut: () => void;
}

// Shown once the rail is expanded (hover, or keyboard focus inside it; a mouse click does not keep it open).
const SHOW = 'opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-has-[:focus-visible]:opacity-100';

// Desktop menu: a slim icon rail that slides open over the page on hover or keyboard focus.
export function Sidebar({
  role,
  userName,
  unreadCount = 0,
  chatUnread = 0,
  requestsPending = 0,
  onSignOut,
}: SidebarProps) {
  const location = useLocation();
  const items = navItemsForRole(role);

  return (
    <aside className="group hidden lg:flex fixed left-0 top-0 z-30 h-screen w-16 flex-col pt-[env(safe-area-inset-top)] overflow-x-hidden border-r border-graphite-800 bg-ink-200 transition-[width,box-shadow] duration-200 ease-out hover:w-64 hover:shadow-2xl has-[:focus-visible]:w-64 has-[:focus-visible]:shadow-2xl">
      <div className="relative h-[76px] shrink-0 px-4 py-5">
        <BrandLogo size="sm" showWordmark={false} className="transition-opacity duration-150 group-hover:opacity-0 group-has-[:focus-visible]:opacity-0" />
        <BrandLogo size="sm" className={cn('absolute left-5 top-5', SHOW)} />
      </div>
      <Separator />
      <nav className="flex-1 space-y-1 overflow-y-auto overflow-x-hidden px-3 py-4">
        {items.map((item) => {
          const isActive =
            location.pathname === item.to ||
            (item.to !== '/my-tasks' && location.pathname.startsWith(item.match ?? item.to));
          const badge =
            item.to === '/notifications'
              ? unreadCount
              : item.to === '/chat'
                ? chatUnread
                : item.to === '/requests'
                  ? requestsPending
                  : 0;
          return (
            <NavLink
              key={item.to}
              to={item.to}
              title={item.label}
              className={({ isActive: linkActive }) =>
                cn(
                  'flex items-center gap-3 whitespace-nowrap rounded-xl px-3 py-2.5 text-sm font-medium transition-colors duration-200',
                  linkActive || isActive
                    ? 'bg-crimson-600/10 text-crimson-400 shadow-[inset_0_0_0_1px_rgba(217,4,41,0.2)]'
                    : 'text-graphite-300 hover:bg-graphite-800 hover:text-white'
                )
              }
            >
              <span className="relative shrink-0">
                <item.icon className="h-[18px] w-[18px]" />
                {/* Collapsed: a dot on the icon stands in for the count. */}
                {badge > 0 && (
                  <span
                    className="absolute -right-1 -top-1 h-2 w-2 rounded-full bg-crimson-600 transition-opacity group-hover:opacity-0 group-has-[:focus-visible]:opacity-0"
                    aria-hidden
                  />
                )}
              </span>
              <span className={cn('flex-1', SHOW)}>{item.label}</span>
              {badge > 0 && (
                <span
                  className={cn('rounded-full bg-crimson-600 px-1.5 text-[11px] font-bold leading-5 text-snow', SHOW)}
                  aria-label={`${badge} unread`}
                >
                  {badge > 99 ? '99+' : badge}
                </span>
              )}
            </NavLink>
          );
        })}
      </nav>
      <Separator />
      <div className="p-3">
        <div className="flex items-center gap-1 rounded-xl">
          <NavLink
            to="/account"
            title="My account"
            className="flex min-w-0 flex-1 items-center gap-3 rounded-xl px-1 py-2 transition-colors hover:bg-graphite-800"
          >
            <Avatar className="h-8 w-8 shrink-0">
              <AvatarFallback className="bg-graphite-700 text-xs font-medium text-white">
                {userName.slice(0, 2).toUpperCase()}
              </AvatarFallback>
            </Avatar>
            <div className={cn('min-w-0 flex-1', SHOW)}>
              <p className="truncate text-sm font-medium text-white">{userName}</p>
              <p className="text-xs text-graphite-400">{role && ROLE_LABELS[role]}</p>
            </div>
          </NavLink>
          <button
            onClick={onSignOut}
            // Not just invisible: removed until the rail is open, so a tap on the avatar can't sign out.
            className="hidden shrink-0 rounded-lg p-2 text-graphite-400 hover:bg-graphite-800 hover:text-white group-hover:inline-flex group-has-[:focus-visible]:inline-flex"
            aria-label="Sign out"
          >
            <LogOut className="h-4 w-4" />
          </button>
        </div>
      </div>
    </aside>
  );
}
