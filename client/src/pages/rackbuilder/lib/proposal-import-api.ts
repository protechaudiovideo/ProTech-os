import { customFetch, type ProposalImport, type ProposalImportInputMapping, type ProposalRow } from '@/pages/rackbuilder/api';

export type MappingPreset = { id: string; name: string; mapping: ProposalImportInputMapping };
export type ComparisonDecision = { rowId: string; sourceRowId: string | null };
export type ImportComparison = {
  source: ProposalImport; candidate: ProposalImport; status: 'pending' | 'resolved';
  decisions: ComparisonDecision[] | null; minimums: Record<string, number>;
};

const url = '/api/proposal-mapping-presets';
export const listMappingPresets = () => customFetch<MappingPreset[]>(url);
export const saveMappingPreset = (name: string, mapping: ProposalImportInputMapping, id?: string) =>
  customFetch<MappingPreset>(id ? `${url}/${id}` : url, { method: id ? 'PUT' : 'POST', body: JSON.stringify({ name, mapping }) });
export const deleteMappingPreset = (id: string) => customFetch<void>(`${url}/${id}`, { method: 'DELETE' });
export const startReimport = (sourceId: string, assetId: string, mapping?: ProposalImportInputMapping) =>
  customFetch<ImportComparison>(`/api/proposal-imports/${sourceId}/reimport`, { method: 'POST', body: JSON.stringify({ assetId, ...(mapping ? { mapping } : {}) }) });
export const getComparison = (candidateId: string) => customFetch<ImportComparison | null>(`/api/proposal-imports/${candidateId}/comparison`);
export const resolveReimport = (candidateId: string, decisions: ComparisonDecision[], removedIds: string[],
  rows: Pick<ProposalRow, 'id' | 'manufacturer' | 'model' | 'quantity' | 'location'>[]) =>
  customFetch<ImportComparison>(`/api/proposal-imports/${candidateId}/comparison/resolve`, { method: 'POST', body: JSON.stringify({ decisions, removedIds, rows }) });
export const reopenReimport = (candidateId: string) =>
  customFetch<ImportComparison>(`/api/proposal-imports/${candidateId}/comparison/reopen`, { method: 'POST' });