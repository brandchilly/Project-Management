import { useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, CircleHelp, FileUp, Loader2, Rocket, Sparkles, Undo2, XCircle } from 'lucide-react';
import { Button } from '@/components/ui/Button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/Card';
import { Textarea } from '@/components/ui/Input';
import { Label } from '@/components/ui/Label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/Select';
import { ConfirmDialog } from '@/components/form/ConfirmDialog';
import { useToast } from '@/components/ui/Toast';
import { supabase, errorMessage } from '@/lib/supabase';
import { STATUS_META, type TaskStatus } from '@/lib/constants';
import { formatDate, formatDateTime } from '@/lib/dates';
import { cn } from '@/lib/cn';
import { useClients } from '@/features/clients/api';
import { invalidateTaskViews } from '@/features/tasks/api';
import type { AgentContext, Operation, Proposal } from '../../../supabase/functions/import-agent/agent';

const MAX_FILE = 400_000;

interface Round {
  proposal: Proposal;
  problems: string[];
  history: unknown[];
  context: AgentContext;
}

// Calls the import-agent edge function and turns its errors into readable messages.
async function analyse(body: Record<string, unknown>): Promise<Round> {
  const { data, error } = await supabase.functions.invoke('import-agent', { body });
  if (error) {
    let message = error.message;
    try {
      const parsed = await (error as { context?: Response }).context?.json();
      if (parsed?.error) message = parsed.error;
    } catch {
      // Not JSON: keep the generic message.
    }
    if (/Failed to send a request|FunctionsFetchError/i.test(message)) {
      message = 'The import assistant is not deployed yet (Supabase > Edge Functions > import-agent).';
    }
    throw new Error(message);
  }
  return data as Round;
}

const statusLabel = (s: string | null | undefined) => (s ? STATUS_META[s as TaskStatus]?.label ?? s : '—');
const dateLabel = (d: string | null | undefined) => (d ? formatDate(d) : 'no date');

// AI-assisted import: upload a sheet CSV for one client, review the proposed changes, ask for
// corrections as often as needed, and deploy only after approval. The agent never writes; the database
// re-checks every change on deploy.
export function ImportAssistant() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const clients = useClients();
  const fileInput = useRef<HTMLInputElement>(null);
  const [clientId, setClientId] = useState('');
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [instruction, setInstruction] = useState('');
  const [round, setRound] = useState<Round | null>(null);
  const [feedback, setFeedback] = useState('');
  const [confirmDeploy, setConfirmDeploy] = useState(false);

  const clientOptions = useMemo(
    () => [...(clients.data ?? [])].sort((a, b) => a.name.localeCompare(b.name)),
    [clients.data]
  );
  const clientName = clientOptions.find((c) => c.id === clientId)?.name ?? '';

  const run = useMutation({
    mutationFn: (fb: string) =>
      analyse({
        client_id: clientId,
        csv: file?.text ?? '',
        file_name: file?.name ?? 'upload.csv',
        instruction,
        feedback: fb,
        history: fb ? round?.history ?? [] : [],
      }),
    onSuccess: (r) => {
      setRound(r);
      setFeedback('');
    },
    onError: (e: Error) => toast({ type: 'error', title: 'The assistant could not finish', description: e.message }),
  });

  const deploy = useMutation({
    mutationFn: async () => {
      if (!round) return;
      const status = new Map(round.context.tasks.map((t) => [t.id, t.status]));
      // Each task change carries the status it had when analysed; the database refuses the plan if it moved.
      const operations = round.proposal.operations.map((op) =>
        op.kind === 'update_task' ? { ...op, expected_status: status.get(op.task_id ?? '') } : op
      );
      const { error } = await supabase.rpc('apply_import_plan', {
        p_client_id: clientId,
        p_operations: operations as never,
        p_file_name: file?.name ?? undefined,
        p_summary: round.proposal.summary,
      });
      if (error) throw new Error(errorMessage(error));
    },
    onSuccess: async () => {
      await Promise.all([invalidateTaskViews(qc), qc.invalidateQueries({ queryKey: ['import-runs'] })]);
      toast({ type: 'success', title: 'Deployed', description: `${round?.proposal.operations.length} changes saved for ${clientName}.` });
      setRound(null);
      setFile(null);
      setInstruction('');
      if (fileInput.current) fileInput.current.value = '';
    },
    onError: (e: Error) => toast({ type: 'error', title: 'Nothing was deployed', description: e.message }),
  });

  const pickFile = async (f: File | undefined) => {
    if (!f) return;
    if (f.size > MAX_FILE) {
      toast({ type: 'error', title: 'File too large', description: 'Export one client tab at a time.' });
      return;
    }
    setFile({ name: f.name, text: await f.text() });
    setRound(null);
  };

  const p = round?.proposal;
  const blockers = p
    ? [
        ...(round!.problems.length ? [`${round!.problems.length} problem(s) found by the system check`] : []),
        ...(p.questions.length ? [`${p.questions.length} question(s) to answer`] : []),
        ...(!p.client_check.looks_like_this_client ? ['the file may not belong to this client'] : []),
        ...(p.operations.length === 0 ? ['there is nothing to deploy'] : []),
      ]
    : [];

  return (
    <>
      <Card className="mb-5">
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-crimson-400" /> Import assistant
          </CardTitle>
          <CardDescription>
            Upload one client&apos;s tab from the Google Sheet (File → Download → CSV). The assistant works out which tasks, people,
            dates and stages it affects and shows you every change. Nothing is saved until you approve.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <Label htmlFor="ia-client">Client</Label>
              <Select value={clientId} onValueChange={(v) => { setClientId(v); setRound(null); }}>
                <SelectTrigger id="ia-client">
                  <SelectValue placeholder={clients.isLoading ? 'Loading…' : 'Choose the client'} />
                </SelectTrigger>
                <SelectContent>
                  {clientOptions.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div>
              <Label htmlFor="ia-file">CSV file</Label>
              <input
                ref={fileInput}
                id="ia-file"
                type="file"
                accept=".csv,text/csv"
                onChange={(e) => pickFile(e.target.files?.[0])}
                className="block w-full text-sm text-graphite-300 file:mr-3 file:rounded-lg file:border-0 file:bg-graphite-700 file:px-3 file:py-2 file:text-sm file:text-white"
              />
            </div>
          </div>
          <div>
            <Label htmlFor="ia-note">Note for the assistant (optional)</Label>
            <Textarea
              id="ia-note"
              rows={2}
              value={instruction}
              onChange={(e) => setInstruction(e.target.value)}
              placeholder="e.g. Only update statuses; the franchise rows are new tasks."
            />
          </div>
          <Button onClick={() => run.mutate('')} disabled={!clientId || !file || run.isPending}>
            {run.isPending && !round ? <Loader2 className="h-4 w-4 animate-spin" /> : <FileUp className="h-4 w-4" />}
            {run.isPending && !round ? 'Analysing… (can take a minute or two)' : 'Analyse'}
          </Button>
        </CardContent>
      </Card>

      {p && round && (
        <Card className="mb-5">
          <CardHeader>
            <CardTitle>Proposed changes for {clientName}</CardTitle>
            <CardDescription className="whitespace-pre-wrap">{p.summary}</CardDescription>
          </CardHeader>
          <CardContent className="space-y-5">
            {!p.client_check.looks_like_this_client && (
              <Notice tone="error" icon={AlertTriangle} title="This file may not belong to this client" items={[p.client_check.note]} />
            )}
            {round.problems.length > 0 && (
              <Notice tone="error" icon={XCircle} title="The system check found problems (deploy is blocked)" items={round.problems} />
            )}
            {p.questions.length > 0 && (
              <Notice
                tone="gold"
                icon={CircleHelp}
                title="Questions: answer them below to continue"
                items={p.questions.map((q) => `${q.sheet_rows}: ${q.question}`)}
              />
            )}

            <ChangeList proposal={p} context={round.context} />

            {p.skipped_rows.length > 0 && (
              <details className="rounded-xl border border-graphite-800 px-4 py-3 text-sm">
                <summary className="cursor-pointer text-graphite-300">Rows not imported ({p.skipped_rows.length})</summary>
                <ul className="mt-2 space-y-1 text-graphite-400">
                  {p.skipped_rows.map((s, i) => (
                    <li key={i}>
                      <span className="text-graphite-200">{s.sheet_rows}</span> “{s.sheet_text}”: {s.reason}
                    </li>
                  ))}
                </ul>
              </details>
            )}

            <div className="space-y-2 border-t border-graphite-800 pt-4">
              <Label htmlFor="ia-feedback">Anything to change? Answer the questions or describe corrections</Label>
              <Textarea
                id="ia-feedback"
                rows={3}
                value={feedback}
                onChange={(e) => setFeedback(e.target.value)}
                placeholder="e.g. Row 14 goes to Rudra, not Priyansh. Skip the 'Leads check' row."
              />
              <div className="flex flex-col gap-2 sm:flex-row">
                <Button variant="secondary" onClick={() => run.mutate(feedback)} disabled={!feedback.trim() || run.isPending || deploy.isPending}>
                  {run.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sparkles className="h-4 w-4" />}
                  {run.isPending ? 'Revising…' : 'Send changes to the assistant'}
                </Button>
                <Button
                  className="sm:ml-auto"
                  onClick={() => setConfirmDeploy(true)}
                  disabled={blockers.length > 0 || run.isPending || deploy.isPending}
                >
                  <Rocket className="h-4 w-4" />
                  Approve & deploy {p.operations.length} change{p.operations.length === 1 ? '' : 's'}
                </Button>
              </div>
              {blockers.length > 0 && (
                <p className="text-xs text-graphite-500">Deploy is available once: {blockers.join('; ')} is resolved.</p>
              )}
            </div>
          </CardContent>
        </Card>
      )}

      <ImportHistory />

      <ConfirmDialog
        open={confirmDeploy}
        onOpenChange={setConfirmDeploy}
        title={`Deploy ${p?.operations.length ?? 0} changes to ${clientName}?`}
        description="They are saved in one go: if any change no longer fits the live data, nothing is saved. You can undo this import afterwards from the history below."
        confirmLabel="Deploy"
        onConfirm={() => deploy.mutateAsync()}
      />
    </>
  );
}

function Notice({ tone, icon: Icon, title, items }: { tone: 'error' | 'gold'; icon: typeof XCircle; title: string; items: string[] }) {
  return (
    <div className={cn('rounded-xl border px-4 py-3 text-sm', tone === 'error' ? 'border-error-500/40 bg-error-500/10' : 'border-gold-500/40 bg-gold-500/10')}>
      <p className={cn('flex items-center gap-2 font-medium', tone === 'error' ? 'text-error-300' : 'text-gold-300')}>
        <Icon className="h-4 w-4" /> {title}
      </p>
      <ul className="mt-2 list-disc space-y-1 pl-5 text-graphite-200">
        {items.map((it, i) => (
          <li key={i}>{it}</li>
        ))}
      </ul>
    </div>
  );
}

// Every proposed change in plain words, with the current PMS value next to the new one.
function ChangeList({ proposal, context }: { proposal: Proposal; context: AgentContext }) {
  const tasks = new Map(context.tasks.map((t) => [t.id, t]));
  const people = new Map(context.people.map((x) => [x.email.toLowerCase(), x.name]));
  const person = (email: string | null | undefined) => (email ? people.get(email.toLowerCase()) ?? email : 'nobody');
  const stage = (pos: number | null) => (pos === null ? 'no stage' : context.stages.find((s) => s.position === pos)?.name ?? `stage ${pos}`);

  const describe = (op: Operation): { title: string; lines: [string, string, string][] } => {
    if (op.kind === 'set_launch_date')
      return { title: 'Ads launch date', lines: [['Launch', dateLabel(context.client.launch_date), dateLabel(op.date)]] };
    if (op.kind === 'create_task')
      return {
        title: `New task: ${op.title}`,
        lines: [
          ['Stage', '', stage(op.stage_position)],
          ['Team', '', op.department ?? 'none'],
          ['Person', '', person(op.assignee_email)],
          ['Status', '', statusLabel(op.status ?? 'todo')],
          ['Due', '', dateLabel(op.due_date)],
          ...(op.link ? ([['Link', '', op.link]] as [string, string, string][]) : []),
          ...(op.note ? ([['Note', '', op.note]] as [string, string, string][]) : []),
        ],
      };
    const t = tasks.get(op.task_id ?? '');
    const lines: [string, string, string][] = [];
    if (op.set_fields.includes('status')) lines.push(['Status', statusLabel(t?.status), statusLabel(op.status)]);
    if (op.set_fields.includes('assignee')) lines.push(['Person', person(t?.assignee_email), person(op.assignee_email)]);
    if (op.set_fields.includes('due_date')) lines.push(['Due', dateLabel(t?.due_date), dateLabel(op.due_date)]);
    if (op.set_fields.includes('link')) lines.push(['Link', '', op.link ?? 'removed']);
    if (op.set_fields.includes('note')) lines.push(['Note', '', op.note ?? '']);
    const occ = t?.occurrence && t.recurring ? ` (week ${t.occurrence})` : '';
    return { title: `${t?.no ? `#${t.no} ` : ''}${t?.title ?? 'Unknown task'}${occ}`, lines };
  };

  if (proposal.operations.length === 0) return <p className="text-sm text-graphite-400">No changes proposed.</p>;
  return (
    <ul className="space-y-2">
      {proposal.operations.map((op, i) => {
        const d = describe(op);
        return (
          <li key={i} className={cn('rounded-xl border px-4 py-3', op.confidence === 'low' ? 'border-gold-500/50' : 'border-graphite-800')}>
            <div className="flex flex-wrap items-start justify-between gap-2">
              <p className="font-medium text-white">
                <span className="mr-2 text-xs text-graphite-500">{i + 1}.</span>
                {d.title}
              </p>
              <span
                className={cn(
                  'rounded-full px-2 py-0.5 text-[11px] font-medium',
                  op.confidence === 'high' ? 'bg-success-500/15 text-success-300' : op.confidence === 'medium' ? 'bg-graphite-800 text-graphite-300' : 'bg-gold-500/15 text-gold-300'
                )}
              >
                {op.confidence === 'low' ? 'Check this' : `${op.confidence} confidence`}
              </span>
            </div>
            <dl className="mt-2 grid gap-x-3 gap-y-1 text-sm sm:grid-cols-[6rem_1fr]">
              {d.lines.map(([label, before, after]) => (
                <div key={label} className="contents">
                  <dt className="text-graphite-500">{label}</dt>
                  <dd className="break-words text-graphite-200">
                    {before && <span className="text-graphite-500 line-through">{before}</span>}
                    {before && ' → '}
                    <span className="font-medium text-white">{after}</span>
                  </dd>
                </div>
              ))}
            </dl>
            <p className="mt-2 text-xs text-graphite-500">
              Sheet {op.sheet_rows}: “{op.sheet_text}”. {op.reason}
            </p>
          </li>
        );
      })}
    </ul>
  );
}

interface ImportRun {
  id: string;
  client_id: string;
  file_name: string | null;
  summary: string | null;
  status: string;
  created_at: string;
  operations: unknown[];
  undo_report: { restored: number; removed: number; kept_because_changed: string[] } | null;
  client: { name: string } | null;
}

function ImportHistory() {
  const { toast } = useToast();
  const qc = useQueryClient();
  const [undoing, setUndoing] = useState<ImportRun | null>(null);
  const runs = useQuery({
    queryKey: ['import-runs'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('import_runs')
        .select('id, client_id, file_name, summary, status, created_at, operations, undo_report, client:clients(name)')
        .order('created_at', { ascending: false })
        .limit(20);
      if (error) throw error;
      return data as unknown as ImportRun[];
    },
    retry: false,
  });
  // Only each client's newest applied import can be undone.
  const undoable = new Set<string>();
  const seenClient = new Set<string>();
  for (const r of runs.data ?? []) {
    if (r.status === 'applied' && !seenClient.has(r.client_id)) undoable.add(r.id);
    if (r.status === 'applied') seenClient.add(r.client_id);
  }

  if (runs.error || !runs.data?.length) return null;
  return (
    <Card className="mb-5">
      <CardHeader>
        <CardTitle>Import history</CardTitle>
        <CardDescription>Undo restores a task only if nobody changed it since the import.</CardDescription>
      </CardHeader>
      <CardContent>
        <ul className="divide-y divide-graphite-800">
          {runs.data.map((r) => (
            <li key={r.id} className="flex flex-wrap items-center gap-3 py-2.5 text-sm">
              {r.status === 'applied' ? <CheckCircle2 className="h-4 w-4 text-success-400" /> : <Undo2 className="h-4 w-4 text-graphite-500" />}
              <div className="min-w-0 flex-1">
                <p className="text-white">
                  {r.client?.name ?? 'Client'} · {r.operations.length} changes
                  {r.status === 'undone' && <span className="text-graphite-500"> · undone</span>}
                </p>
                <p className="truncate text-xs text-graphite-500">
                  {formatDateTime(r.created_at)}
                  {r.file_name && ` · ${r.file_name}`}
                  {r.undo_report?.kept_because_changed.length ? ` · kept (changed since): ${r.undo_report.kept_because_changed.join(', ')}` : ''}
                </p>
              </div>
              {undoable.has(r.id) && (
                <Button variant="ghost" size="sm" onClick={() => setUndoing(r)}>
                  <Undo2 className="h-4 w-4" /> Undo
                </Button>
              )}
            </li>
          ))}
        </ul>
      </CardContent>
      <ConfirmDialog
        open={!!undoing}
        onOpenChange={(o) => !o && setUndoing(null)}
        title={`Undo the import for ${undoing?.client?.name ?? 'this client'}?`}
        description="Tasks go back to how they were before it, unless someone changed them since. New tasks it added are removed if untouched."
        confirmLabel="Undo import"
        destructive
        onConfirm={async () => {
          const { data, error } = await supabase.rpc('undo_import_run', { p_run_id: undoing!.id });
          if (error) {
            toast({ type: 'error', title: 'Could not undo', description: errorMessage(error) });
            return;
          }
          const rep = data as ImportRun['undo_report'];
          toast({
            type: 'success',
            title: 'Import undone',
            description: `${rep?.restored ?? 0} restored, ${rep?.removed ?? 0} removed${rep?.kept_because_changed.length ? `, ${rep.kept_because_changed.length} kept because they changed since` : ''}.`,
          });
          await Promise.all([invalidateTaskViews(qc), qc.invalidateQueries({ queryKey: ['import-runs'] })]);
        }}
      />
    </Card>
  );
}
