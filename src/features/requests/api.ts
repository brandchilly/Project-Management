import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase, errorMessage } from '@/lib/supabase';
import { queryKeys } from '@/lib/query-keys';
import { useAuth } from '@/hooks/useAuth';
import type { Tables } from '@/types/database';
import { GO_LIVE_AT, type TaskPriority } from '@/lib/constants';
import { invalidateTaskViews } from '@/features/tasks/api';

export type TaskRequest = Tables<'task_requests'> & {
  client: Pick<Tables<'clients'>, 'id' | 'name'> | null;
};

// Before the database update the table does not exist; screens treat that as "nothing yet".
export function isRequestsMissing(error: unknown) {
  const e = error as { code?: string; message?: string } | null;
  return !!e && (e.code === '42P01' || e.code === 'PGRST205' || /task_requests/.test(e.message ?? ''));
}

// Everything the signed-in person may see: their own requests, plus the ones they decide.
export function useTaskRequests() {
  return useQuery({
    queryKey: queryKeys.taskRequests,
    retry: false,
    queryFn: async () => {
      const { data, error } = await supabase
        .from('task_requests')
        .select('*, client:clients(id, name)')
        .gte('created_at', GO_LIVE_AT)
        .order('created_at', { ascending: false })
        .limit(200);
      if (error) throw error;
      return data as unknown as TaskRequest[];
    },
  });
}

// Pending requests from other people that I can decide (the sidebar badge).
export function usePendingRequestCount(enabled: boolean) {
  const { profile } = useAuth();
  return useQuery({
    queryKey: [...queryKeys.taskRequests, 'pending-count'],
    enabled: enabled && !!profile,
    retry: false,
    refetchInterval: 60_000,
    queryFn: async () => {
      const { count, error } = await supabase
        .from('task_requests')
        .select('id', { count: 'exact', head: true })
        .eq('status', 'pending')
        .gte('created_at', GO_LIVE_AT)
        .neq('requested_by', profile!.id);
      if (error) return 0;
      return count ?? 0;
    },
  });
}

export interface RequestInput {
  title: string;
  client_id: string | null;
  department_ids: string[];
  description: string;
  pointers: string[];
  due_date: string;
  priority: TaskPriority;
}

export function useSubmitRequest() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: RequestInput) => {
      const { error } = await supabase.rpc('submit_task_request', {
        p_title: v.title,
        p_client_id: v.client_id ?? undefined,
        p_department_ids: v.department_ids,
        p_description: v.description || undefined,
        p_pointers: v.pointers,
        p_due_date: v.due_date || undefined,
        p_priority: v.priority,
      });
      if (error)
        throw new Error(
          isRequestsMissing(error) ? 'Task requests need the latest database update.' : errorMessage(error)
        );
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.taskRequests }),
  });
}

export interface DecisionInput {
  id: string;
  approve: boolean;
  note: string;
  title?: string;
  description?: string;
  department_ids?: string[];
  assignee_id?: string | null;
  due_date?: string;
  priority?: TaskPriority;
  checklist?: string[];
  needs_review?: boolean;
}

export function useDecideRequest() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: DecisionInput) => {
      const { data, error } = await supabase.rpc('decide_task_request', {
        p_request_id: v.id,
        p_approve: v.approve,
        p_note: v.note || undefined,
        ...(v.approve
          ? {
              p_title: v.title,
              p_description: v.description ?? '',
              p_department_ids: v.department_ids,
              p_assignee_id: v.assignee_id ?? undefined,
              p_due_date: v.due_date || undefined,
              p_priority: v.priority,
              p_checklist: v.checklist,
              p_needs_review: v.needs_review ?? false,
            }
          : {}),
      });
      if (error) throw new Error(errorMessage(error));
      return data;
    },
    onSuccess: async () => {
      await Promise.all([
        qc.invalidateQueries({ queryKey: queryKeys.taskRequests }),
        invalidateTaskViews(qc),
      ]);
    },
  });
}

export function useWithdrawRequest() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from('task_requests').delete().eq('id', id);
      if (error) throw new Error(errorMessage(error));
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.taskRequests }),
  });
}
