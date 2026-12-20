# GrokBot cutover

## Live pilot

Use separate MCP connections to https://os.protechaudiovideo.com/mcp. Keep bearer tokens in the connector secret field.
Never paste a token into a prompt, log or shared document. Each pilot scope is exclusive. Both reject REST requests.

- `bridge:read` only allows `core_connection_check` and `core_release_notes`. Leave the original connection intact.
- `operations:read` only allows `projects_readiness_status` (exact project name or ID), `inventory_stock_status` (exact product name) and `protrack_delivery_status` (tracking number). These check stored OS data under the user's module permissions. They cannot refresh carriers, change quantities or read payroll. Missing, ambiguous and unavailable results require review. Never treat them as zero stock or confirmation of delivery.

## Before retiring a legacy route

1. In demo Integration Health, open Review and compare source records with the import ledger. Skipped duplicates can appear as missing. Separately reconcile live changes, deleted records, files and records without modification times.
2. Verify the actual routine, shared plugins and destination using read-only comparisons. Confirm phone receipt independently of push service acceptance.
3. Move one writer at a time. Keep the old route available for rollback. Check the next scheduled run and the audit trail for missing or duplicate actions. Record the handoff in Notion and notify the bot.
4. Leave legacy services running until all dependencies have been checked. A new MCP connection alone retires no routine.

## Module interface reference

The following interfaces require separate authorization beyond the pilot. Never give a bot an unrestricted administrator token.

- **MCP:** `https://<ProTech OS address>/mcp` with `Authorization: Bearer <token>`.
- **REST mirror** (same tools): `GET /api/agent/tools` lists the tools this token can use;
  `POST /api/agent/tools/<tool name>` with the arguments as JSON runs one.
- **Mission Control push** (not MCP; same payloads as the Replit app, with the ProTech OS token and the
  `missioncontrol:write` scope): `POST /api/missioncontrol/questions`, `POST /api/missioncontrol/tasks`,
  `POST /api/missioncontrol/questions/answered`.

## Module tool names

Discover the current tools at the beginning of each run. Follow [automatic refresh](mcp.md#automatic-refresh) on persistent connections. The examples below are illustrative.

The old name gets the module in front: Projects' `list_projects` becomes `projects_list_projects`, Inventory's
`search_items` becomes `inventory_search_items`, and so on. Arguments and answers are the same as before. Tools marked
* change data and need the module's `:write` scope.

| Module | Tools in ProTech OS |
| --- | --- |
| Core (new) | `core_whoami`, `core_list_modules` |
| Projects (72) | `projects_…`: every tool the Projects app's MCP server had. Gavin's routines use these. |
| Inventory (61) | `inventory_…`: every tool the Inventory app had except the user tools, plus `inventory_check_availability`. The voice, product-catalog (alias), SMS and `flush_alerts` tools were removed (cut list A1/A2/A3, Ben, Dec 14 2026). |
| Timeclock (32) | `timeclock_…`: list/approve/reject requests*, time entries*, users*, leave*, payroll and overtime summaries. Payroll and user tools need an Admin user. |
| ProTrack | `protrack_…`: packages*, labels*, photos*, `protrack_scan_email`*, tracking refresh*, private delivery test* |
| CRM (new) | `crm_search_customers`, `crm_get_customer`, `crm_list_leads`, `crm_create_lead`*, `crm_move_lead`*, `crm_list_follow_ups`, `crm_add_follow_up`*, `crm_complete_follow_up`*, `crm_add_note`*, `crm_import_timeline`* |
| Proposals (Fieldline) | `proposals_workspace`, `proposals_catalog`, `proposals_proposal`, `proposals_transcript`, `proposals_create_client`*, `proposals_create_opportunity`*, `proposals_draft_proposal`*, `proposals_edit_proposal`*, `proposals_new_version`*, `proposals_import_transcript`* |
| KGEAR | `kgear_recommend`, `kgear_match` |

The live list for a standard module token: `GET /api/agent/tools` (names, read or write, description, input schema).
