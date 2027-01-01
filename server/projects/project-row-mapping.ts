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
