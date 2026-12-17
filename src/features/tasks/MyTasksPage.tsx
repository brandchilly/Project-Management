import { useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  CircleDashed,
  Clock,
  Hourglass,
  ListTodo,
  PartyPopper,
  Inbox,
  Plus,
  Search,
  ShieldCheck,
  Sun,
  Timer,
} from 'lucide-react';
import { PageHeader, EmptyState, SkeletonCard } from '@/components/brand';
import { StatTile } from '@/components/cards';
import { Button } from '@/components/ui/Button';
import { Input } from '@/components/ui/Input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/Select';
import { useAuth } from '@/hooks/useAuth';
import { PRIORITY_META, isClosed } from '@/lib/constants';
import { daysFromToday } from '@/lib/dates';
import { cn } from '@/lib/cn';
import { RequestTaskDialog } from '@/features/requests/RequestTaskDialog';
import { usePendingRequestCount } from '@/features/requests/api';
import { TaskCard } from './TaskCard';
import { useTaskDrawer } from './TaskDrawer';
import { useTaskStatusActions } from './TaskActions';
import { CustomTaskDialog } from './CustomTaskDialog';
import {
  CLOSED_LIST_LIMIT,
  bucketOf,
  canManageTask,
  isTaskWorker,
  useMyClosedTasks,
  useMyDepartmentIds,
  useMyTasks,
  useReviewQueue,
  type Task,
} from './api';

type View = 'open' | 'in_progress' | 'closed' | 'internal' | 'client' | 'soon' | 'today' | 'overdue';
type Sort = 'due' | 'priority' | 'assigned';

const ALL = '__all__';
const TEAM = '__team__';

const SORTS: Record<Sort, { label: string; fn: (a: Task, b: Task) => number }> = {
  due: { label: 'Due date', fn: (a, b) => (a.due_date ?? '9999').localeCompare(b.due_date ?? '9999') },
  priority: {
    label: 'Priority',
    fn: (a, b) =>
      PRIORITY_META[a.priority ?? 'normal'].rank - PRIORITY_META[b.priority ?? 'normal'].rank ||
      (a.due_date ?? '9999').localeCompare(b.due_date ?? '9999'),
  },
  assigned: { label: 'Newest first', fn: (a, b) => b.created_at.localeCompare(a.created_at) },
};

// "When it closed" choices for the Closed card (null = all time).
const CLOSED_PERIODS: { value: string; label: string; days: number | null }[] = [
  { value: 'all', label: 'Closed: all time', days: null },
  { value: '7', label: 'Closed: last 7 days', days: 7 },
  { value: '30', label: 'Closed: last 30 days', days: 30 },
  { value: '90', label: 'Closed: last 90 days', days: 90 },
];

// Due soon = due tomorrow or the day after. Like Overdue and Due today it follows bucketOf, so tasks
// waiting on the client or in review are not counted by date.
function inView(t: Task, view: View) {
  const b = bucketOf(t);
  switch (view) {
    case 'open':
      return b !== 'done';
    case 'in_progress':
      return t.status === 'in_progress';
    case 'closed':
      return isClosed(t.status);
    case 'internal':
      return t.status === 'todo' || t.status === 'in_review';
    case 'client':
      return t.status === 'waiting_on_client';
    case 'soon': {
      if (b !== 'upcoming' || !t.due_date) return false;
      const d = daysFromToday(t.due_date);
      return d >= 1 && d <= 2;
    }
    case 'today':
      return b === 'today';
    case 'overdue':
      return b === 'overdue';
  }
}

function Group({
  title,
  icon: Icon,
  tone,
  tasks,
  collapsible,
  defaultOpen = true,
  children,
}: {
  title: string;
  icon: typeof Sun;
  tone: string;
  tasks: Task[];
  collapsible?: boolean;
  defaultOpen?: boolean;
  children: (t: Task) => ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  if (tasks.length === 0) return null;
  const header = (
    <span className="flex items-center gap-2">
      <Icon className={cn('h-4 w-4', tone)} />
      <span className="font-sans text-sm font-semibold uppercase tracking-wider text-graphite-200">
        {title}
      </span>
      <span className="rounded-full bg-graphite-800 px-2 py-0.5 text-xs text-graphite-300">
        {tasks.length}
      </span>
    </span>
  );
  return (
    <section className="mb-6">
      {collapsible ? (
        <button
          className="mb-3 flex min-h-[44px] w-full items-center justify-between"
          onClick={() => setOpen((o) => !o)}
          aria-expanded={open}
        >
          {header}
          <ChevronDown
            className={cn('h-4 w-4 text-graphite-400 transition-transform', open && 'rotate-180')}
          />
        </button>
      ) : (
        <div className="mb-3">{header}</div>
      )}
      {open && <div className="space-y-2">{tasks.map(children)}</div>}
    </section>
  );
}

export function MyTasksPage() {
  const { profile, userName } = useAuth();
  const tasks = useMyTasks();
  const [closedPeriod, setClosedPeriod] = useState('all');
  const closed = useMyClosedTasks(CLOSED_PERIODS.find((p) => p.value === closedPeriod)?.days ?? null);
  const reviews = useReviewQueue();
  const myDepartments = useMyDepartmentIds();
  const actions = useTaskStatusActions();
  const { openTask } = useTaskDrawer();
  const [view, setView] = useState<View>('open');
  const [search, setSearch] = useState('');
  const [client, setClient] = useState(ALL);
  const [sort, setSort] = useState<Sort>('due');
  const [adding, setAdding] = useState(false);
  const [requesting, setRequesting] = useState(false);
  const isStaff = profile?.role === 'admin' || profile?.role === 'manager';
  const pendingRequests = usePendingRequestCount(isStaff).data ?? 0;

  const open = useMemo(() => (tasks.data ?? []).filter((t) => !isClosed(t.status)), [tasks.data]);
  const done = useMemo(() => closed.data?.rows ?? [], [closed.data]);
  const closedTotal = closed.data?.total ?? 0;
  const reviewQueue = reviews.data ?? [];

  const clientOptions = useMemo(() => {
    const m = new Map<string, string>();
    for (const t of [...open, ...done]) if (t.client) m.set(t.client.id, t.client.name);
    return [...m.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [open, done]);

  const matches = (t: Task) => {
    if (client === TEAM ? !!t.client_id : client !== ALL && t.client_id !== client) return false;
    const q = search.trim().toLowerCase();
    return (
      !q ||
      t.title.toLowerCase().includes(q) ||
      (t.description ?? '').toLowerCase().includes(q) ||
      (t.client?.name ?? '').toLowerCase().includes(q)
    );
  };
  const filtering = search.trim() !== '' || client !== ALL;

  const countOf = (v: View) => (v === 'closed' ? closedTotal : open.filter((t) => inView(t, v)).length);
  const list = (view === 'closed' ? done : open)
    .filter((t) => inView(t, view) && matches(t))
    .sort(SORTS[sort].fn);

  const groups: Record<string, Task[]> = { overdue: [], today: [], waiting: [], upcoming: [], review: [] };
  for (const t of list) {
    const b = bucketOf(t);
    if (b !== 'done') groups[b].push(t);
  }

  const card = (t: Task, reviewMode = false) => (
    <TaskCard
      key={t.id}
      task={t}
      canManage={canManageTask(t, profile)}
      isWorker={isTaskWorker(t, profile, myDepartments.data ?? [])}
      actions={actions}
      onOpen={() => openTask(t.id)}
      reviewMode={reviewMode}
    />
  );

  const firstName = userName.split(' ')[0];
  const loading = view === 'closed' ? closed.isPending : tasks.isPending;
  const loadError = view === 'closed' ? closed.error : tasks.error;
  const visibleReviews = view === 'open' ? reviewQueue.filter(matches) : [];
  const nothing = !loading && list.length === 0 && visibleReviews.length === 0;
  const toggle = (v: View) => setView((cur) => (cur === v ? 'open' : v));

  return (
    <div className="animate-fade-in">
      <PageHeader
        title={firstName ? `Hi ${firstName}` : 'My Tasks'}
        subtitle={
          loading
            ? 'Loading your work…'
            : `${countOf('overdue')} overdue · ${countOf('today')} due today${
                reviewQueue.length ? ` · ${reviewQueue.length} to review` : ''
              }`
        }
        actions={
          isStaff ? (
            <Button onClick={() => setAdding(true)}>
              <Plus className="h-4 w-4" />
              <span className="hidden sm:inline">New task</span>
            </Button>
          ) : (
            <div className="flex gap-2">
              <Button variant="ghost" asChild>
                <Link to="/requests">
                  <Inbox className="h-4 w-4" />
                  <span className="hidden sm:inline">My requests</span>
                </Link>
              </Button>
              <Button onClick={() => setRequesting(true)}>
                <Plus className="h-4 w-4" />
                <span className="hidden sm:inline">Request a task</span>
              </Button>
            </div>
          )
        }
      />

      {pendingRequests > 0 && (
        <Link
          to="/requests"
          className="mb-4 flex items-center gap-3 rounded-xl border border-gold-500/30 bg-gold-500/5 px-4 py-3 text-sm text-gold-200 hover:border-gold-500/50"
        >
          <Inbox className="h-4 w-4 shrink-0" />
          <span className="flex-1">
            {pendingRequests} task request{pendingRequests === 1 ? '' : 's'} waiting for your decision
          </span>
          <span className="text-xs font-medium">Review</span>
        </Link>
      )}

      <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-4 2xl:grid-cols-8">
        <StatTile
          label="Open tasks"
          value={countOf('open')}
          icon={ListTodo}
          tone="default"
          active={view === 'open'}
          onClick={() => toggle('open')}
        />
        <StatTile
          label="In progress"
          value={countOf('in_progress')}
          icon={Timer}
          tone="warning"
          active={view === 'in_progress'}
          onClick={() => toggle('in_progress')}
        />
        <StatTile
          label="Closed"
          value={countOf('closed')}
          icon={CheckCircle2}
          tone="success"
          active={view === 'closed'}
          onClick={() => toggle('closed')}
        />
        <StatTile
          label="Pending internal"
          value={countOf('internal')}
          icon={CircleDashed}
          tone="muted"
          active={view === 'internal'}
          onClick={() => toggle('internal')}
        />
        <StatTile
          label="Pending client"
          value={countOf('client')}
          icon={Hourglass}
          tone="muted"
          active={view === 'client'}
          onClick={() => toggle('client')}
        />
        <StatTile
          label="Due soon"
          value={countOf('soon')}
          icon={CalendarClock}
          tone="gold"
          active={view === 'soon'}
          onClick={() => toggle('soon')}
        />
        <StatTile
          label="Due today"
          value={countOf('today')}
          icon={Sun}
          tone="gold"
          active={view === 'today'}
          onClick={() => toggle('today')}
        />
        <StatTile
          label="Overdue"
          value={countOf('overdue')}
          icon={AlertTriangle}
          tone="crimson"
          active={view === 'overdue'}
          onClick={() => toggle('overdue')}
        />
      </div>

      <div className="mb-5 flex flex-col gap-2 sm:flex-row">
        <div className="relative flex-1">
          <Search className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-graphite-500" />
          <Input
            placeholder="Search tasks"
            className="pl-10"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Search tasks"
          />
        </div>
        <div className={cn('grid gap-2 sm:flex', view === 'closed' ? 'grid-cols-3' : 'grid-cols-2')}>
          {view === 'closed' && (
            <Select value={closedPeriod} onValueChange={setClosedPeriod}>
              <SelectTrigger className="sm:w-48" aria-label="Closed when">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {CLOSED_PERIODS.map((p) => (
                  <SelectItem key={p.value} value={p.value}>
                    {p.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
          <Select value={client} onValueChange={setClient}>
            <SelectTrigger className="sm:w-48" aria-label="Client">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>All clients</SelectItem>
              <SelectItem value={TEAM}>Team tasks</SelectItem>
              {clientOptions.map(([id, name]) => (
                <SelectItem key={id} value={id}>
                  {name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={sort} onValueChange={(v) => setSort(v as Sort)}>
            <SelectTrigger className="sm:w-40" aria-label="Sort">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {(Object.keys(SORTS) as Sort[]).map((s) => (
                <SelectItem key={s} value={s}>
                  Sort: {SORTS[s].label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {loading ? (
        <div className="space-y-2">
          {Array.from({ length: 4 }, (_, i) => (
            <SkeletonCard key={i} />
          ))}
        </div>
      ) : loadError ? (
        <EmptyState icon={CheckSquare} title="Could not load your tasks" description={loadError.message} />
      ) : nothing ? (
        <div className="rounded-2xl border border-graphite-800 bg-ink-100">
          {filtering || view !== 'open' ? (
            <EmptyState icon={Search} title="No tasks match" description="Try another filter or search." />
          ) : (
            <EmptyState
              icon={PartyPopper}
              title="All clear"
              description="Nothing assigned to you right now. New tasks show up here."
            />
          )}
        </div>
      ) : view === 'open' ? (
        <>
          <Group
            title="Waiting for your review"
            icon={ShieldCheck}
            tone="text-gold-400"
            tasks={visibleReviews}
          >
            {(t) => card(t, true)}
          </Group>
          <Group title="Overdue" icon={AlertTriangle} tone="text-crimson-500" tasks={groups.overdue}>
            {(t) => card(t)}
          </Group>
          <Group title="Today" icon={Sun} tone="text-gold-400" tasks={groups.today}>
            {(t) => card(t)}
          </Group>
          <Group title="Waiting on client" icon={Clock} tone="text-graphite-300" tasks={groups.waiting}>
            {(t) => card(t)}
          </Group>
          <Group
            title="Upcoming"
            icon={CalendarClock}
            tone="text-graphite-300"
            tasks={groups.upcoming}
            collapsible
            defaultOpen={groups.overdue.length + groups.today.length === 0 || filtering}
          >
            {(t) => card(t)}
          </Group>
          <Group
            title="Sent for review"
            icon={ShieldCheck}
            tone="text-graphite-400"
            tasks={groups.review}
            collapsible
            defaultOpen={filtering}
          >
            {(t) => card(t)}
          </Group>
        </>
      ) : (
        <div className="space-y-2">
          {list.map((t) => card(t))}
          {view === 'closed' && closedTotal > done.length && (
            <p className="pt-2 text-center text-xs text-graphite-500">
              Showing the newest {CLOSED_LIST_LIMIT} of {closedTotal}. Pick a shorter period or search to narrow it.
            </p>
          )}
        </div>
      )}

      {actions.dialogs}
      {isStaff && <CustomTaskDialog open={adding} onOpenChange={setAdding} />}
      {!isStaff && <RequestTaskDialog open={requesting} onOpenChange={setRequesting} />}
    </div>
  );
}
