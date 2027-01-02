import { ApiError, post } from '@/lib/api';
import type { ChatAction, Post, SearchInput } from '@shared/messages';
import { dismissMessageAlerts } from './dismiss';

export const search = (q: SearchInput) => post<Post[]>('/api/messages/search', q);

export async function act(a: ChatAction, me?: string): Promise<{id:string}> {
  const res = await fetch('/api/messages/action', {
    method:'POST', credentials:'same-origin',
    headers:{'Content-Type':'application/json', ...(me ? {'X-Message-User':me} : {})},
    body:JSON.stringify(a),
  });
  const result = await res.json();
  if (!res.ok) throw new ApiError(res.status, result.error || 'Could not save changes.', result.code);
  if (a.action === 'read') void dismissMessageAlerts(a.roomId, a.seq);
  window.dispatchEvent(new Event('protech:messages-change'));
  return result;
}
