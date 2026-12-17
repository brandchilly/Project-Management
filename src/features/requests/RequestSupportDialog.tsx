import { useEffect, useMemo } from 'react';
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
import { PersonSelect } from '@/components/form/PersonSelect';
import { useToast } from '@/components/ui/Toast';
import { useAuth } from '@/hooks/useAuth';
import { istTodayISO } from '@/lib/dates';
import { useProfiles } from '@/features/admin/api';
import { useMyTasks } from '@/features/tasks/api';
import { useSubmitSupport } from './api';

const schema = z.object({
  task_id: z.string().min(1, 'Choose the task you need help with'),
  helper_id: z.string().nullable(),
  message: z.string().trim().min(1, 'Say what help you need').max(2000, 'Keep it under 2000 characters'),
  due_date: z.string(),
});
type FormValues = z.infer<typeof schema>;

// Ask someone for help on one of your open tasks. They accept (and get a linked task) or decline.
export function RequestSupportDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { toast } = useToast();
  const { profile } = useAuth();
  const tasks = useMyTasks();
  const people = useProfiles();
  const submit = useSubmitSupport();

  const {
    register,
    control,
    handleSubmit,
    reset,
    setError,
    formState: { errors, isSubmitting },
  } = useForm<FormValues>({ resolver: zodResolver(schema) });

  useEffect(() => {
    if (open) reset({ task_id: '', helper_id: null, message: '', due_date: '' });
  }, [open, reset]);

  const helpers = useMemo(
    () => (people.data ?? []).filter((p) => p.is_active && p.id !== profile?.id),
    [people.data, profile?.id]
  );
  const myTasks = tasks.data ?? [];

  const onSubmit = async (v: FormValues) => {
    if (!v.helper_id) {
      setError('helper_id', { message: 'Choose who should help' });
      return;
    }
    await submit
      .mutateAsync({ task_id: v.task_id, helper_id: v.helper_id, message: v.message, due_date: v.due_date })
      .then(() => {
        toast({ type: 'success', title: 'Support requested', description: 'They are notified and can accept or decline.' });
        onOpenChange(false);
      })
      .catch((e: Error) => toast({ type: 'error', title: 'Could not send the request', description: e.message }));
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent>
        <SheetHeader>
          <SheetTitle>Request support</SheetTitle>
          <SheetDescription>
            Ask someone to help with one of your tasks. If they accept, they get a linked support task.
          </SheetDescription>
        </SheetHeader>
        <SheetBody>
          <form id="support-request" onSubmit={handleSubmit(onSubmit)} className="space-y-4" noValidate>
            <FormField
              label="Task"
              htmlFor="sr-task"
              error={errors.task_id?.message}
              required
              hint={tasks.isSuccess && myTasks.length === 0 ? 'You have no open tasks to ask for help on.' : undefined}
            >
              <Controller
                control={control}
                name="task_id"
                render={({ field }) => (
                  <Select value={field.value} onValueChange={field.onChange}>
                    <SelectTrigger id="sr-task">
                      <SelectValue placeholder={tasks.isLoading ? 'Loading…' : 'Choose one of your tasks'} />
                    </SelectTrigger>
                    <SelectContent>
                      {myTasks.map((t) => (
                        <SelectItem key={t.id} value={t.id}>
                          {t.title}
                          <span className="text-graphite-500"> · {t.client?.name ?? t.department?.name ?? 'Team task'}</span>
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                )}
              />
            </FormField>

            <FormField label="Ask" htmlFor="sr-helper" error={errors.helper_id?.message} required>
              <Controller
                control={control}
                name="helper_id"
                render={({ field }) => (
                  <PersonSelect
                    id="sr-helper"
                    people={helpers}
                    value={field.value}
                    onChange={field.onChange}
                    allowNone={false}
                    showRole
                  />
                )}
              />
            </FormField>

            <FormField label="What help do you need?" htmlFor="sr-message" error={errors.message?.message} required>
              <Textarea id="sr-message" rows={4} {...register('message')} />
            </FormField>

            <FormField label="Needed by" htmlFor="sr-due" hint="Optional. Becomes the due date of their support task.">
              <Input id="sr-due" type="date" min={istTodayISO()} {...register('due_date')} />
            </FormField>
          </form>
        </SheetBody>
        <div className="flex gap-2 border-t border-graphite-800 px-5 py-4 safe-bottom">
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" form="support-request" className="flex-1" disabled={isSubmitting}>
            {isSubmitting ? 'Sending…' : 'Request support'}
          </Button>
        </div>
      </SheetContent>
    </Sheet>
  );
}
