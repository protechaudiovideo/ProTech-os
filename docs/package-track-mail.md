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
