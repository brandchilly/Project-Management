import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { CheckCircle2, Clock, DatabaseZap, Inbox, Plus, Trash2, XCircle } from 'lucide-react';
import { EmptyState, PageHeader, SkeletonCard } from '@/components/brand';
import { FilterTabs, PersonAvatar } from '@/components/cards';
import { personName } from '@/components/cards/people';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { useToast } from '@/components/ui/Toast';
import { useAuth } from '@/hooks/useAuth';
import { formatDate, formatDateTime } from '@/lib/dates';
import { cn } from '@/lib/cn';
import { useDepartments, useProfiles } from '@/features/admin/api';
import { PriorityBadge } from '@/features/tasks/PriorityBadge';
import { useTaskDrawer } from '@/features/tasks/TaskDrawer';
import { isRequestsMissing, useTaskRequests, useWithdrawRequest, type TaskRequest } from './api';
import { RequestTaskDialog } from './RequestTaskDialog';
import { DecideRequestDialog } from './DecideRequestDialog';

type View = 'decide' | 'mine' | 'decided';

// Task requests: members see their own; managers and admins also see the ones they decide.
export function RequestsPage() {
  const { profile } = useAuth();
  const requests = useTaskRequests();
  const isStaff = profile?.role === 'admin' || profile?.role === 'manager';
  const [view, setView] = useState<View>(isStaff ? 'decide' : 'mine');
  const [asking, setAsking] = useState(false);
  const [deciding, setDeciding] = useState<TaskRequest | null>(null);

  const all = useMemo(() => requests.data ?? [], [requests.data]);
  const lists = useMemo(() => {
    const others = all.filter((r) => r.requested_by !== profile?.id);
    return {
      decide: others.filter((r) => r.status === 'pending'),
      mine: all.filter((r) => r.requested_by === profile?.id),
      decided: others.filter((r) => r.status !== 'pending'),
    };
  }, [all, profile?.id]);
  const shown = lists[view];
  const missing = isRequestsMissing(requests.error);

  const options = [
    ...(isStaff ? [{ value: 'decide' as const, label: 'To decide', count: lists.decide.length }] : []),
    { value: 'mine' as const, label: 'My requests', count: lists.mine.length },
    ...(isStaff ? [{ value: 'decided' as const, label: 'Decided', count: lists.decided.length }] : []),
  ];

  return (
    <div className="animate-fade-in">
      <PageHeader
        title="Task requests"
        subtitle={
          isStaff
            ? 'Requests from your team. Approve one to turn it into a task.'
            : 'Ask your manager for a task. You are notified when it is approved or declined.'
        }
        actions={
          <Button onClick={() => setAsking(true)} disabled={missing}>
            <Plus className="h-4 w-4" />
            <span className="hidden sm:inline">Request a task</span>
          </Button>
        }
      />

      {missing ? (
        <EmptyState
          icon={DatabaseZap}
          title="Task requests need the latest database update"
          description="An admin runs the update SQL file from supabase/setup in the Supabase SQL Editor."
        />
      ) : (
        <>
          {options.length > 1 && (
            <FilterTabs value={view} onChange={setView} options={options} className="mb-4" />
          )}
          {requests.isLoading ? (
            <div className="grid gap-3 lg:grid-cols-2">
              <SkeletonCard />
              <SkeletonCard />
            </div>
          ) : shown.length === 0 ? (
            <EmptyState
              icon={Inbox}
              title={
                view === 'decide'
                  ? 'Nothing waiting for you'
                  : view === 'mine'
                    ? 'No requests yet'
                    : 'Nothing decided yet'
              }
              description={view === 'mine' ? 'Use “Request a task” to ask for something new.' : undefined}
            />
          ) : (
            <div className="grid gap-3 lg:grid-cols-2">
              {shown.map((r) => (
                <RequestCard
                  key={r.id}
                  request={r}
                  mine={r.requested_by === profile?.id}
                  onDecide={() => setDeciding(r)}
                />
              ))}
            </div>
          )}
        </>
      )}

      <RequestTaskDialog open={asking} onOpenChange={setAsking} />
      <DecideRequestDialog request={deciding} onOpenChange={(o) => !o && setDeciding(null)} />
    </div>
  );
}

const STATUS = {
  pending: { label: 'Pending', icon: Clock, tone: 'text-gold-300 border-gold-500/30' },
  approved: { label: 'Approved', icon: CheckCircle2, tone: 'text-success-300 border-success-500/30' },
  declined: { label: 'Declined', icon: XCircle, tone: 'text-graphite-300 border-graphite-600' },
} as const;

function RequestCard({
  request: r,
  mine,
  onDecide,
}: {
  request: TaskRequest;
  mine: boolean;
  onDecide: () => void;
}) {
  const { toast } = useToast();
  const people = useProfiles();
  const departments = useDepartments();
  const withdraw = useWithdrawRequest();
  const { openTask } = useTaskDrawer();
  const requester = people.data?.find((p) => p.id === r.requested_by);
  const decider = r.decided_by ? people.data?.find((p) => p.id === r.decided_by) : undefined;
  const deptNames = r.department_ids
    .map((id) => departments.data?.find((d) => d.id === id)?.name)
    .filter(Boolean)
    .join(' + ');
  const status = STATUS[r.status as keyof typeof STATUS] ?? STATUS.pending;

  return (
    <Card className="flex h-full flex-col p-4">
      <div className="flex items-start gap-3">
        <PersonAvatar person={requester} className="h-9 w-9" />
        <div className="min-w-0 flex-1">
          <p className="font-medium text-white">{r.title}</p>
          <p className="mt-0.5 truncate text-xs text-graphite-400">
            {mine ? 'You' : personName(requester)} · {formatDateTime(r.created_at, 'dd MMM, HH:mm')}
          </p>
        </div>
        <span
          className={cn(
            'inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-xs',
            status.tone
          )}
        >
          <status.icon className="h-3 w-3" /> {status.label}
        </span>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-graphite-400">
        {r.client ? (
          <Link to={`/clients/${r.client.id}`} className="text-crimson-400 hover:underline">
            {r.client.name}
          </Link>
        ) : (
          <span className="text-gold-300">Team task</span>
        )}
        {deptNames && <span>{deptNames}</span>}
        {r.due_date && <span>Needed by {formatDate(r.due_date)}</span>}
        <PriorityBadge priority={r.priority} />
      </div>

      {r.description && (
        <p className="mt-3 line-clamp-4 whitespace-pre-wrap text-sm text-graphite-200">{r.description}</p>
      )}
      {r.pointers.length > 0 && (
        <ul className="mt-2 list-disc space-y-0.5 pl-5 text-sm text-graphite-300">
          {r.pointers.map((p, i) => (
            <li key={i}>{p}</li>
          ))}
        </ul>
      )}

      {r.status !== 'pending' && (
        <p className="mt-3 text-xs text-graphite-500">
          {status.label} by {decider ? personName(decider) : 'someone'}
          {r.decided_at && ` · ${formatDateTime(r.decided_at, 'dd MMM')}`}
          {r.decision_note && <span className="block text-graphite-300">“{r.decision_note}”</span>}
        </p>
      )}

      <div className="mt-auto flex gap-2 pt-4">
        {r.status === 'pending' && !mine && (
          <Button size="sm" className="flex-1" onClick={onDecide}>
            Review
          </Button>
        )}
        {r.status === 'pending' && mine && (
          <Button
            size="sm"
            variant="ghost"
            disabled={withdraw.isPending}
            onClick={() =>
              withdraw.mutate(r.id, {
                onSuccess: () => toast({ type: 'success', title: 'Request withdrawn' }),
                onError: (e) => toast({ type: 'error', title: 'Could not withdraw', description: e.message }),
              })
            }
          >
            <Trash2 className="h-3.5 w-3.5" /> Withdraw
          </Button>
        )}
        {r.task_id && (
          <Button size="sm" variant="secondary" onClick={() => openTask(r.task_id!)}>
            Open task
          </Button>
        )}
      </div>
    </Card>
  );
}
