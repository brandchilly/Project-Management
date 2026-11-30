import { Outlet } from 'react-router-dom';
import { Sidebar } from '@/components/layout/Sidebar';
import { BottomNav } from '@/components/layout/BottomNav';
import type { UserRole } from '@/lib/constants';
import { TaskDrawerProvider } from '@/features/tasks/TaskDrawer';
import { useRealtimeSync, useUnreadCount } from '@/features/notifications/api';
import { useChatRealtime, useChatUnread } from '@/features/chat/api';
import { ChatPresenceProvider } from '@/features/chat/ChatPresenceProvider';
import { usePendingRequestCount } from '@/features/requests/api';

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
  const requestsPending = usePendingRequestCount(role === 'admin' || role === 'manager').data ?? 0;

  return (
    <TaskDrawerProvider>
      <ChatPresenceProvider>
      <div className="min-h-screen bg-ink relative">
        {/* Ambient crimson glow */}
        <div className="pointer-events-none fixed inset-0 bg-crimson-radial" />
        <div className="pointer-events-none fixed inset-x-0 top-0 h-px bg-gradient-to-b from-crimson-600/20 to-transparent" />

        <Sidebar role={role} userName={userName} unreadCount={unreadCount} chatUnread={chatUnread} requestsPending={requestsPending} onSignOut={onSignOut} />

        <div className="lg:pl-64 relative">
          <main className="min-h-screen px-4 py-6 pb-24 lg:pb-8 lg:px-8 max-w-7xl mx-auto">
            <Outlet />
          </main>
        </div>

        <BottomNav role={role} unreadCount={unreadCount} chatUnread={chatUnread} />
      </div>
      </ChatPresenceProvider>
    </TaskDrawerProvider>
  );
}
