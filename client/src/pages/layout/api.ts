// Layout (D-49; docs/features/layout.md): types and small helpers for the /api/layout routes.
import { useAuth } from '@/hooks/use-auth';
import { atLeast, type AccessLevel } from '@shared/modules';
export type { LayoutHome, LayoutJob, PlanSummary, PlanView, PlanFileInfo, LayoutUploadPlan } from '@shared/layout/types';

export const API = '/api/layout';
export const LAYOUT_BASE = '/layout';

/** Layout level from the ProTech OS role: view (open read-only, export), edit (draw, upload), manage (delete plans). */
export function useLayoutAccess() {
  const { user } = useAuth();
  const level = (user?.access.layout ?? 'none') as AccessLevel;
  return { level, canEdit: atLeast(level, 'edit'), canManage: atLeast(level, 'manage'), userName: user?.name ?? '' };
}

export const shortDate = (iso: string) => {
  const d = new Date(iso);
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return `Today ${d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
  return d.toLocaleDateString([], { month: 'short', day: 'numeric', ...(d.getFullYear() !== today.getFullYear() ? { year: 'numeric' } : {}) });
};

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export const fileUrl = (planId: string, fileId: string) => `${API}/plans/${planId}/files/${fileId}/content`;

export function newId() {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-'[b & 63]).join('').slice(0, 10);
}
