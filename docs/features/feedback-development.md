# Development from Feedback

Ben can open **Give feedback → View feedback** and choose a request, or tap **New request** to save a new one. Dictation works in the description and optional instructions. Leave out credentials, customer records and payment details.

The inbox opens on **Needs review**. Search by message, app or sender. Each tab counts matching requests across all pages. The group date and time reflect the latest activity. Select the request to open the conversation. **Mark reviewed** moves it to **Reviewed** and **Reopen** brings it back. Neither sends a reply. Sender follow-ups return to review. A finished plan or a request for input also returns to the owner’s review queue.

- **Request plan** asks Codex to inspect a clean copy of the application and return a private plan. It cannot publish changes.
- **Approve & build** is available directly on eligible rows in the owner’s Feedback list. Review the request, replies and any current plan in the confirmation window. Add optional instructions or cancel without starting work. Confirming starts a separate Codex thread on the development Mac. Eligible changes that pass testing can go live automatically.
- **Decline** records a private decision. **Reply** remains a separate message to the author.

The owner can follow progress in the conversation, copy a Codex link on iPhone or open the thread on the Mac. The app retains earlier decisions. Later replies require another review. Plans and blocked requests alert the owner in ProTech OS. A verified live release also alerts the original author, subject to in-app preferences. No client message is sent.

## Report a bug

Use **Report a bug** on the affected screen. Describe the problem and what should have happened. The preview captures only the visible app and masks input fields. Check the preview for private content. Redact it, retake it, remove it or flag the report as sensitive before sending. If capture fails, send the description alone. Retrying the same submission keeps one conversation.

**Bugs** filters the existing feedback inbox. The reporter can add details immediately. Administrators see the text. Only Ben and the reporter can open the saved screenshot in ProTech OS. The private assessment is visible to Ben. Follow-up questions are suggestions until Ben decides to send a reply.

Known ordinary reports queue automatically. Sensitive reports, unfamiliar screens and reports submitted through an assistant wait for Ben to choose **Allow Codex assessment**. Review the attachment first. The read-only assessment runs on the existing development Mac with its signed-in Codex account. The worker uses an ephemeral session, a private temporary JPEG when present, no repository checkout, no connected tools and no deployment path. A disconnected or replaced credential, expired lease or failed assessment requires review and a fresh assessment request.

Only after assessment can Ben request a plan or choose **Approve & build**. The approved job includes the original description, viewport, app revision, assessment and reviewed replies. It does not include the original image. Approval remains separate from assessment. A live deployment confirms release only. Recheck the reported case at the same viewport before calling the bug fixed.

## Operating the Mac

One signed-in Mac runs the worker. It checks the approved queue every 30 seconds. The Mac must be awake and online with an active ChatGPT login, the owner’s existing ProTech OS Keychain connection and the connected GitHub account. No API-key fallback is used. A queued request can wait for login or wake. A lost active lease requires review after ten minutes and the next queue check.

Use Node 22, the signed-in Codex CLI in `~/.local/bin`, PostgreSQL tools and Chrome. From a clean checkout of the current verified production release run `python3 scripts/feedback-codex/install-mac.py` to check prerequisites. Add `--install` to load the pinned user LaunchAgent. Verify with `launchctl print gui/$(id -u)/com.protech.feedback-codex` and the approved request’s `development_status` result. The private folder under `~/Library/Application Support/ProTech/FeedbackWorker` holds versioned code, local receipts, verified patches and fixture screenshots. Keep it private.

The assessment queue requires the updated Mac worker. Older workers can process development jobs but ignore the assessment flag. For upgrades first confirm the queue is idle, unload this agent with `launchctl bootout gui/$(id -u)/com.protech.feedback-codex` and archive its plist outside LaunchAgents. Install the new verified version. Keep the receipts. Never run a second copy as a fallback.

## Release checks

The worker treats feedback as untrusted content and isolates Codex from production services. The trusted parent checks the changed paths, patch and test list. It uses disposable databases and tests both demo and production candidates. UI changes require browser tests and matched fixture views. Protected areas, account changes, infrastructure, migrations and broad requests require separate engineering review. Run `node --test scripts/feedback-codex/*.test.mjs`, `npm run check` and the feedback server and browser suites when changing the workflow.

An incomplete browser capture gets one retry. A measured failure stops the build. If an unrelated verified release arrives before publication, the Mac can recheck the exact changes on the new release up to twice. Conflicting edits or changes to the checks require review. Once a publication is reserved, the Mac never retries the push.

The parent uses the connected GitHub app to compare immutable files, the complete tree and parent before a single non-forced update to the demo branch. The standard workflow checks the candidate and Vercel preview before promoting it. The worker checks the exact production tree, promotion and live health. The server independently verifies the live hostname before marking the request live.

If the request says **Needs input**, read the private explanation and check the thread, demo, production and release status before authorizing a retry. An interrupted update can have reached GitHub. A worker, workflow or connection change may require a new installation or decision. Never repeat an uncertain push or publish straight to main.
