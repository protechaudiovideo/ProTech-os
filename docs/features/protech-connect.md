# ProTech Connect

Use **Start working session** on the job or its **Kickoff** tab from a computer. If there is already a session, open **Working sessions** first. Check the installation address, job and revision before choosing anyone. Access is limited to invited staff. On a phone, **Session recaps** gives access to permitted history. Meeting and drawing controls require a computer.

## Ben and Mike

1. **Ben** selects Mike, the purpose, the proposal and any relevant plans. Use a new Zoom room or paste the original participant link for a unique room you host. For a scheduled invitation, include the exact Google Calendar event instance ID. Connect reads the selected calendars. It sends no calendar invites or staff messages.
2. **Mike** opens the same job and session or signs in from the copied ProTech link. Each person chooses **Join**, opens Zoom desktop, uses computer audio once and confirms **I joined Zoom**. Sign in to Zoom as the host on the host computer. The link gives nobody additional privileges. Live access expires 24 hours after creation. History still requires current membership and job access.
3. **Both** start with **No recording** unless everyone wants one agreed copy. Follow the recording steps below before admitting a bot. Turning off cameras can still leave the screen visible in a recording.
4. **For one shared desktop**, close unrelated windows and sensitive applications. Share a clean work window as a limited test user. The viewer requests control in Zoom. The presenter checks the person's name and grants control for this turn only. Keep automatic acceptance and clipboard sharing off. Never grant a bot control. Try scrolling, typing, switching a tab and annotating. Check whether drawing interrupts input. Use **Stop remote control** or **Stop share**, verify the viewer can no longer control the computer and swap presenters. Verify again after reconnecting. End the call if control cannot be revoked. Stop before entering credentials or approving anything.
5. **For different views**, each person opens **Review together**. Ben can read the proposal while Mike pans upstairs. **Show** offers the exact view. **Follow** tracks the presenter. Panning breaks Follow. **Explore** returns to your prior view. Each person can draw and undo their own lines. An editor chooses **Save review copy** before closing to preserve the selected sheet and marks with the revision and author. Other working marks are temporary. A new revision needs a new session. Each person's source permissions still apply.
6. **Ben** stops control, sharing and recording, then ends the meeting for everyone. If already closed in Zoom, choose **Already ended in Zoom** after checking it. A status in ProTech OS cannot prove control was revoked. **Open recap** checks Fireflies access again. The owner can select **Request review** and **Add to Inbox** once per action. The reminder opens the private suggestion under **Why?**. Marking it reviewed only closes the reminder.
7. **Mike** records the discussion and accepts the reviewed package separately in [Kickoff](job-kickoff.md). A recap, drawing or reminder never revises an approved plan, orders equipment or signs off a handoff.

## Recording a session

- Confirm who is present, what is captured, the processor, recipients and retention for each copy. Check Fireflies sharing and email recipients separately. Keep auto-join off, the waiting room on and everyone else out. Use voices only when the account has been verified to exclude visuals. For private visuals, leave recording off if in doubt.
- Each person chooses **I agree** for the same scope and recorder or **Decline**. Declining leaves the call available without recording. In a new room the host checks the roster and chooses **Invite Fireflies**. For an existing invitation check the original recorder in Zoom. Admit exactly one verified bot after agreement. A request or arrival alone does not establish capture. Check the active indicator before **Confirm recording**.
- If anyone withdraws, an unexpected person joins or two recorders appear, stop every recorder immediately in Zoom and remove the bot. Confirm **All recorders are off**. Connect can request a Fireflies pause. The host verifies the result. Keep going unrecorded. Start a new session for a changed roster, scope, recorder or retention period.
- Share one view for recording. Check both voices, camera framing when agreed, readable model and quantity, and visible marks in playback. If a visual is missing, save a private review copy. Use a fresh consent round before any Zoom computer or eligible cloud recording. The host handles those recordings in Zoom. A local file alone does not provide shared playback. There is no automatic upload or second recorder.

## When something fails

Open **Working sessions** on the exact job and select the affected entry. Check **Call**, **Capture** and **Recap** separately.

| What you see | What to do |
| --- | --- |
| Start unavailable | Check job matching, staff access, Zoom setup and protected storage. Verify the host and original invitation. Personal, reused and recurring rooms, arbitrary URLs and host start links are ineligible. |
| Check room or uncertain close | Use **Check Zoom room** and inspect Zoom before starting another. Confirm a manual end only after checking the actual meeting. Cancelling an attached invitation only closes its ProTech session. |
| Fireflies requested or unconfirmed | Check the waiting room, encryption policy and **Check Fireflies**. Keep safeguards in place. Continue without recording if blocked. |
| Processing, review required or unavailable | Host opens **Review link**. Check the Fireflies owner, time, room, participants, property and exact occurrence. Use **Retry verification** for known IDs or **Attach recap** for a missing result using the authorized Fireflies meeting ID. Uncertain events stay private even when no job can be identified. |
| Wrong job or source removed | Use **Correct link** from the right session or **Detach recap**. Give the reason. A correction requires owner access on both records. Conflicting source evidence blocks linking. Check each provider's permissions separately. Detaching clears the OS content and reminder links while preserving an audit record. |
| Playback missing | Check source privacy, participant access, retention, sharing and service availability. Only eligible authenticated Fireflies pages open. Do not forward provider links. |

## Operator setup

The pilot defaults to off. Apply the Connect migration through the regular release. Use production secrets only in the production environment. Ben decides recording scope, access and retention. No changes to existing provider accounts are required to run the isolated tests.

| Setting | Requirement |
| --- | --- |
| `CONNECT_ALLOWED_EMAILS` and `CONNECT_HOST_EMAILS` | Comma-separated staff sign-ins. Use Ben and Mike for the first list and only the designated admin host for the second. The host must be on both lists and match the Zoom and Fireflies owner. Active CRM access and individual Layout and Proposals permissions apply. |
| `PROTECH_OWNER_USER_ID` | Existing owner selection for private Inbox requests when multiple admins exist. |
| `DATA_ENCRYPTION_KEY` | Existing application sealing key. Keep it stable for room credentials and private recaps. |
| `ZOOM_ACCOUNT_ID`, `ZOOM_CLIENT_ID` and `ZOOM_CLIENT_SECRET` | Internal server-to-server OAuth. Limit meeting access to create, get, list for recovery, update status for end, and delete for cancellation. Restrict the app to the pilot host where possible. |
| `OUTBOUND_ENABLED` | Existing production outbound gate must permit provider writes. Never change the company-wide gate for a test. Preview and development cannot use live Connect providers. |
| `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` | For existing calendar invitations use the [shared read-only Google Calendar connection](integrations.md#shared-google-calendar) and the selected work calendar. |
| `FIREFLIES_API_KEY` and `FIREFLIES_WEBHOOK_SECRET` | Use the existing sealed integration or server environment, with Fireflies enabled. Sign V2 `meeting.summarized` deliveries to `/api/webhooks/fireflies`. Optional `meeting.bot_joined` supplies only arrival status. Leave edit resends off. Use participant-restricted access without extra shares and verify email delivery independently. Owner-only privacy blocks Mike. |
| `CONNECT_RETENTION_DAYS` | Set the approved whole number of days from 1 to 3650 before permitting recording. No default. Align external copies separately. |
| `CONNECT_PRIVATE_ROUTING` and `CONNECT_AUDIO_VERIFIED` | Enable private routing for Fireflies requests and automatic matching. Enable voices-only only after verifying the actual account excludes visuals. |
| `CONNECT_ENABLED` | Enable only for the approved pilot after checking prerequisites. [Agent setup status](../mcp.md#protech-connect) exposes configuration flags to a scoped admin host. It provides no meeting, playback or control actions. |

For Zoom use `meeting:write:meeting:admin`, `meeting:read:meeting:admin`, `meeting:read:list_meetings:admin`, `meeting:update:status:admin` and `meeting:delete:meeting:admin`. Confirm the account grants these operations before live use. See [Zoom authorization](https://developers.zoom.us/docs/internal-apps/s2s-oauth/), [meeting operations](https://developers.zoom.us/docs/api/meetings/), [Fireflies metadata](https://docs.fireflies.ai/schema/transcript) and [signed event delivery](https://docs.fireflies.ai/graphql-api/webhooks-v2).

## Disable and recover

1. Pause new sessions by setting `CONNECT_ENABLED` to `false` and redeploying. Keep the staff list, keys, signed receiver and private routing protections in place. Verify no create, join, live drawing or recorder invitation is available. Preserve authorized access to saved reviews and recaps.
2. Stop all control, sharing and capture in Zoom, end active calls for everyone and verify closure there. Confirm the result on each job. Removing a staff member in ProTech OS cannot revoke Zoom access or remove a Fireflies share.
3. Check delayed signed results. During shutdown matched summaries wait for private review. Unrelated client meetings continue through regular intake. Keep the tables and routing checks even after the pilot. When reopened, retry pending results on the correct session. Never replay a private recording into CRM.
4. Expired recaps are denied immediately and cleaned up with review pointers. Closing removes live marks and the encrypted join detail. Scheduled cleanup covers abandoned sessions. Saved review copies and limited audit records are separate. Verify deletion independently in Fireflies, Zoom, local files and any exports.

## Verification before wider use

Use dedicated, disposable loopback PostgreSQL databases ending in `_test` and `_e2e`. The test runners reset them. Run `npm run check`, `npm run build`, `npm test -- tests/server/connect-*.test.ts tests/server/fireflies-v2.test.ts tests/server/integrations.test.ts` and `CONNECT_TEST_PROVIDERS=1 npm run test:e2e -- tests/e2e/connect.spec.ts --trace off`. The browser fixture requires test mode, local storage, disabled outbound and no Vercel environment. Never set the fixture flag in a deployment.

The browser cases use separate authenticated staff, fictional jobs under one customer, a proposal, a two-floor plan and simulated providers. They cannot certify actual Zoom controls, audio, video, external privacy or playback. Before wider use, Ben and Mike should record both computers and operating systems on [page 3 of the verification sheet](https://drive.google.com/file/d/1UtZoUkymywMzisnWsxuaKdY5zohmQIlN/view#page=3). Use fictional material. Check macOS screen recording and Accessibility on a sharing Mac, both directions of attended control, drawing versus input, reconnection, 16:9 and ultrawide readability on the share and replay, an existing invitation, a new room with cameras off and a refusal. Verify one recap per agreed recording, the four-speaker action, actual recipients, source removal and denied access for an excluded account. Hold wider rollout on any disclosure, wrong job or unexpected business action.
