import { useEffect, useMemo, useRef } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/Select';
import { FormField } from '@/components/form/FormField';
import { DepartmentPicker } from '@/components/form/DepartmentPicker';
import { useToast } from '@/components/ui/Toast';
import { PRIORITIES, PRIORITY_META } from '@/lib/constants';
import { useDepartments } from '@/features/admin/api';
import { useClients } from '@/features/clients/api';
import { useSubmitRequest } from './api';

const NONE = '__none__';

const schema = z.object({
  title: z.string().trim().min(1, 'Title is required').max(200, 'Keep it under 200 characters'),
  client_id: z.string(),
  department_ids: z.array(z.string()),
  description: z.string().max(5000),
  pointers: z.string(),
  due_date: z.string(),
  priority: z.enum(['low', 'normal', 'high', 'urgent']),
});
type FormValues = z.infer<typeof schema>;

// A member asks their manager or an admin for a new task. Nothing is created until it is approved.
export function RequestTaskDialog({
  open,
  onOpenChange,
  clientId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  clientId?: string;
}) {
  const { toast } = useToast();
  const departments = useDepartments();
  const clients = useClients({ enabled: open });
  const submit = useSubmitRequest();

  const {
    register,
    control,
    handleSubmit,
    reset,
    watch,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<FormValues>({ resolver: zodResolver(schema) });

  const preset = useRef(clientId);
  preset.current = clientId;
  useEffect(() => {
    if (!open) return;
    reset({
      title: '',
      client_id: preset.current ?? NONE,
      department_ids: [],
      description: '',
      pointers: '',
      due_date: '',
      priority: 'normal',
    });
  }, [open, reset]);

  // Clients this person works on (the list the database lets them see).
  const clientOptions = useMemo(
    () =>
      (clients.data ?? [])
        .filter((c) => c.lifecycle !== 'completed' || c.id === clientId)
        .sort((a, b) => a.name.localeCompare(b.name)),
    [clients.data, clientId]
  );
  const pickedClient = watch('client_id');

  const onSubmit = async (v: FormValues) => {
    if (v.client_id === NONE && v.department_ids.length === 0) {
      setError('department_ids', { message: 'Pick a client or at least one department' });
      return;
    }
    try {
      await submit.mutateAsync({
        title: v.title,
        client_id: v.client_id === NONE ? null : v.client_id,
        department_ids: v.department_ids,
        description: v.description.trim(),
        pointers: v.pointers
          .split('\n')
          .map((s) => s.trim())
          .filter(Boolean),
        due_date: v.due_date,
        priority: v.priority,
      });
      toast({
        type: 'success',
        title: 'Request sent',
        description: 'Your manager and the admins were notified.',
      });
      onOpenChange(false);
    } catch (e) {
      toast({ type: 'error', title: 'Could not send the request', description: (e as Error).message });
    }
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent>
        <SheetHeader>
          <SheetTitle>Request a task</SheetTitle>
          <SheetDescription>
            Goes to your manager and the admins. They can adjust it, then approve it into a task or decline
            it.
          </SheetDescription>
        </SheetHeader>
        <SheetBody>
          <form id="request-task" onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
            <FormField label="What needs doing" htmlFor="rq-title" error={errors.title?.message} required>
              <Input id="rq-title" autoFocus {...register('title')} />
            </FormField>

            <FormField label="Client" htmlFor="rq-client" hint="Only clients you work on are listed.">
              <Controller
                control={control}
                name="client_id"
                render={({ field }) => (
                  <Select value={field.value} onValueChange={field.onChange}>
                    <SelectTrigger id="rq-client">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value={NONE}>No client (team task)</SelectItem>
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

            <FormField
              label="Departments"
              htmlFor="rq-depts"
              error={errors.department_ids?.message}
              required={pickedClient === NONE}
              hint="Who should handle it. Pick more than one if several teams are involved."
            >
              <Controller
                control={control}
                name="department_ids"
                render={({ field }) => (
                  <DepartmentPicker
                    id="rq-depts"
                    departments={departments.data ?? []}
                    value={field.value}
                    onChange={field.onChange}
                  />
                )}
              />
            </FormField>

            <FormField label="Description" htmlFor="rq-desc" hint="Background, links, what done looks like.">
              <Textarea id="rq-desc" rows={4} {...register('description')} />
            </FormField>
            <FormField
              label="Pointers"
              htmlFor="rq-pointers"
              hint="One per line. They become the task's checklist."
            >
              <Textarea id="rq-pointers" rows={4} {...register('pointers')} />
            </FormField>

            <div className="grid gap-4 sm:grid-cols-2">
              <FormField label="Needed by" htmlFor="rq-due">
                <Input id="rq-due" type="date" {...register('due_date')} />
              </FormField>
              <FormField label="Priority" htmlFor="rq-priority">
                <Controller
                  control={control}
                  name="priority"
                  render={({ field }) => (
                    <Select value={field.value} onValueChange={field.onChange}>
                      <SelectTrigger id="rq-priority">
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
                  )}
                />
              </FormField>
            </div>
          </form>
        </SheetBody>
        <div className="flex gap-2 border-t border-graphite-800 px-5 py-4 safe-bottom">
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" form="request-task" className="flex-1" disabled={isSubmitting}>
            {isSubmitting ? 'Sending…' : 'Send request'}
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}
