# Orders and return handoffs

Purchasing → Order ledger reads placed lines directly. Administrators can preview the Orders tab as CSV before importing. Reconcile conflicts at source. Do not force duplicates or infer dates and prices. This is historical evidence only. Record reconciliation discrepancies separately. The spreadsheet remains the fallback while coverage is measured.

Package Track can contribute order evidence using the existing company Gmail scan. Enable only with company mailbox consent and the scanner running. The switch does not connect Gmail or enable a schedule. Check suggestions against actual purchases. Missing or ambiguous messages still need reconciliation.

## Returns

1. In Purchasing or Package Track, start a return from a confirmed line or enter the item manually. Check for an existing request first. Unlinked drafts cannot be reconciled by SKU alone.
2. Purchasing verifies the item and quantity, supplier reference, packed weight in ounces, dimensions in inches, destination and return terms. Check for prepaid labels before pricing shipping. Use the existing supplier path for exceptions requiring a browser.
3. Compare the same carrier, service, address and packed parcel. Administrators can approve a quote. This records approval only. Purchase separately with explicit authorization. Attach the existing PDF or image to print it. A cancellation cannot void postage.
4. Confirm tracking and shipping to create a return package. Verify receipt of the refund, replacement or service before closing. No inventory, credit or vendor action follows automatically.

Optional server configuration is separate per environment.

- Enable EasyPost read-only pricing with EASYPOST_RETURN_QUOTES_ENABLED=true and EASYPOST_API_KEY after verifying the primary shipping address. Check actual matched rates against Pirate Ship before switching providers.
- Only after a coordinated Slack cutover, configure SLACK_SIGNING_SECRET, SLACK_RETURNS_TEAM_ID and SLACK_RETURNS_USERS (JSON map from Slack member ID to active OS user UUID). The signed Events API endpoint is /api/webhooks/return-intake. Only mapped human messages in #returns (C0BGHTE1NNN) with return intent create drafts. Replies and edits share a thread. Images alone need manual review. Do not repoint a shared Slack app or run a competing intake.

## Release checklist

- Assign a distinct reviewed key and scope in server/platform/releases.ts for each ownership change. Specify both remaining and retired work. Keep the existing release history table. Never include secrets, customer details or free-form Slack text in the release message.
- Record expected changes in the private Notion checklist. Run the affected tests and verify demo. Promote the same tree, verify production, then record evidence on the live Integration Health card.
- Publish the current note to the owning Notion SOP and its release log. Either use the Notion connector and record the verified direct page link, or configure NOTION_RELEASE_PAGE_ID and restricted NOTION_RELEASE_TOKEN to append to the dedicated log from the card. Recheck the SOP after appending.
- A verified GrokBot connection can read core_release_notes with core:read and purchasing_order_lookup with purchasing:read through /mcp or /api/agent/tools. Use the latter for lookup and checking linked open drafts only. Neither tool can write. Never treat a missing match as permission to act.
- For push delivery, verify the recipient first. Use GROK_RELEASE_NOTICES_ENABLED=true only on an already approved webhook with outbound, bot delivery and exact destination pilot controls. Do not unlock unrelated queued work. Otherwise use a verified private delivery path and record evidence. After an uncertain attempt check the destination before any manual action.
- Verify acknowledgement separately. Confirm the specific old step has stopped before enabling a replacement. Retain reconciliation and provider exceptions. For rollback, pause the affected intake, reconcile in-flight drafts and document the owner before resuming the old step. No bulk replay.

## GrokBot bridge for verified releases

The dedicated ProTech OS bridge routine in Grok · CEO is separate from the legacy operational webhook. Use the production-only GROK_PROBE_URL and GROK_PROBE_KEY secrets for this routine. When either is set, reviewed release notices cannot fall back to the operational channel. Do not enable general outbound delivery to test the bridge.

Create exactly one active token with only the GrokBot bridge permission (bridge:read). Configure the remote HTTPS connector at https://os.protechaudiovideo.com/mcp with the bearer token in its secure Authorization header. This credential has access only to core_connection_check and core_release_notes via MCP. It has no order lookup or regular API access.

In Integration Health, expand GrokBot handoff and run Test connection. The receiver must return the one-time check through MCP within ten minutes. A successful HTTP delivery alone is incomplete. Refresh the card after confirmation. Recheck after a key, token or endpoint change. To pause, revoke the dedicated token.

For a documented release, Send to GrokBot sends only the release ID and event type. The routine reads the verified note through MCP. Confirm the matching private reply before recording acknowledgement. No release event authorizes changing an old schedule.
