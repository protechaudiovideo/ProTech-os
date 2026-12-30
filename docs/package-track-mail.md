# Package Track mail

ProTech OS keeps one read-only Gmail connection per scanning account. The job checks for due work each minute. The mailbox interval controls how often it runs. This supersedes the Replit snapshot in TRK-064 through TRK-066 for the OS.

## How mail becomes a package

- Search 30 days of shipping subjects, phrases, and vendor sources across folders. Include archived and auto-filed Trash mail. Disregard Spam, Sent and Drafts. Follow Gmail result pages and deduplicate IDs per mailbox.
- Process up to 80 queued messages per run. Record results after package reconciliation, retry read errors up to three attempts and leave unresolved cases in Needs tracking. Email bodies, signed vendor URLs and portal credentials stay out of the work list.
- Read numbers in recognized carrier links, including encoded destinations, without visiting the URLs. A generic carrier status requires a matching sender, a passing Gmail DMARC result, one unambiguous tracking number and an affirmative subject. Vendor-specific parsers still handle Amazon and B&H. Suppress automated package notices from messages more than 24 hours old during catch-up.
- UniFi order references group notices for review. Direct tracking can create a package. A store-only link requires the mailbox owner to open the email and sign in at the store. The retired UniFi login and cookie automation remain off.
- Amazon order numbers can cover several shipments. A distinct shipment reference under the same order goes to review to avoid changing the wrong parcel. The app stores a fingerprint of the reference.

## Handling exceptions

The mailbox owner with Package Track management access can open Needs tracking, check the original email and link a saved incoming package by its real number. Add an absent package first. Dismiss only irrelevant notices. Linking and dismissing affect the review record, leaving the original message and package status intact.

A completed Gmail batch does not establish that every carrier reported a status. Only actual responses count as carrier refreshes. Verify the most recent real delivery in Notifications before transferring ownership of legacy routines. This release does not change GrokBot ownership, enter staff credentials, purchase tracking, or retire any legacy service.

## Amazon Business shipments

1. Wait for the Amazon Business entity and Amazon Business Analytics role on the approved private profile. Sellers and Vendors cannot substitute for this buyer entity. Follow [Amazon's registration guide](https://docs.business.amazon.com/docs/create-app-client). Do not request order placement.
2. Register the production client with the exact redirect URI `https://os.protechaudiovideo.com/api/admin/health/amazon/callback`. Set the portal application ID as `AMAZON_BUSINESS_APP_ID` and the Login with Amazon credentials as `AMAZON_BUSINESS_CLIENT_ID` and `AMAZON_BUSINESS_CLIENT_SECRET` in Production. Keep production credentials out of preview. The configured HTTPS `APP_URL` determines the callback origin.
3. In Settings → Integration Health → Amazon Business reports, select **Connect Amazon Business** from the company administrator's session. Confirm the company buyer account and Analytics permissions before authorizing. [Amazon requires administrator access across the relevant legal entities](https://docs.business.amazon.com/docs/step-1-authorize-your-amazon-business-api-apps). The server exchanges the code, tests the refresh grant and reads both reports before saving the encrypted token. The callback never displays credentials.
4. **Verify reports** reads both US [shipment reports](https://docs.business.amazon.com/docs/reporting-api-overview) for orders placed over the past 14 days. Verification updates diagnostics only. A zero count means the requests worked but cannot prove package coverage. Only the company mailbox scan imports report matches. Other mailboxes and GrokBot keep their own behavior.
5. Compare actual package IDs and tracking numbers with the source orders and GrokBot, including split deliveries, missing tracking numbers and orders older than the report window. Review unresolved mail and duplicate alerts. Confirm a real delivery and its notification. A shipment-level delivery status alone cannot prove each parcel arrived. Keep GrokBot running until coverage is independently confirmed.

## Receiving and Returns

Use Package Track → Returns for shipping requests, vendor returns, label handoffs, refunds and outbound tracking. Old Purchasing return links redirect there. Purchasing permissions still govern order evidence, costs and refund actions. Linked records share their existing IDs. A label date alone does not establish drop-off, and an original delivery does not confirm a return was delivered to the vendor.

The review panel separates mail and alerts by direction and counts only parcels with item names. Open the package details or the source mail for identifiers. A return notice never creates an incoming parcel. Link it to an existing return. A freight quote does not create a review. The December 17 cleanup acknowledged only the previously observed conditions on three parcels and retained the two recent UniFi orders. No ongoing purge runs.

Incoming parcels display NextFab by default. The scanner recognizes 1800 N American Avenue or Street, matches shipping destinations to client properties or active project sites, and accepts explicit home wording or an optional private street line in PROTRACK_BEN_HOME_ADDRESS. The scanner and purchase order reconciliation fill blank destinations. They preserve explicit operator and GrokBot corrections.

When processing a package stored at NextFab, choose **NextFab**. Package Track keeps the existing storage key `locker` for compatibility with imported records and automated updates.

The original 118 ProTrack gallery records came across separately from their files. For a missing image, the authenticated photo route verifies the existing record and the original file against the December 17 snapshot before saving a private copy. The manifest contains hashes and sizes only. Keep the legacy host available until all files have been verified in private storage.

## Package actions

The separate trash button opens three choices. Archive hides a package and its tracking alerts for this visit. Reloading Package Track or choosing Sync brings it back. Background polling keeps it hidden. Order canceled records a cancellation in Package Track without contacting the vendor. Restore is available on the canceled package.

Delete removes the shared tracking record permanently. Starting with this release, Package Track retains matching keys for deleted shipments to prevent re-imports. It uses normalized tracking numbers and, where available, Amazon shipment and box identifiers. When only an Amazon order number is available at deletion, the block applies to that order’s incoming packages. An unidentified message cannot always be matched. Purchase, refund and vendor records stay intact.

## Verifying the December gallery before retiring ProTrack

An administrator with Package Track management access and an explicit `protrack:write` token can call `protrack_verify_gallery`. Start with `{}` and pass each returned `nextOffset` as `offset` until it is null. Each batch checks up to eight original slots, including both assigned and unassigned records. Preview reads private storage only and logs the check. It does not contact Replit. Each verified original matches its pinned length and SHA-256 digest.

Only on an explicit repair request, repeat the affected batch with `repair: true` or use a failed offset and `limit: 1`. This can restore a missing file still linked in OS. It never overwrites an existing file or recreates a record. Recovered files count toward verified only after reading them back from private storage. Keep the old host available if any slot is missing, mismatched, unavailable or no longer referenced. Investigate those slots individually. After repairs, repeat a complete preview and count all 118 originals once. This verifies files only. The scheduled order reconciliation and receipt of a real delivery alert are separate checks.
