import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { addDays, format } from 'date-fns';
import { ListChecks, Repeat, Search } from 'lucide-react';
import { PageHeader, EmptyState, SkeletonRow } from '@/components/brand';
import { FilterTabs, PersonAvatar } from '@/components/cards';
import { Input } from '@/components/ui/Input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/Select';
import { supabase } from '@/lib/supabase';
import { queryKeys } from '@/lib/query-keys';
import { formatDate, formatRelative, istToday, istTodayISO } from '@/lib/dates';
import { cn } from '@/lib/cn';
import { CLOSED_FILTER, STATUS_META, isClosed, type TaskStatus } from '@/lib/constants';
import { useDepartments, useProfiles } from '@/features/admin/api';
import { useClients } from '@/features/clients/api';
import { TASK_SELECT, bucketOf, type Task } from './api';
import { StatusBadge } from './StatusBadge';
import { useTaskDrawer } from './TaskDrawer';

const ALL = '__all__';
const NONE = '__none__';
const LIMIT = 500;

type StatusFilter = 'open' | 'all' | TaskStatus;
type Due = 'any' | 'overdue' | 'today' | 'week' | 'none';
type Group = 'none' | 'person' | 'client';
interface Filters {
  status: StatusFilter;
  due: Due;
  person: string;
  client: string;
  department: string;
}

function useAllTasks(f: Filters) {
  return useQuery({
    queryKey: [...queryKeys.tasks, 'all', f],
    queryFn: async () => {
      let q = supabase.from('tasks').select(TASK_SELECT);
      if (f.status === 'open') q = q.not('status', 'in', CLOSED_FILTER);
      else if (f.status !== 'all') q = q.eq('status', f.status);
      // Everyone = tasks someone has; unassigned ones only under the Unassigned filter.
      if (f.person === NONE) q = q.is('assignee_id', null);
      else if (f.person === ALL) q = q.not('assignee_id', 'is', null);
      else q = q.eq('assignee_id', f.person);
      if (f.client === NONE) q = q.is('client_id', null);
      else if (f.client !== ALL) q = q.eq('client_id', f.client);
      if (f.department !== ALL) q = q.eq('department_id', f.department);
      const today = istTodayISO();
      if (f.due === 'overdue') q = q.lt('due_date', today).not('status', 'in', CLOSED_FILTER);
      else if (f.due === 'today') q = q.eq('due_date', today);
      else if (f.due === 'week')
        q = q.gte('due_date', today).lte('due_date', format(addDays(istToday(), 7), 'yyyy-MM-dd'));
      else if (f.due === 'none') q = q.is('due_date', null);
      const { data, error } = await q
        .order('due_date', { ascending: true, nullsFirst: false })
        .order('created_at', { ascending: true })
        .limit(LIMIT + 1);
      if (error) throw error;
      return data as unknown as Task[];
    },
  });
}

// Admin-only overview of every task: who has it, the deadline, the description; click for full details.
export function AllTasksPage() {
  const { openTask } = useTaskDrawer();
  const people = useProfiles();
  const clients = useClients();
  const departments = useDepartments();
  const [filters, setFilters] = useState<Filters>({
    status: 'open',
    due: 'any',
    person: ALL,
    client: ALL,
    department: ALL,
  });
  const [group, setGroup] = useState<Group>('none');
  const [search, setSearch] = useState('');
  const set =
    <K extends keyof Filters>(key: K) =>
    (value: string) =>
      setFilters((f) => ({ ...f, [key]: value }));

  const tasks = useAllTasks(filters);
  const truncated = (tasks.data?.length ?? 0) > LIMIT;
  const shown = useMemo(() => {
    const term = search.trim().toLowerCase();
    const list = (tasks.data ?? []).slice(0, LIMIT);
    if (!term) return list;
    return list.filter((t) =>
      [
        t.title,
        t.description,
        t.client?.name,
        t.assignee?.full_name,
        t.assignee?.email,
        t.department?.name,
      ].some((v) => v?.toLowerCase().includes(term))
    );
  }, [tasks.data, search]);

  const groups = useMemo(() => {
    if (group === 'none') return [{ key: 'all', label: '', items: shown }];
    const m = new Map<string, { label: string; items: Task[] }>();
    for (const t of shown) {
      const [key, label] =
        group === 'person'
          ? [t.assignee_id ?? NONE, t.assignee?.full_name || t.assignee?.email || 'Unassigned']
          : [t.client_id ?? NONE, t.client?.name ?? 'Team tasks (no client)'];
      if (!m.has(key)) m.set(key, { label, items: [] });
      m.get(key)!.items.push(t);
    }
    return [...m.entries()]
      .map(([key, g]) => ({ key, ...g }))
      .sort((a, b) => (a.key === NONE ? 1 : b.key === NONE ? -1 : a.label.localeCompare(b.label)));
  }, [shown, group]);

  return (
    <div className="animate-fade-in">
      <PageHeader
        title="All Tasks"
        subtitle="Every task in the workspace: who has it, when it is due, and what it is"
      />

      <div className="mb-3 flex flex-col gap-2 lg:flex-row">
        <div className="relative flex-1">
          <Search className="absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-graphite-500" />
          <Input
            placeholder="Search tasks, clients, people"
            className="pl-10"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Search tasks"
          />
        </div>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:flex">
          <Select value={filters.status} onValueChange={set('status')}>
            <SelectTrigger className="lg:w-40" aria-label="Status">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="open">Open tasks</SelectItem>
              <SelectItem value="all">All statuses</SelectItem>
              {(Object.keys(STATUS_META) as TaskStatus[]).map((s) => (
                <SelectItem key={s} value={s}>
                  {STATUS_META[s].label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={filters.person} onValueChange={set('person')}>
            <SelectTrigger className="lg:w-44" aria-label="Assigned to">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>Everyone</SelectItem>
              <SelectItem value={NONE}>Unassigned</SelectItem>
              {(people.data ?? []).map((p) => (
                <SelectItem key={p.id} value={p.id}>
                  {(p.full_name || p.email) + (p.is_active ? '' : ' (inactive)')}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={filters.client} onValueChange={set('client')}>
            <SelectTrigger className="lg:w-44" aria-label="Client">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>All clients</SelectItem>
              <SelectItem value={NONE}>Team tasks (no client)</SelectItem>
              {[...(clients.data ?? [])]
                .sort((a, b) => a.name.localeCompare(b.name))
                .map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.name}
                  </SelectItem>
                ))}
            </SelectContent>
          </Select>
          <Select value={filters.department} onValueChange={set('department')}>
            <SelectTrigger className="lg:w-44" aria-label="Department">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>All departments</SelectItem>
              {(departments.data ?? []).map((d) => (
                <SelectItem key={d.id} value={d.id}>
                  {d.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={filters.due} onValueChange={set('due')}>
            <SelectTrigger className="lg:w-40" aria-label="Due date">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="any">Any due date</SelectItem>
              <SelectItem value="overdue">Overdue</SelectItem>
              <SelectItem value="today">Due today</SelectItem>
              <SelectItem value="week">Next 7 days</SelectItem>
              <SelectItem value="none">No due date</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <FilterTabs
          value={group}
          onChange={setGroup}
          options={[
            { value: 'none', label: 'List' },
            { value: 'person', label: 'By person' },
            { value: 'client', label: 'By client' },
          ]}
        />
        {tasks.data && (
          <p className="text-sm text-graphite-400" aria-live="polite">
            {shown.length} task{shown.length === 1 ? '' : 's'}
            {truncated && ` (first ${LIMIT}; narrow the filters to see the rest)`}
          </p>
        )}
      </div>

      {tasks.isPending ? (
        <div className="overflow-hidden rounded-xl border border-graphite-800 bg-ink-100 px-4">
          {Array.from({ length: 8 }, (_, i) => (
            <SkeletonRow key={i} className="border-b border-graphite-800 last:border-0" />
          ))}
        </div>
      ) : tasks.isError ? (
        <EmptyState
          icon={ListChecks}
          title="Could not load tasks"
          description={(tasks.error as Error).message}
        />
      ) : shown.length === 0 ? (
        <EmptyState
          icon={ListChecks}
          title="No tasks match"
          description="Change the filters or the search."
        />
      ) : (
        <div className="overflow-hidden rounded-xl border border-graphite-800 bg-ink-100">
          <div
            className={cn(
              COLUMNS,
              'hidden border-b border-graphite-800 bg-ink-200/80 px-4 py-2.5 text-[11px] font-semibold uppercase tracking-wider text-graphite-500 md:grid'
            )}
          >
            <span>Task</span>
            <span>Client</span>
            <span>Assigned to</span>
            <span>Due</span>
            <span className="text-right">Status</span>
          </div>
          {groups.map((g) => (
            <section key={g.key}>
              {g.label && (
                <h2 className="flex items-center gap-2 border-b border-graphite-800 bg-ink-200/50 px-4 py-2 text-xs font-semibold text-graphite-200">
                  {g.label}
                  <span className="tabular-nums font-normal text-graphite-500">{g.items.length}</span>
                </h2>
              )}
              <ul className="divide-y divide-graphite-800/70">
                {g.items.map((t) => (
                  <li key={t.id}>
                    <TaskLine task={t} onOpen={() => openTask(t.id)} />
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}

// Task | Client | Assigned to | Due | Status. Below md the row stacks into two lines.
const COLUMNS = 'md:grid-cols-[minmax(0,2.4fr)_minmax(0,1.2fr)_minmax(0,1.1fr)_8.5rem_8.5rem] md:gap-4';

function TaskLine({ task, onOpen }: { task: Task; onOpen: () => void }) {
  const closed = isClosed(task.status);
  const overdue = bucketOf(task) === 'overdue';
  const client = task.client?.name ?? `Team · ${task.department?.name ?? '—'}`;
  return (
    <button
      onClick={onOpen}
      className={cn(
        COLUMNS,
        'grid w-full items-center gap-1 px-4 py-2.5 text-left transition-colors hover:bg-graphite-800/40 focus-visible:bg-graphite-800/40 focus-visible:outline-none'
      )}
    >
      <div className="min-w-0">
        <p
          className={cn(
            'flex items-center gap-1.5 truncate text-sm',
            closed ? 'text-graphite-400 line-through' : 'text-white'
          )}
        >
          <span className="truncate">{task.title}</span>
          {task.is_recurring && (
            <Repeat className="h-3 w-3 shrink-0 text-success-400" aria-label="Recurring" />
          )}
          {task.is_custom && (
            <span className="shrink-0 rounded bg-graphite-800 px-1.5 text-[10px] text-graphite-300 no-underline">
              Custom
            </span>
          )}
        </p>
        {task.description && <p className="truncate text-xs text-graphite-500">{task.description}</p>}
      </div>
      <p className="truncate text-xs text-graphite-300 md:text-sm">{client}</p>
      <div className="flex min-w-0 items-center gap-2">
        {task.assignee ? (
          <>
            <PersonAvatar person={task.assignee} className="h-6 w-6 shrink-0 [&_*]:text-[10px]" />
            <span className="truncate text-xs text-graphite-200 md:text-sm">
              {task.assignee.full_name || task.assignee.email}
            </span>
          </>
        ) : (
          <span className="text-xs italic text-graphite-500 md:text-sm">Unassigned</span>
        )}
      </div>
      <p
        className={cn(
          'text-xs tabular-nums md:text-sm',
          overdue ? 'font-medium text-crimson-400' : 'text-graphite-300'
        )}
      >
        {task.due_date ? (closed ? formatDate(task.due_date) : formatRelative(task.due_date)) : '—'}
      </p>
      <div className="md:text-right">
        <StatusBadge status={task.status} />
      </div>
    </button>
  );
}
