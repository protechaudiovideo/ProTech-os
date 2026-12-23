# Sales inquiries

Open **Pipeline → All inquiries** or the review count beside the source status. CRM editors can log an inbound message, find earlier messages by channel, inspect the original and review uncertain matches. Technicians and display devices cannot open the inbox. Use the timestamp and original submission, message, call or text ID to compare each entry with its source.

A matching lead can have multiple original requests. An open ticket, active project and sales callback are different destinations. Use **Check first** when logging a message if a person should decide. Reviewers can search for another contact, choose the right property and job, start separate work, route to Service with service editing rights or record why a message was unrelated. A reviewed message stays in history. Intake never passes on a lead or sends a reply.

## Source setup

Every source starts off. Each environment keeps its own switches. A signed-in administrator opens **Pipeline → sources connected** and selects **Set up** for one source at a time. Enabling or resuming starts with future deliveries. Pausing leaves saved records in place.

- **Website forms** uses the administrator's own active Package Track connection to the company Gmail account. It verifies the Google mailbox, sender, recipient and Gmail authentication, then reads the known Wix consultation notification formats. A format or authentication failure goes to review with a link to Gmail and no copied message body.
- **Sales email** requires the exact name of one dedicated custom Gmail label on the same account. Keep unrelated mail out of that label. Inbox, Sent and other system labels are ineligible. A renamed, removed or recreated label requires confirmation. Blank, ambiguous and unverified messages go to review. Staff can inspect original messages in Gmail using their own access.
- **Missed calls** and **Incoming texts** require the active, private JustCall webhook in Integrations. Choose the business line explicitly for each source. JustCall must deliver the relevant [call events](https://developer.justcall.io/docs/call-events) or [SMS events](https://developer.justcall.io/docs/sms-events) to that address. Ignore outgoing texts, deleted texts, standard opt-out and appointment replies. Existing timeline imports and opt-out lists stay independent.

The administrator can select **Preview recent mail** without enabling a source. This read-only sample covers up to ten matching messages in the past 30 days. It returns receipt times, original Gmail links and local outcomes. A partial preview needs comparison with the rest of the mailbox. It does not change inquiries, source settings or Gmail. The connector uses [profile](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users/getProfile), [labels](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.labels/list) and [message reads](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/list). It never fetches attachment contents for intake.

## How to check coverage

1. Check each source's last success and latest verified inquiry. Treat Off, Unverified, Overdue and Check source as gaps. A healthy worker can check an empty mailbox. The source stays unverified until a verifiable request arrives.
2. Compare the original submissions, dedicated sales label and selected line's missed calls, voicemails and texts with All inquiries for the same period. Include reviewed, service and active-project entries. Check every original ID, timestamp and destination. A manual record never proves a connector is working.
3. Inspect Needs review. Contact email and phone must agree. Similar names and addresses are suggestions. A property mismatch, competing job or unclear request requires a decision. If the record changed during review, refresh and check the choices again.
4. Check the sales call list. A new prospect should have a single lead per job. Repeated deliveries should open the same record, and additional channels about that job should appear together. Existing clients keep their history. Leave a missing estimate unknown.
5. Check the original inbox or call log directly whenever a source is unavailable. Fix the underlying authorization, label, webhook or schedule, then verify the next new delivery. Re-enabling does not backfill a paused period.

Package Track's leased worker checks opted-in Gmail sources at most once every five minutes during normal operation. Failed or partial scans retain the last complete checkpoint. New searches overlap by one hour for Wix indexing and seven days for sales labels, bounded by activation. Gmail checks become overdue after 30 minutes. A JustCall source without a verified delivery for seven days is overdue and requires comparison with the provider log.
