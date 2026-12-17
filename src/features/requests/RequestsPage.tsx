import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, CheckCircle2, Clock, DatabaseZap, LifeBuoy, Plus, Trash2, XCircle } from 'lucide-react';
import { EmptyState, PageHeader, SkeletonCard } from '@/components/brand';
import { FilterTabs } from '@/components/cards';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { Textarea } from '@/components/ui/Input';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/Dialog';
import { useToast } from '@/components/ui/Toast';
import { useAuth } from '@/hooks/useAuth';
import { formatDate, formatDateTime } from '@/lib/dates';
import { cn } from '@/lib/cn';
import { useTaskDrawer } from '@/features/tasks/TaskDrawer';
import {
  isSupportMissing,
  useDecideSupport,
  useSupportRequests,
  useWithdrawSupport,
  type SupportRequest,
} from './api';
import { RequestSupportDialog } from './RequestSupportDialog';

type View = 'to_me' | 'sent' | 'answered' | 'team';

// Support requests: ask someone for help on your task; the person asked accepts or declines.
// Managers and admins also see requests on tasks they manage (the Team tab).
export function RequestsPage() {
  const { profile } = useAuth();
  const requests = useSupportRequests();
  const [view, setView] = useState<View>('to_me');
  const [asking, setAsking] = useState(false);
  const [declining, setDeclining] = useState<SupportRequest | null>(null);

  const all = useMemo(() => requests.data ?? [], [requests.data]);
  const me = profile?.id;
  const lists = useMemo(
    () => ({
      to_me: all.filter((r) => r.helper_id === me && r.status === 'pending'),
      sent: all.filter((r) => r.requested_by === me),
      answered: all.filter((r) => r.helper_id === me && r.status !== 'pending'),
      team: all.filter((r) => r.helper_id !== me && r.requested_by !== me),
    }),
    [all, me]
  );
  const shown = lists[view];
  const missing = isSupportMissing(requests.error);

  const options = [
    { value: 'to_me' as const, label: 'Asked of me', count: lists.to_me.length },
    { value: 'sent' as const, label: 'Sent by me', count: lists.sent.length },
    { value: 'answered' as const, label: 'Answered', count: lists.answered.length },
    ...(lists.team.length > 0 ? [{ value: 'team' as const, label: 'Team', count: lists.team.length }] : []),
  ];

  return (
    <div className="animate-fade-in">
      <PageHeader
        title="Request support"
        subtitle="Need a hand on one of your tasks? Ask someone. If they accept, they get a linked support task."
        actions={
          <Button onClick={() => setAsking(true)} disabled={missing}>
            <Plus className="h-4 w-4" />
            <span className="hidden sm:inline">Request support</span>
          </Button>
        }
      />

      {missing ? (
        <EmptyState
          icon={DatabaseZap}
          title="Support requests need the latest database update"
          description="An admin runs the update SQL file from supabase/setup in the Supabase SQL Editor."
        />
      ) : requests.error ? (
        <EmptyState icon={LifeBuoy} title="Could not load support requests" description={requests.error.message} />
      ) : (
        <>
          <FilterTabs value={view} onChange={setView} options={options} className="mb-4" />
          {requests.isLoading ? (
            <div className="grid gap-3 lg:grid-cols-2">
              <SkeletonCard />
              <SkeletonCard />
            </div>
          ) : shown.length === 0 ? (
            <EmptyState
              icon={LifeBuoy}
              title={
                view === 'to_me'
                  ? 'Nobody is waiting on you'
                  : view === 'sent'
                    ? 'You have not asked for support yet'
                    : 'Nothing here yet'
              }
              description={view === 'sent' ? 'Use “Request support” to ask someone for help on a task.' : undefined}
            />
          ) : (
            <div className="grid gap-3 lg:grid-cols-2">
              {shown.map((r) => (
                <SupportCard key={r.id} request={r} me={me} onDecline={() => setDeclining(r)} />
              ))}
            </div>
          )}
        </>
      )}

      <RequestSupportDialog open={asking} onOpenChange={setAsking} />
      <DeclineDialog request={declining} onClose={() => setDeclining(null)} />
    </div>
  );
}

const STATUS = {
  pending: { label: 'Pending', icon: Clock, tone: 'text-gold-300 border-gold-500/30' },
  accepted: { label: 'Accepted', icon: CheckCircle2, tone: 'text-success-300 border-success-500/30' },
  declined: { label: 'Declined', icon: XCircle, tone: 'text-graphite-300 border-graphite-600' },
} as const;

function SupportCard({
  request: r,
  me,
  onDecline,
}: {
  request: SupportRequest;
  me: string | undefined;
  onDecline: () => void;
}) {
  const { toast } = useToast();
  const { openTask } = useTaskDrawer();
  const decide = useDecideSupport();
  const withdraw = useWithdrawSupport();
  const status = STATUS[r.status] ?? STATUS.pending;
  const askedOfMe = r.helper_id === me;
  const mine = r.requested_by === me;

  const accept = () =>
    decide.mutate(
      { id: r.id, accept: true },
      {
        onSuccess: (taskId) =>
          toast({
            type: 'success',
            title: 'Accepted',
            description: 'A support task was added to your My Tasks.',
            ...(taskId ? { action: { label: 'Open', onClick: () => openTask(taskId) } } : {}),
          }),
        onError: (e) => toast({ type: 'error', title: 'Could not accept', description: e.message }),
      }
    );

  return (
    <Card className="flex h-full flex-col p-4">
      <div className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-1.5 text-sm text-graphite-300">
            <span className="font-medium text-white">{mine ? 'You' : r.requester_name}</span>
            <ArrowRight className="h-3.5 w-3.5 text-graphite-500" aria-label="asked" />
            <span className="font-medium text-white">{askedOfMe ? 'you' : r.helper_name}</span>
          </p>
          <p className="mt-0.5 text-xs text-graphite-500">{formatDateTime(r.created_at, 'dd MMM, HH:mm')}</p>
        </div>
        <span className={cn('inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 text-xs', status.tone)}>
          <status.icon className="h-3 w-3" /> {status.label}
        </span>
      </div>

      <div className="mt-3 rounded-xl border border-graphite-800 bg-ink-200/60 px-3 py-2">
        <p className="text-sm font-medium text-white">{r.task_title}</p>
        <p className="mt-0.5 text-xs text-graphite-400">
          {r.client_id ? (
            <Link to={`/clients/${r.client_id}`} className="text-crimson-400 hover:underline">
              {r.client_name}
            </Link>
          ) : (
            <span className="text-gold-300">Team task</span>
          )}
          {r.due_date && <span> · Needed by {formatDate(r.due_date)}</span>}
        </p>
      </div>

      <p className="mt-3 whitespace-pre-wrap text-sm text-graphite-200">{r.message}</p>

      {r.status !== 'pending' && (
        <p className="mt-3 text-xs text-graphite-500">
          {status.label}
          {r.decided_at && ` · ${formatDateTime(r.decided_at, 'dd MMM')}`}
          {r.decision_note && <span className="block text-graphite-300">“{r.decision_note}”</span>}
        </p>
      )}

      <div className="mt-auto flex flex-wrap gap-2 pt-4">
        {r.status === 'pending' && askedOfMe && (
          <>
            <Button size="sm" className="flex-1" disabled={decide.isPending} onClick={accept}>
              Accept
            </Button>
            <Button size="sm" variant="outline" disabled={decide.isPending} onClick={onDecline}>
              Decline
            </Button>
          </>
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
        {/* The person asked can open the task only after accepting (they then work on the client). */}
        {(!askedOfMe || r.status === 'accepted') && (
          <Button size="sm" variant="secondary" onClick={() => openTask(r.task_id)}>
            Open task
          </Button>
        )}
        {r.support_task_id && (
          <Button size="sm" variant="secondary" onClick={() => openTask(r.support_task_id!)}>
            Open support task
          </Button>
        )}
      </div>
    </Card>
  );
}

function DeclineDialog({ request, onClose }: { request: SupportRequest | null; onClose: () => void }) {
  const { toast } = useToast();
  const decide = useDecideSupport();
  const [note, setNote] = useState('');
  const close = () => {
    setNote('');
    onClose();
  };
  return (
    <Dialog open={!!request} onOpenChange={(o) => !o && close()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Decline support request</DialogTitle>
          <DialogDescription>
            {request?.requester_name} is told you can't help with “{request?.task_title}”.
          </DialogDescription>
        </DialogHeader>
        <Textarea
          autoFocus
          rows={3}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Reason (optional)"
          aria-label="Reason"
        />
        <div className="mt-4 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="ghost" onClick={close}>
            Cancel
          </Button>
          <Button
            disabled={decide.isPending}
            onClick={() =>
              request &&
              decide.mutate(
                { id: request.id, accept: false, note: note.trim() },
                {
                  onSuccess: () => {
                    toast({ type: 'success', title: 'Request declined' });
                    close();
                  },
                  onError: (e) => toast({ type: 'error', title: 'Could not decline', description: e.message }),
                }
              )
            }
          >
            Decline
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
