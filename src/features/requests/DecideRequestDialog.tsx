import { useEffect, useRef, useState } from 'react';
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/Sheet';
import { Button } from '@/components/ui/Button';
import { Input, Textarea } from '@/components/ui/Input';
import { Switch } from '@/components/ui/Switch';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/Select';
import { FormField } from '@/components/form/FormField';
import { DepartmentPicker } from '@/components/form/DepartmentPicker';
import { PersonSelect } from '@/components/form/PersonSelect';
import { useToast } from '@/components/ui/Toast';
import { PRIORITIES, PRIORITY_META, type TaskPriority } from '@/lib/constants';
import { useDepartments, useProfiles } from '@/features/admin/api';
import { useTaskDrawer } from '@/features/tasks/TaskDrawer';
import { useDecideRequest, type TaskRequest } from './api';

// Review a request: adjust anything, pick who does it, then approve it into a task or decline it.
export function DecideRequestDialog({
  request,
  onOpenChange,
}: {
  request: TaskRequest | null;
  onOpenChange: (open: boolean) => void;
}) {
  const { toast } = useToast();
  const departments = useDepartments();
  const people = useProfiles();
  const decide = useDecideRequest();
  const { openTask } = useTaskDrawer();

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [deptIds, setDeptIds] = useState<string[]>([]);
  const [assignee, setAssignee] = useState<string | null>(null);
  const [due, setDue] = useState('');
  const [priority, setPriority] = useState<TaskPriority>('normal');
  const [checklist, setChecklist] = useState('');
  const [needsReview, setNeedsReview] = useState(false);
  const [note, setNote] = useState('');

  // Fill the form when a request opens, not on background refetches.
  const latest = useRef(request);
  latest.current = request;
  const openKey = request?.id ?? null;
  useEffect(() => {
    const r = latest.current;
    if (!openKey || !r) return;
    setTitle(r.title);
    setDescription(r.description ?? '');
    setDeptIds(r.department_ids);
    setAssignee(r.requested_by);
    setDue(r.due_date ?? '');
    setPriority(r.priority);
    setChecklist(r.pointers.join('\n'));
    setNeedsReview(false);
    setNote('');
  }, [openKey]);

  if (!request) return null;
  const requester = people.data?.find((p) => p.id === request.requested_by);
  const noTarget = !request.client_id && deptIds.length === 0;

  const run = async (approve: boolean) => {
    try {
      const taskId = await decide.mutateAsync({
        id: request.id,
        approve,
        note: note.trim(),
        ...(approve
          ? {
              title: title.trim(),
              description: description.trim(),
              department_ids: deptIds,
              assignee_id: assignee,
              due_date: due,
              priority,
              checklist: checklist
                .split('\n')
                .map((s) => s.trim())
                .filter(Boolean),
              needs_review: needsReview,
            }
          : {}),
      });
      toast({
        type: 'success',
        title: approve ? 'Approved: task created' : 'Request declined',
        description: requester ? `${requester.full_name || requester.email} was notified.` : undefined,
      });
      onOpenChange(false);
      if (approve && taskId) openTask(taskId);
    } catch (e) {
      toast({ type: 'error', title: 'Could not save the decision', description: (e as Error).message });
    }
  };

  return (
    <Sheet open={!!request} onOpenChange={onOpenChange}>
      <SheetContent>
        <SheetHeader>
          <SheetTitle>Task request</SheetTitle>
          <SheetDescription>
            From {requester?.full_name || requester?.email || 'a team member'}
            {request.client ? ` · ${request.client.name}` : ' · team task'}. Adjust anything before approving.
          </SheetDescription>
        </SheetHeader>
        <SheetBody>
          <div className="space-y-4">
            <FormField label="Task" htmlFor="dr-title" required>
              <Input id="dr-title" value={title} onChange={(e) => setTitle(e.target.value)} />
            </FormField>
            <FormField
              label="Departments"
              htmlFor="dr-depts"
              hint="The first is the main one. Each extra department gets its own copy for its default person."
            >
              <DepartmentPicker
                id="dr-depts"
                departments={departments.data ?? []}
                value={deptIds}
                onChange={setDeptIds}
              />
            </FormField>
            <FormField
              label="Assign to"
              htmlFor="dr-assignee"
              hint="For the main department. Defaults to the requester."
            >
              <PersonSelect
                id="dr-assignee"
                people={(people.data ?? []).filter((p) => p.is_active)}
                value={assignee}
                onChange={setAssignee}
                noneLabel="Unassigned"
              />
            </FormField>
            <div className="grid gap-4 sm:grid-cols-2">
              <FormField label="Due date" htmlFor="dr-due">
                <Input id="dr-due" type="date" value={due} onChange={(e) => setDue(e.target.value)} />
              </FormField>
              <FormField label="Priority" htmlFor="dr-priority">
                <Select value={priority} onValueChange={(v) => setPriority(v as TaskPriority)}>
                  <SelectTrigger id="dr-priority">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {PRIORITIES.map((p) => (
                      <SelectItem key={p} value={p}>
                        {PRIORITY_META[p].label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </FormField>
            </div>
            <label className="flex min-h-[44px] items-center justify-between gap-4 rounded-xl border border-graphite-800 px-4">
              <span>
                <span className="block text-sm text-white">Needs review</span>
                <span className="block text-xs text-graphite-500">A manager approves before Done.</span>
              </span>
              <Switch checked={needsReview} onCheckedChange={setNeedsReview} />
            </label>
            <FormField label="Description" htmlFor="dr-desc">
              <Textarea
                id="dr-desc"
                rows={4}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </FormField>
            <FormField label="Checklist (pointers)" htmlFor="dr-checklist" hint="One item per line.">
              <Textarea
                id="dr-checklist"
                rows={4}
                value={checklist}
                onChange={(e) => setChecklist(e.target.value)}
              />
            </FormField>
            <FormField
              label="Note to the requester"
              htmlFor="dr-note"
              hint="Optional. Sent with approval or decline."
            >
              <Textarea id="dr-note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} />
            </FormField>
          </div>
        </SheetBody>
        <div className="flex gap-2 border-t border-graphite-800 px-5 py-4 safe-bottom">
          <Button variant="ghost" disabled={decide.isPending} onClick={() => run(false)}>
            Decline
          </Button>
          <Button
            className="flex-1"
            disabled={decide.isPending || !title.trim() || noTarget}
            onClick={() => run(true)}
          >
            {decide.isPending ? 'Saving…' : 'Approve and create task'}
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}
