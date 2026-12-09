// The Sign app's generated API hooks, reimplemented with the same names and call shapes so the
// ported pages stay unchanged. They call the ProTech OS Sign endpoints.
import { useMutation, useQuery, type UseMutationOptions, type UseQueryOptions } from '@tanstack/react-query';
import { api } from '@/lib/api';
import type {
  ActionResult, AuditEvent, Contact, ContactInput, Dashboard, DeclineInput, Document, DocumentActionInput, DraftInput, Settings, SettingsInput,
  SigningInput, SigningSession, Template, TemplateInput,
} from './types';

export * from './types';

type Q<T> = { query?: Partial<UseQueryOptions<T, Error>> };
type M<V, T> = { mutation?: Partial<UseMutationOptions<T, Error, V>> };

const S = '/api/sign';
const P = '/api/public/sign';

export const getHealthCheckQueryKey = () => ['/api/health'] as const;
export const getGetDashboardQueryKey = () => [`${S}/dashboard`] as const;
export const getListDocumentsQueryKey = () => [`${S}/documents`] as const;
export const getGetDocumentQueryKey = (id: string) => [`${S}/documents/${id}`] as const;
export const getGetDocumentAuditQueryKey = (id: string) => [`${S}/documents/${id}/audit`] as const;
export const getListContactsQueryKey = () => [`${S}/contacts`] as const;
export const getListTemplatesQueryKey = () => [`${S}/templates`] as const;
export const getGetSettingsQueryKey = () => [`${S}/settings`] as const;
export const getGetSigningQueryKey = (token: string) => [`${P}/${token}`] as const;

function q<T>(key: readonly unknown[], url: string, o?: Q<T>) {
  return useQuery<T, Error>({ ...o?.query, queryKey: o?.query?.queryKey ?? key, queryFn: () => api<T>('GET', url) });
}
function m<V, T>(fn: (v: V) => Promise<T>, o?: M<V, T>) {
  return useMutation<T, Error, V>({ ...o?.mutation, mutationFn: fn });
}

export const useHealthCheck = (o?: Q<{ status: string }>) => q(getHealthCheckQueryKey(), '/api/health', { query: { ...o?.query, select: undefined } } as Q<{ status: string }>);
export const useGetDashboard = (o?: Q<Dashboard>) => q(getGetDashboardQueryKey(), `${S}/dashboard`, o);
export const useListDocuments = (o?: Q<Document[]>) => q(getListDocumentsQueryKey(), `${S}/documents`, o);
export const useGetDocument = (id: string, o?: Q<Document>) => q(getGetDocumentQueryKey(id), `${S}/documents/${id}`, o);
export const useGetDocumentAudit = (id: string, o?: Q<AuditEvent[]>) => q(getGetDocumentAuditQueryKey(id), `${S}/documents/${id}/audit`, o);
export const useListContacts = (o?: Q<Contact[]>) => q(getListContactsQueryKey(), `${S}/contacts`, o);
export const useListTemplates = (o?: Q<Template[]>) => q(getListTemplatesQueryKey(), `${S}/templates`, o);
export const useGetSettings = (o?: Q<Settings>) => q(getGetSettingsQueryKey(), `${S}/settings`, o);
export const useGetSigning = (token: string, o?: Q<SigningSession>) => q(getGetSigningQueryKey(token), `${P}/${token}`, o);

export type UploadTicket = { uploadId: string; mode: 'blob'; pathname: string; clientToken: string } | { uploadId: string; mode: 'server'; url: string };
export const useRequestUploadUrl = (o?: M<{ data: { name: string; size: number; contentType: string } }, UploadTicket>) => m((v) => api<UploadTicket>('POST', `${S}/uploads`, v.data), o);
export const useCreateDocument = (o?: M<{ data: { uploadId: string; title: string } }, Document>) => m((v) => api<Document>('POST', `${S}/documents`, v.data), o);
export const useSaveDocument = (o?: M<{ id: string; data: DraftInput }, Document>) => m((v) => api<Document>('PUT', `${S}/documents/${v.id}`, v.data), o);
export const useDeleteDocument = (o?: M<{ id: string }, void>) => m((v) => api<void>('DELETE', `${S}/documents/${v.id}`), o);
export const useDocumentAction = (o?: M<{ id: string; data: DocumentActionInput }, ActionResult>) => m((v) => api<ActionResult>('POST', `${S}/documents/${v.id}/actions`, v.data), o);
export const useSaveContact = (o?: M<{ data: ContactInput }, Contact>) => m((v) => api<Contact>('POST', `${S}/contacts`, v.data), o);
export const useDeleteContact = (o?: M<{ id: string }, void>) => m((v) => api<void>('DELETE', `${S}/contacts/${v.id}`), o);
export const useCreateTemplate = (o?: M<{ data: TemplateInput }, Template>) => m((v) => api<Template>('POST', `${S}/templates`, v.data), o);
export const useUseTemplate = (o?: M<{ id: string }, Document>) => m((v) => api<Document>('POST', `${S}/templates/${v.id}/use`, {}), o);
export const useDeleteTemplate = (o?: M<{ id: string }, void>) => m((v) => api<void>('DELETE', `${S}/templates/${v.id}`), o);
export const useSaveSettings = (o?: M<{ data: SettingsInput }, Settings>) => m((v) => api<Settings>('PUT', `${S}/settings`, v.data), o);
export const useFinishSigning = (o?: M<{ token: string; data: SigningInput }, ActionResult>) => m((v) => api<ActionResult>('POST', `${P}/${v.token}`, v.data), o);
export const useDeclineSigning = (o?: M<{ token: string; data: DeclineInput }, ActionResult>) => m((v) => api<ActionResult>('POST', `${P}/${v.token}/decline`, v.data), o);
export const useRequestSigningCode = (o?: M<{ token: string }, ActionResult>) => m((v) => api<ActionResult>('POST', `${P}/${v.token}/verification`, {}), o);
