# GrokBot cutover

## Current routing

Start with [Access and integrations](https://app.notion.com/p/419ef63881a681edbf26cd8325b98d61) and the [verified handoffs and exceptions](https://app.notion.com/p/438ef63881a681d2b5f8d964d3285dc0). These are the current routing and ownership records. Check them before replacing a connection or changing a routine.

GrokBot uses ProTech OS Operations for standard module actions. Gavin uses ProTech OS Projects for job materials. Never fall back to the standalone Projects connector. Use the [equipment procedure](https://app.notion.com/p/41bef63881a681de90f7f477a5511e0d) for initial imports. Keep the approval and privacy checks for each task.

## Conduit review requests

A `conduit_review_requested` notification asks for a materials review only. Match `project_id` and `version` to a current [conduit review](mcp.md#conduit-calculator) using the authorized connection. Discard stale or missing entries. Work once per revision, including when the same list appears during a purchasing check. Confirm the stock length, supplier item and inventory. Follow [Purchasing](features/purchasing.md) before preparing an order. No approval, purchase, charge, client contact or transfer of responsibility is implied.

## Dedicated connections

Use separate MCP connections to https://os.protechaudiovideo.com/mcp. Keep bearer tokens in the connector secret field.
Never paste a token into a prompt, log or shared document. Issue each restricted connection separately. Use MCP only for these connections.

- `bridge:read` only allows `core_connection_check` and `core_release_notes`. Leave the original connection intact. The signed-in owner of a bridge with Timeclock management can separately enable `dispatch:write` for the three [crew scheduling tools](features/timeclock-dispatch.md). A planning change cannot update a customer appointment, payroll or time entries.
- `operations:read` only allows `projects_readiness_status` (exact project name or ID), `inventory_stock_status` (exact product name) and `protrack_delivery_status` (tracking number). These check stored OS data under the user's module permissions. They cannot refresh carriers, change quantities or read payroll. Missing, ambiguous and unavailable results require review. Never treat them as zero stock or confirmation of delivery.

For OS-native returns, keep draft creation and draft status in ProTech OS. The verified orders and returns handoff retired zero routines. Keep order reconciliation, supplier exceptions and Slack duties with their existing operators. A return draft cannot purchase postage, issue a refund or confirm a vendor action.

## Before retiring a legacy route

1. In demo Integration Health, open Review and compare source records with the import ledger. Skipped duplicates can appear as missing. Separately reconcile live changes, deleted records, files and records without modification times.
2. Verify the actual routine, shared plugins and destination using read-only comparisons. Confirm phone receipt independently of push service acceptance.
3. Move one writer at a time. Keep the old route available for rollback. Check the next scheduled run and the audit trail for missing or duplicate actions. Record the handoff in Notion and notify the bot.
4. Leave legacy services running until all dependencies have been checked. A new MCP connection alone retires no routine.

## Module interface reference

The bridge and lookup connections intentionally expose only their own actions. Check the acting module connection before reporting a missing tool. Several actions require multiple scopes on one token. Use explicit module grants only. Never issue a wildcard administrator token.

- **MCP:** `https://<ProTech OS address>/mcp` with `Authorization: Bearer <token>`.
- **REST mirror** (same tools): `GET /api/agent/tools` lists the tools this token can use;
  `POST /api/agent/tools/<tool name>` with the arguments as JSON runs one.
- **Mission Control** uses the [current question push contract](features/mission-control.md#current-question-push-contract) and the existing restricted API. Use the exact stable question ID and original `issued_at` for edits and acknowledgements. An omission cannot close an item. Verify task versions with `missioncontrol_list_tasks` before edits or explicit completion. A saved answer needs its own delivery check.

## Module tool names

Discover the current tools at the beginning of each run. Follow [automatic refresh](mcp.md#automatic-refresh) on persistent connections. The examples below are illustrative.

Check the current schema and permissions before calling an action. Similar names across old and new services do not establish matching behavior. An asterisk marks examples that change data.

| Module | Tools in ProTech OS |
| --- | --- |
| Core (new) | `core_whoami`, `core_list_modules` |
| Projects | `projects_list_projects`, `projects_get_project`, `projects_list_project_items`, `projects_import_initial_equipment`* for an approved empty list only. |
| Inventory | `inventory_…`: includes `inventory_check_availability`. The voice, product-catalog (alias), SMS and `flush_alerts` tools were removed (cut list A1/A2/A3, Ben, Dec 14 2026). |
| Timeclock | `timeclock_…`: list/approve/reject requests*, time entries*, users*, leave*, payroll and overtime summaries. Payroll and user tools need an Admin user. |
| ProTrack | `protrack_…`: packages*, labels*, photos*, `protrack_scan_email`*, tracking refresh*, private delivery test* |
| CRM (new) | `crm_search_customers`, `crm_get_customer`, `crm_list_leads`, `crm_create_lead`*, `crm_move_lead`*, `crm_list_follow_ups`, `crm_add_follow_up`*, `crm_complete_follow_up`*, `crm_add_note`*, `crm_import_timeline`* |
| Proposals (Fieldline) | `proposals_workspace`, `proposals_catalog`, `proposals_proposal`, `proposals_transcript`, `proposals_create_client`*, `proposals_create_opportunity`*, `proposals_draft_proposal`*, `proposals_edit_proposal`*, `proposals_new_version`*, `proposals_import_transcript`* |
| KGEAR | `kgear_recommend`, `kgear_match` |

The live list for a standard module token: `GET /api/agent/tools` (names, read or write, description, input schema).
