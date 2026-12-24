import {
  CheckSquare,
  LayoutGrid,
  Users,
  Bell,
  BarChart3,
  Shield,
  UsersRound,
  CircleUser,
  MessagesSquare,
  LifeBuoy,
  ListChecks,
} from 'lucide-react';
import type { NavItem, UserRole } from '@/lib/constants';

export const NAV_ITEMS: NavItem[] = [
  {
    label: 'My Tasks',
    to: '/my-tasks',
    icon: CheckSquare,
    roles: ['admin', 'super_user', 'manager', 'member'],
  },
  {
    label: 'All Tasks',
    to: '/all-tasks',
    icon: ListChecks,
    roles: ['admin', 'super_user'],
  },
  {
    label: 'Board',
    to: '/board',
    icon: LayoutGrid,
    roles: ['admin', 'super_user', 'manager'],
  },
  {
    label: 'My Team',
    to: '/team',
    icon: UsersRound,
    roles: ['admin', 'super_user', 'manager'],
  },
  {
    label: 'Clients',
    to: '/clients',
    icon: Users,
    roles: ['admin', 'super_user', 'manager', 'member'],
  },
  {
    label: 'Chat',
    to: '/chat',
    icon: MessagesSquare,
    roles: ['admin', 'super_user', 'manager', 'member'],
  },
  {
    label: 'Request support',
    to: '/requests',
    icon: LifeBuoy,
    roles: ['admin', 'super_user', 'manager', 'member'],
  },
  {
    label: 'Alerts',
    to: '/notifications',
    icon: Bell,
    roles: ['admin', 'super_user', 'manager', 'member'],
  },
  {
    label: 'Reports',
    to: '/reports',
    icon: BarChart3,
    roles: ['admin', 'super_user', 'manager'],
  },
  {
    label: 'Admin',
    to: '/admin/users',
    match: '/admin',
    icon: Shield,
    roles: ['admin'],
  },
];

// Phones and tablets: four screens in the bottom bar; everything else the role can open sits under "More".
const ACCOUNT_ITEM: NavItem = { label: 'My account', to: '/account', icon: CircleUser, roles: ['admin', 'super_user', 'manager', 'member'] };

export function mobileNavFor(role: UserRole | null): { bar: NavItem[]; more: NavItem[] } {
  const all = navItemsForRole(role);
  const barLabels = role === 'member' ? ['My Tasks', 'Clients', 'Chat', 'Alerts'] : ['My Tasks', 'Board', 'Chat', 'Alerts'];
  return {
    bar: barLabels.map((l) => all.find((i) => i.label === l)).filter((i): i is NavItem => !!i),
    more: [...all.filter((i) => !barLabels.includes(i.label)), ACCOUNT_ITEM],
  };
}

export function navItemsForRole(role: UserRole | null): NavItem[] {
  if (!role) return [];
  return NAV_ITEMS.filter((item) => item.roles.includes(role));
}

// Everyone lands on their own My Tasks after login (user, 2026-12-18); the Board is one tap away.
export function homePathFor(): string {
  return '/my-tasks';
}
