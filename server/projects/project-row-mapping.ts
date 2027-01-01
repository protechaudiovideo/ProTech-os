import { sql } from 'drizzle-orm';
import { COUNTED_ITEM_SQL } from '@shared/projects/item-visibility';
import { equipmentScope, namedScope, projectDisplayName } from '@shared/project-display';

// Reuse the existing item join. The arrays stay on the server, only the display label is returned.
const included = sql`i.id is not null and ${sql.raw(COUNTED_ITEM_SQL)} and coalesce(i.item_name,'') not like '[Add %'`;
export const projectScopeColumns = sql`
  array_agg(distinct concat_ws(' ', i.system, i."group")) filter (where ${included}) as scope_systems,
  array_agg(distinct concat_ws(' ', i.category, left(i.item_name, 160))) filter (where ${included}) as scope_items`;

export function mappedProjectName(row: {
  name?: string | null; client_name?: string | null; project_date?: string | null; created_at?: Date | string | null;
  linked_client?: { display?: string | null; company?: string | null; jobName?: string | null } | null;
  scope_systems?: string[] | null; scope_items?: string[] | null;
}) {
  const project = { name: row.name ?? '', clientName: row.client_name, displayClientName: row.linked_client?.display,
    commercialName: row.linked_client?.company, projectDate: row.project_date, createdAt: row.created_at };
  return namedScope(project) || namedScope({ ...project, name: row.linked_client?.jobName ?? '' })
    || equipmentScope(row.scope_systems ?? [], row.scope_items ?? []) || projectDisplayName(project);
}

/**
 * Hand-written mapping from raw `projects` rows (snake_case, from `SELECT p.*`)
 * to API objects. New project columns must be added here or the API drops them.
 *
 * The list mapping deliberately omits WiFi names and passwords: project lists
 * (dashboard, reports, MCP list_projects) only expose wifiChangeRequested.
 */
function baseProject(row: any) {
  return {
    id: row.id,
    name: row.name,
    displayProjectName: mappedProjectName(row),
    projectDate: row.project_date,
    notes: row.notes,
    scopeOfWork: row.scope_of_work,
    clientName: row.client_name,
    siteAddress: row.site_address,
    clientPhone: row.client_phone,
    clientEmail: row.client_email,
    companyCamUrl: row.company_cam_url ?? null,
    calendarLastSyncAt: row.calendar_last_sync_at,
    status: row.status,
    createdById: row.created_by_id,
    dtoolsProjectId: row.dtools_project_id,
    dtoolsProjectNumber: row.dtools_project_number,
    dtoolsLastSyncAt: row.dtools_last_sync_at,
    coreProjectId: row.core_project_id ?? null,
    historyOfId: row.history_of_id ?? null,
    historyJobId: row.history_job_id ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Project list rows: no WiFi names or passwords, only the change flag. */
export function mapProjectListRow(row: any) {
  const client = row.linked_client;
  const commercial = client?.kind === "commercial";
  const company = commercial ? client.company?.trim() || client.display?.trim() : null;
  const contact = client?.contact?.trim();
  const displayClientName = (commercial && contact !== "(no name)" && contact)
    || client?.display?.trim() || client?.person?.trim() || row.client_name?.trim() || null;
  return {
    ...baseProject(row),
    displayClientName,
    displaySiteAddress: client?.address?.trim() || null,
    commercialName: company || null,
    wifiChangeRequested: row.wifi_change_requested === true,
  };
}

/** Single project: all WiFi Details fields. */
export function mapProjectDetailRow(row: any) {
  return {
    ...baseProject(row),
    wifiCurrentName: row.wifi_current_name ?? null,
    wifiCurrentPassword: row.wifi_current_password ?? null,
    wifiChangeRequested: row.wifi_change_requested === true,
    wifiNewName: row.wifi_new_name ?? null,
    wifiNewPassword: row.wifi_new_password ?? null,
  };
}
