import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, X } from 'lucide-react';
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
import { PersonSelect } from '@/components/form/PersonSelect';
import { useToast } from '@/components/ui/Toast';
import { useAuth } from '@/hooks/useAuth';
import { supabase, errorMessage } from '@/lib/supabase';
import { queryKeys } from '@/lib/query-keys';
import { PRIORITY_META, type TaskPriority } from '@/lib/constants';
import { daysFromToday } from '@/lib/dates';
import { cn } from '@/lib/cn';
import { useDepartments, useProfiles } from '@/features/admin/api';
import { useClients } from '@/features/clients/api';
import { invalidateTaskViews } from './api';

const NONE = '__none__';

const schema = z.object({
  title: z.string().trim().min(1, 'Title is required'),
  client_id: z.string(),
  stage_id: z.string(),
  department_id: z.string(),
  assignee_id: z.string().nullable(),
  due_date: z.string(),
  needs_review: z.boolean(),
  client_dependent: z.boolean(),
  checklist: z.array(z.string()),
  description: z.string(),
});
type FormValues = z.infer<typeof schema>;

type StageOption = { id: string; name: string; position: number; is_post_launch: boolean };

// Priority follows the due date: today or tomorrow Urgent, 2 days High, 3–4 Normal, later Low.
function priorityForDue(due: string): TaskPriority {
  const days = due ? daysFromToday(due) : NaN;
  if (Number.isNaN(days)) return 'normal';
  if (days <= 1) return 'urgent';
  if (days === 2) return 'high';
  if (days <= 4) return 'normal';
  return 'low';
}

interface CustomTaskDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  // Fixed client (client page, board, client card). Without it the form offers a client picker.
  clientId?: string;
  clientName?: string;
  stages?: StageOption[];
  defaultStageId?: string;
  defaultDepartmentId?: string;
  defaultAssigneeId?: string;
}

export function CustomTaskDialog({
  open,
  onOpenChange,
  clientId,
  clientName,
  stages,
  defaultStageId,
  defaultDepartmentId,
  defaultAssigneeId,
}: CustomTaskDialogProps) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const { profile } = useAuth();
  const departments = useDepartments();
  const people = useProfiles();
  const fixedClient = !!clientId;
  const clients = useClients({ enabled: open && !fixedClient });
  const [item, setItem] = useState('');

  const {
    register,
    control,
    handleSubmit,
    reset,
    watch,
    setValue,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<FormValues>({ resolver: zodResolver(schema) });

  // Reset only when the sheet opens; refs carry the latest defaults without re-running it.
  const defaults = useRef({ defaultStageId, defaultDepartmentId, defaultAssigneeId, clientId, departments: departments.data });
  defaults.current = { defaultStageId, defaultDepartmentId, defaultAssigneeId, clientId, departments: departments.data };
  useEffect(() => {
    if (!open) return;
    const d = defaults.current;
    const deptDefault = d.departments?.find((x) => x.id === d.defaultDepartmentId)?.default_user_id ?? null;
    setItem('');
    reset({
      title: '',
      client_id: d.clientId ?? NONE,
      stage_id: d.defaultStageId ?? NONE,
      department_id: d.defaultDepartmentId ?? NONE,
      assignee_id: d.defaultAssigneeId ?? deptDefault,
      due_date: '',
      needs_review: false,
      client_dependent: false,
      checklist: [],
      description: '',
    });
  }, [open, reset]);

  const pickedClient = watch('client_id');
  const effectiveClient = fixedClient ? clientId! : pickedClient !== NONE ? pickedClient : undefined;
  const stageId = watch('stage_id');
  const departmentId = watch('department_id');
  const assigneeId = watch('assignee_id');
  const dueDate = watch('due_date');
  const checklist = watch('checklist') ?? [];
  const priority = priorityForDue(dueDate ?? '');

  // Only clients this person may add tasks to (the database enforces the same rule).
  const clientOptions = useMemo(
    () =>
      (clients.data ?? [])
        .filter((c) => c.lifecycle !== 'completed')
        .filter(
          (c) => profile?.role === 'admin' || (profile?.role === 'manager' && c.manager_id === profile.id)
        )
        .sort((a, b) => a.name.localeCompare(b.name)),
    [clients.data, profile]
  );

  // Stages come from the caller when it already has them; otherwise they are loaded here.
  const pickedStages = useQuery({
    queryKey: [...queryKeys.clients, effectiveClient ?? '', 'stage-options'],
    enabled: open && !!effectiveClient && !(fixedClient && stages),
    queryFn: async () => {
      const { data, error } = await supabase
        .from('client_stages')
        .select('id, name, position, is_post_launch')
        .eq('client_id', effectiveClient!)
        .order('position');
      if (error) throw error;
      return data as StageOption[];
    },
  });
  const stageOptions = useMemo(
    () => (fixedClient && stages) || pickedStages.data || [],
    [fixedClient, stages, pickedStages.data]
  );

  // No stage picked yet (new form or a new client): default to the client's Post-launch stage.
  useEffect(() => {
    if (!open || stageId !== NONE) return;
    const post = stageOptions.find((s) => s.is_post_launch);
    if (post) setValue('stage_id', post.id);
  }, [open, stageId, stageOptions, setValue]);

  // The department follows the person: one of their departments, the first by order if they have several.
  const assigneeDepartments = useMemo(
    () => (departments.data ?? []).filter((d) => !!assigneeId && d.department_members.some((m) => m.user_id === assigneeId)),
    [departments.data, assigneeId]
  );
  useEffect(() => {
    if (!open || !departments.data) return;
    if (assigneeDepartments.some((d) => d.id === departmentId)) return;
    const next = assigneeDepartments[0]?.id ?? NONE;
    if (next !== departmentId) setValue('department_id', next);
  }, [open, departments.data, assigneeDepartments, departmentId, setValue]);

  const activePeople = useMemo(
    () => (people.data ?? []).filter((p) => p.is_active || p.id === assigneeId),
    [people.data, assigneeId]
  );

  const addItem = () => {
    const label = item.trim();
    if (!label) return;
    setValue('checklist', [...checklist, label]);
    setItem('');
  };
  const onItemKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== 'Enter') return;
    e.preventDefault(); // Enter adds the item instead of submitting the form.
    addItem();
  };

  const create = useMutation({
    mutationFn: async (v: FormValues) => {
      const p = priorityForDue(v.due_date);
      // Text typed in the checklist box but not added with + is kept, not lost.
      const items = [...v.checklist, item].map((s) => s.trim()).filter(Boolean);
      const { error } = await supabase.rpc('create_custom_task', {
        p_title: v.title,
        p_client_id: effectiveClient,
        p_client_stage_id: v.stage_id,
        p_department_id: v.department_id !== NONE ? v.department_id : undefined,
        p_assignee_id: v.assignee_id ?? undefined,
        p_due_date: v.due_date || undefined,
        p_description: v.description || undefined,
        p_needs_review: v.needs_review,
        p_client_dependent: v.client_dependent,
        // Tasks added here never hold a stage open or shift the launch schedule.
        p_blocks_stage: false,
        p_checklist: items,
        // Sent only when set, so the form also works before the priority update is applied.
        ...(p !== 'normal' ? { p_priority: p } : {}),
      });
      if (error) throw new Error(errorMessage(error));
    },
    onSuccess: async () => {
      await invalidateTaskViews(qc);
      toast({ type: 'success', title: 'Task added' });
      onOpenChange(false);
    },
    onError: (e: Error) => toast({ type: 'error', title: 'Could not add task', description: e.message }),
  });

  const onSubmit = (v: FormValues) => {
    let ok = true;
    if (!effectiveClient) {
      setError('client_id', { message: 'Choose the client' });
      ok = false;
    }
    if (v.stage_id === NONE) {
      setError('stage_id', { message: 'Choose the stage' });
      ok = false;
    }
    if (!v.assignee_id) {
      setError('assignee_id', { message: 'Choose who does this task' });
      ok = false;
    }
    if (!ok) return;
    return create.mutateAsync(v).catch(() => undefined);
  };

  const title = fixedClient ? 'Add custom task' : 'Assign task';
  const description = fixedClient
    ? `For ${clientName}. Marked "Custom"; the template is not changed.`
    : "Linked to the client you choose. It shows up in the assignee's My Tasks straight away.";
  const pm = PRIORITY_META[priority];

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent>
        <SheetHeader>
          <SheetTitle>{title}</SheetTitle>
          <SheetDescription>{description}</SheetDescription>
        </SheetHeader>
        <SheetBody>
          <form id="custom-task" onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
            <FormField label="Task" htmlFor="ct-title" error={errors.title?.message} required>
              <Input id="ct-title" autoFocus {...register('title')} />
            </FormField>

            {!fixedClient && (
              <FormField
                label="Client"
                htmlFor="ct-client"
                error={errors.client_id?.message}
                required
                hint={
                  clients.isSuccess && clientOptions.length === 0
                    ? 'You manage no open clients, so you cannot assign tasks here.'
                    : 'Only clients you manage are listed.'
                }
              >
                <Controller
                  control={control}
                  name="client_id"
                  render={({ field }) => (
                    <Select
                      value={field.value === NONE ? '' : field.value}
                      onValueChange={(v) => {
                        field.onChange(v);
                        setValue('stage_id', NONE);
                      }}
                    >
                      <SelectTrigger id="ct-client">
                        <SelectValue placeholder="Choose a client" />
                      </SelectTrigger>
                      <SelectContent>
                        {clientOptions.map((c) => (
                          <SelectItem key={c.id} value={c.id}>
                            {c.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                />
              </FormField>
            )}

            <FormField label="Stage" htmlFor="ct-stage" error={errors.stage_id?.message} required>
              <Controller
                control={control}
                name="stage_id"
                render={({ field }) => (
                  <Select
                    value={field.value === NONE ? '' : field.value}
                    onValueChange={field.onChange}
                    disabled={!effectiveClient}
                  >
                    <SelectTrigger id="ct-stage">
                      <SelectValue placeholder={effectiveClient ? 'Choose a stage' : 'Choose a client first'} />
                    </SelectTrigger>
                    <SelectContent>
                      {stageOptions.map((s) => (
                        <SelectItem key={s.id} value={s.id}>
                          {s.is_post_launch ? 'Post-launch' : `${s.position}. ${s.name}`}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              />
            </FormField>

            <FormField label="Checklist" htmlFor="ct-checklist" hint="Optional. Add items one at a time with +.">
              {checklist.length > 0 && (
                <ul className="mb-2 space-y-1.5">
                  {checklist.map((label, i) => (
                    <li
                      key={`${i}-${label}`}
                      className="flex items-center gap-2 rounded-xl border border-graphite-700 bg-ink-200/60 py-2 pl-3 pr-1.5 text-sm text-white"
                    >
                      <span className="min-w-0 flex-1 break-words">{label}</span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-sm"
                        aria-label={`Remove ${label}`}
                        onClick={() => setValue('checklist', checklist.filter((_, j) => j !== i))}
                      >
                        <X className="h-4 w-4" />
                      </Button>
                    </li>
                  ))}
                </ul>
              )}
              <div className="flex gap-2">
                <Input
                  id="ct-checklist"
                  placeholder="Add a checklist item"
                  value={item}
                  onChange={(e) => setItem(e.target.value)}
                  onKeyDown={onItemKey}
                />
                <Button type="button" variant="secondary" size="icon" className="h-11 w-11 shrink-0" aria-label="Add checklist item" onClick={addItem} disabled={!item.trim()}>
                  <Plus className="h-4 w-4" />
                </Button>
              </div>
            </FormField>
            <FormField label="Description" htmlFor="ct-desc">
              <Textarea id="ct-desc" rows={3} {...register('description')} />
            </FormField>

            <div className="grid gap-4 sm:grid-cols-2">
              <FormField label="Assign to" htmlFor="ct-assignee" error={errors.assignee_id?.message} required>
                <Controller
                  control={control}
                  name="assignee_id"
                  render={({ field }) => (
                    <PersonSelect
                      id="ct-assignee"
                      people={activePeople}
                      value={field.value}
                      onChange={field.onChange}
                      allowNone={false}
                    />
                  )}
                />
              </FormField>
              <FormField
                label="Department"
                htmlFor="ct-dept"
                hint={assigneeId && assigneeDepartments.length === 0 ? 'This person is in no department.' : 'Set from the person.'}
              >
                <Controller
                  control={control}
                  name="department_id"
                  render={({ field }) => (
                    <Select
                      value={field.value === NONE ? '' : field.value}
                      onValueChange={field.onChange}
                      disabled={assigneeDepartments.length < 2}
                    >
                      <SelectTrigger id="ct-dept">
                        <SelectValue placeholder={assigneeId ? 'No department' : 'Choose a person first'} />
                      </SelectTrigger>
                      <SelectContent>
                        {assigneeDepartments.map((d) => (
                          <SelectItem key={d.id} value={d.id}>
                            {d.name}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  )}
                />
              </FormField>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <FormField label="Due date" htmlFor="ct-due">
                <Input id="ct-due" type="date" {...register('due_date')} />
              </FormField>
              <FormField label="Priority" htmlFor="ct-priority" hint="Set from the due date.">
                <div
                  id="ct-priority"
                  aria-live="polite"
                  className={cn('flex h-11 items-center rounded-xl border px-4 text-sm font-medium', pm.bg, pm.border, pm.color)}
                >
                  {pm.label}
                </div>
              </FormField>
            </div>

            <div className="divide-y divide-graphite-800 rounded-xl border border-graphite-800 px-4">
              {(
                [
                  ['needs_review', 'Needs review', 'A manager approves before Done.'],
                  ['client_dependent', 'Depends on the client', 'Allows "Waiting on client".'],
                ] as const
              ).map(([name, label, hint]) => (
                <Controller
                  key={name}
                  control={control}
                  name={name}
                  render={({ field }) => (
                    <label className="flex min-h-[44px] items-center justify-between gap-4 py-1">
                      <span>
                        <span className="block text-sm text-white">{label}</span>
                        <span className="block text-xs text-graphite-500">{hint}</span>
                      </span>
                      <Switch checked={field.value} onCheckedChange={field.onChange} />
                    </label>
                  )}
                />
              ))}
            </div>
          </form>
        </SheetBody>
        <div className="flex gap-2 border-t border-graphite-800 px-5 py-4 safe-bottom">
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" form="custom-task" className="flex-1" disabled={isSubmitting}>
            {isSubmitting ? 'Adding…' : 'Add task'}
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}
