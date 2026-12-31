'use client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError } from './api';
import { useToast } from '@/components/ui/toast';
import { useAuth } from './auth';

/** Authenticated query: waits until the session has been restored so the first request already carries a token. */
export function useApi<T = any>(key: unknown[], path: string, enabled = true) {
  const { ready, user } = useAuth();
  return useQuery({ queryKey: key, queryFn: () => api<T>(path), enabled: enabled && ready && !!user });
}

/** Mutation helper: toasts success/failure with the API's safe error message and invalidates related queries. */
export function useAction<V = void>(fn: (v: V) => Promise<unknown>, opts: { success?: string | ((r: any) => string); invalidate?: unknown[][] } = {}) {
  const qc = useQueryClient(); const toast = useToast();
  return useMutation({ mutationFn: fn, onSuccess: (r) => { opts.invalidate?.forEach((k) => qc.invalidateQueries({ queryKey: k })); if (opts.success) toast('success', typeof opts.success === 'string' ? opts.success : opts.success(r)); },
    onError: (e) => toast('error', e instanceof ApiError ? e.message : 'Something went wrong') });
}
