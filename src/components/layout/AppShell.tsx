import { Outlet } from 'react-router-dom';
import { Sidebar } from '@/components/layout/Sidebar';
import { BottomNav } from '@/components/layout/BottomNav';
import { ThemeToggle } from '@/components/app/ThemeToggle';
import type { UserRole } from '@/lib/constants';
import { TaskDrawerProvider } from '@/features/tasks/TaskDrawer';
import { useRealtimeSync, useUnreadCount } from '@/features/notifications/api';
import { useChatRealtime, useChatUnread } from '@/features/chat/api';
import { ChatPresenceProvider } from '@/features/chat/ChatPresenceProvider';
import { usePendingSupportCount } from '@/features/requests/api';

interface AppShellProps {
  role: UserRole | null;
  userName: string;
  onSignOut: () => void;
}

export function AppShell({ role, userName, onSignOut }: AppShellProps) {
  useRealtimeSync();
  const unread = useUnreadCount();
  const unreadCount = unread.data ?? 0;
  useChatRealtime();
  const chatUnread = useChatUnread();
  const requestsPending = usePendingSupportCount().data ?? 0;

  return (
    <TaskDrawerProvider>
      <ChatPresenceProvider>
      <div className="min-h-screen bg-ink relative">
        {/* Ambient crimson glow */}
        <div className="pointer-events-none fixed inset-0 bg-crimson-radial" />
        <div className="pointer-events-none fixed inset-x-0 top-0 h-px bg-gradient-to-b from-crimson-600/20 to-transparent" />

        <Sidebar role={role} userName={userName} unreadCount={unreadCount} chatUnread={chatUnread} requestsPending={requestsPending} onSignOut={onSignOut} />

        <div className="lg:pl-16 relative">
          <main className="min-h-screen px-4 pt-3 pb-24 lg:pb-8 lg:px-8 max-w-7xl mx-auto">
            {/* Top row of every screen: the theme switch, top right, clear of each page's own buttons. */}
            <div className="mb-1 flex justify-end">
              <ThemeToggle />
            </div>
            <Outlet />
          </main>
        </div>

        <BottomNav
          role={role}
          userName={userName}
          unreadCount={unreadCount}
          chatUnread={chatUnread}
          requestsPending={requestsPending}
          onSignOut={onSignOut}
        />
      </div>
      </ChatPresenceProvider>
    </TaskDrawerProvider>
  );
}
