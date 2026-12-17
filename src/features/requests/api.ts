import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase, errorMessage } from '@/lib/supabase';
import { queryKeys } from '@/lib/query-keys';
import { useAuth } from '@/hooks/useAuth';
import { invalidateTaskViews } from '@/features/tasks/api';

// One row of list_support_requests(). Typed by hand: the generated types can't tell which
// returned columns may be null.
export interface SupportRequest {
  id: string;
  task_id: string;
  task_title: string;
  client_id: string | null;
  client_name: string | null;
  requested_by: string;
  requester_name: string;
  helper_id: string;
  helper_name: string;
  message: string;
  due_date: string | null;
  status: 'pending' | 'accepted' | 'declined';
  decided_at: string | null;
  decision_note: string | null;
  support_task_id: string | null;
  created_at: string;
}

// Before the database update the table and functions don't exist; screens treat that as "nothing yet".
export function isSupportMissing(error: unknown) {
  const e = error as { code?: string; message?: string } | null;
  return (
    !!e &&
    (e.code === '42P01' || e.code === 'PGRST205' || e.code === 'PGRST202' || /support_request/.test(e.message ?? ''))
  );
}

// Everything the signed-in person may see: asked by them, asked of them, or (managers/admins) on tasks they manage.
export function useSupportRequests() {
  return useQuery({
    queryKey: queryKeys.supportRequests,
    retry: false,
    queryFn: async () => {
      const { data, error } = await supabase.rpc('list_support_requests');
      if (error) throw error;
      return data as unknown as SupportRequest[];
    },
  });
}

// Requests waiting for my answer (the sidebar badge and the My Tasks banner).
export function usePendingSupportCount() {
  const { profile } = useAuth();
  return useQuery({
    queryKey: [...queryKeys.supportRequests, 'pending-count', profile?.id],
    enabled: !!profile,
    retry: false,
    refetchInterval: 60_000,
    queryFn: async () => {
      const { count, error } = await supabase
        .from('support_requests')
        .select('id', { count: 'exact', head: true })
        .eq('status', 'pending')
        .eq('helper_id', profile!.id);
      if (error) return 0;
      return count ?? 0;
    },
  });
}

export interface SupportInput {
  task_id: string;
  helper_id: string;
  message: string;
  due_date: string;
}

export function useSubmitSupport() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: SupportInput) => {
      const { error } = await supabase.rpc('submit_support_request', {
        p_task_id: v.task_id,
        p_helper_id: v.helper_id,
        p_message: v.message,
        p_due_date: v.due_date || undefined,
      });
      if (error)
        throw new Error(isSupportMissing(error) ? 'Support requests need the latest database update.' : errorMessage(error));
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.supportRequests }),
  });
}

// Accept returns the new support task's id; decline returns null.
export function useDecideSupport() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (v: { id: string; accept: boolean; note?: string }) => {
      const { data, error } = await supabase.rpc('decide_support_request', {
        p_request_id: v.id,
        p_accept: v.accept,
        p_note: v.note || undefined,
      });
      if (error) throw new Error(errorMessage(error));
      return (data as string | null) ?? null;
    },
    onSuccess: async () => {
      await Promise.all([qc.invalidateQueries({ queryKey: queryKeys.supportRequests }), invalidateTaskViews(qc)]);
    },
  });
}

export function useWithdrawSupport() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (id: string) => {
      const { error } = await supabase.from('support_requests').delete().eq('id', id);
      if (error) throw new Error(errorMessage(error));
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: queryKeys.supportRequests }),
  });
}
