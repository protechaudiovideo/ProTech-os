import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import type { MutationResult, WorkspaceCommandInput } from '@shared/proposals/commands';
import type { Workspace } from '@shared/proposals/schemas';
import { apiFetch, ApiError } from './api';
import { useToast } from '../components/ui/Toast';

export const WORKSPACE_KEY = ['workspace'] as const;

export function useWorkspace() {
  return useQuery({
    queryKey: WORKSPACE_KEY,
    queryFn: ({ signal }) => apiFetch<Workspace>('/api/workspace', { signal }),
    staleTime: 15_000,
    refetchOnWindowFocus: true,
  });
}

/** Returns the loaded workspace (call only inside <RequireWorkspace>). */
export function useWs(): Workspace {
  const { data } = useWorkspace();
  if (!data) throw new Error('Workspace not loaded');
  return data;
}

export interface CommandOptions {
  /** Workspace revision the user reviewed. Defaults to the cached workspace revision. */
  revision?: number;
  requestId?: string;
  /** Suppress the automatic conflict toast (caller handles it). */
  quietConflict?: boolean;
}

/**
 * Sends a shared workspace command. The server is authoritative; the cache is
 * replaced with the server's workspace only after it confirms success.
 */
export function useCommand() {
  const qc = useQueryClient();
  const toast = useToast();
  const mutation = useMutation({
    mutationFn: async ({ command, opts }: { command: WorkspaceCommandInput; opts?: CommandOptions }) => {
      const current = qc.getQueryData<Workspace>(WORKSPACE_KEY);
      const revision = opts?.revision ?? current?.revision ?? 0;
      return apiFetch<MutationResult<Workspace>>('/api/workspace', {
        method: 'POST',
        body: { command, revision, ...(opts?.requestId ? { requestId: opts.requestId } : {}) },
      });
    },
    onSuccess: (res) => {
      qc.setQueryData(WORKSPACE_KEY, res.workspace);
    },
    onError: (err, vars) => {
      if (err instanceof ApiError && err.code === 'revision_conflict' && !vars.opts?.quietConflict) {
        toast.show({
          kind: 'error',
          message: err.message,
          action: { label: 'Reload latest', onClick: () => void qc.invalidateQueries({ queryKey: WORKSPACE_KEY }) },
          timeoutMs: 12_000,
        });
      }
    },
  });
  const run = useCallback(
    (command: WorkspaceCommandInput, opts?: CommandOptions) => mutation.mutateAsync({ command, opts }),
    [mutation],
  );
  return { run, pending: mutation.isPending, error: mutation.error };
}

export function useRefreshWorkspace() {
  const qc = useQueryClient();
  return useCallback(() => qc.invalidateQueries({ queryKey: WORKSPACE_KEY }), [qc]);
}

/** Lookup helpers built from a workspace snapshot. */
export function indexWorkspace(ws: Workspace) {
  const clients = new Map(ws.clients.map((c) => [c.id, c]));
  const opportunities = new Map(ws.opportunities.map((o) => [o.id, o]));
  const quotes = new Map(ws.quotes.map((q) => [q.id, q]));
  const projects = new Map(ws.projects.map((p) => [p.id, p]));
  const projectByQuote = new Map(ws.projects.map((p) => [p.quoteId, p]));
  const projectByOpportunity = new Map(ws.projects.map((p) => [p.opportunityId, p]));
  const clientOfOpportunity = (oppId: string) => {
    const o = opportunities.get(oppId);
    return o ? clients.get(o.clientId) ?? null : null;
  };
  return { clients, opportunities, quotes, projects, projectByQuote, projectByOpportunity, clientOfOpportunity };
}
