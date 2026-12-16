# Switching GrokBot (and Gavin) to ProTech OS

For go-live (plan §5, "GrokBot"). Today each Replit app has its own bot access. In ProTech OS there is **one
address and one token per bot**, and the old tools keep their names with the module in front.

## 1. Make the bot's token (**you only**, Admin login)

Admin → Bot tokens → New token. Pick the ProTech OS **user** the bot acts as, then the scopes. The user's role caps
what the token can do.

- GrokBot: make it act as an **Admin** user. Timeclock's payroll/user tools and Mission Control need Admin access
  (D-30, D-34).
- Scopes: `core:read` plus `<module>:read` / `<module>:write` for each module it uses. The list below shows which tools
  need write.
- The token is shown once. Give it to the bot as a secret, never in chat.

## 2. Where the bot connects

- **MCP:** `https://<ProTech OS address>/mcp` with `Authorization: Bearer <token>`.
- **REST mirror** (same tools): `GET /api/agent/tools` lists the tools this token can use;
  `POST /api/agent/tools/<tool name>` with the arguments as JSON runs one.
- **Mission Control push** (not MCP; same payloads as the Replit app, with the ProTech OS token and the
  `missioncontrol:write` scope): `POST /api/missioncontrol/questions`, `POST /api/missioncontrol/tasks`,
  `POST /api/missioncontrol/questions/answered`.

## 3. Tool names: old → new

The old name gets the module in front: Projects' `list_projects` becomes `projects_list_projects`, Inventory's
`search_items` becomes `inventory_search_items`, and so on. Arguments and answers are the same as before. Tools marked
* change data and need the module's `:write` scope.

| Module | Tools in ProTech OS |
| --- | --- |
| Core (new) | `core_whoami`, `core_list_modules` |
| Projects (72) | `projects_…`: every tool the Projects app's MCP server had. Gavin's routines use these. |
| Inventory (61) | `inventory_…`: every tool the Inventory app had except the user tools, plus `inventory_check_availability`. The voice, product-catalog (alias), SMS and `flush_alerts` tools were removed (cut list A1/A2/A3, Ben, Dec 14 2026). |
| Timeclock (32) | `timeclock_…`: list/approve/reject requests*, time entries*, users*, leave*, payroll and overtime summaries. Payroll and user tools need an Admin user. |
| ProTrack (31) | `protrack_…`: packages*, labels*, photos*, `protrack_scan_email`*, tracking refresh* |
| CRM (new) | `crm_search_customers`, `crm_get_customer`, `crm_list_leads`, `crm_create_lead`*, `crm_move_lead`*, `crm_list_follow_ups`, `crm_add_follow_up`*, `crm_complete_follow_up`*, `crm_add_note`*, `crm_import_timeline`* |
| Proposals (Fieldline) | `proposals_workspace`, `proposals_catalog`, `proposals_proposal`, `proposals_transcript`, `proposals_create_client`*, `proposals_create_opportunity`*, `proposals_draft_proposal`*, `proposals_edit_proposal`*, `proposals_new_version`*, `proposals_import_transcript`* |
| KGEAR | `kgear_recommend`, `kgear_match` |

The live list for any token: `GET /api/agent/tools` (names, read or write, description, input schema).

## 4. What changes for the bots

- **Addresses:** replace each Replit app's MCP address and key with the one ProTech OS address and token above.
- **Mission Control:** the old `MC_PUSH_KEY` is gone; use the token. Answers come back to Grok through the same
  webhook (`GROK_WEBHOOK_URL` / `GROK_WEBHOOK_KEY`, attention item 20).
- **Slack:** the apps' Slack posts are now ProTech OS notifications, so bots that read those Slack channels should read
  ProTech OS instead (customer timeline, notifications, or the tools above).
- **Every write is in the audit log** under the bot's token name.
- **Revoking:** Admin → Bot tokens → Revoke stops a bot at once.
