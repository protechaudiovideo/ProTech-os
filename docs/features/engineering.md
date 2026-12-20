# ProTech Engineering

## Review a design

Open a saved ProTech proposal and choose **Engineering**. The preview is local. Choose **Edit intent** to record constraints or paste relevant text from an external draft. Save the proposal first, then use **Check design** or **Save and check**. **Proposals → More → Engineering** lists saved reviews. Only signed-in staff with proposal editing access can review. Other module permissions determine which sources they can see. Staff with different sets of source permissions have separate reviews.

Use the room filter to review the most consequential open findings first. Inspect the cited source or answer a question with text or supported browser dictation. Customer communications are leads. Ambiguous calls are withheld. The app uses linked records already in ProTech OS. A GrokBot draft needs an existing saved proposal or relevant text supplied by the designer. There is no GrokBot import, live transcript retrieval or historical scan.

A matched dimension only verifies that dimension against the recorded specifications. For example, a matching VESA pattern leaves hardware and clearance open. A Control4 integration label cannot establish transport or synchronized playback. Evidence from web search requires inspection. No engineering action edits or publishes a proposal, blocks a sale, contacts a vendor, places an order, dispatches a technician or creates an installation inspection.

## OpenAI research and monthly usage

An administrator can open **Research settings** in the review list. Paid checks start disabled. Engineering can reuse the Sales drafts key once it passes the existing Sales sample test. Removing that key or replacing it pauses shared access until the new key passes. A dedicated Engineering key takes precedence, even if it can no longer be decrypted. **Check connections** reads the saved model metadata and approved Notion content without running inference or sending client data. A project can restrict model lookup. This check does not test paid web search.

To activate paid checks, set a monthly limit of 1–500 runs shared across staff and choose **Enable online research**. The review count and enable switch are specific to Engineering and the current environment. Shared OpenAI credentials use the same provider project and billing as Sales. Enable automatic checks separately if desired. Only initiated reviews are eligible. Disable online research to pause further reservations. This does not cancel calls already sent. Local checks stay available.

The administrator who saves the allowance manages it and decides extra requests. The production allowance is 50 paid attempts per UTC month, including interrupted runs. When the allowance is exhausted the worker leaves local results in place and sends the owner a notification. In **Engineering → Extra reviews**, approve or decline one specific design revision. Approval is single use, expires at month end, and never increases the recurring allowance. The worker checks the original editor’s access, the current design and the settings again before a paid request. An expired request needs a fresh check. Pausing blocks further reservations.

**Engineering → OpenAI research** shows current UTC month totals, the latest ten runs, separate diagnostic test charges, and reused equipment lines. Estimates use standard [OpenAI API rates](https://developers.openai.com/api/docs/pricing/) at the time of each new response. Earlier diagnostics assume uncached input. Provider discounts, actual credits and Sales activity are outside this view. A missing response or partial failure can leave incomplete totals. OpenAI billing is authoritative.

The initial check runs immediately. Later automatic changes wait two minutes before the five-minute worker can pick them up. A newer design replaces the queued version. A price-only edit or an unchanged completed check does not start another review. **Research online** requests a fresh paid check.

Cited public evidence can be reused for 30 days for matching groups of related equipment, model identifiers, quantities and technical questions. A changed group needs fresh public research. Exact-model citations remain research leads requiring verification. Reuse preserves source dates. Customer excerpts and answers stay outside the public cache. Private design analysis can still incur charges. A wholly local review consumes no paid allowance.

Each run uses at most two Responses requests at High effort, 10,000 combined output tokens and four web tool calls. The private step uses filtered design excerpts and may include limited text from matching stored PDF manuals. It has no search tools. Excerpts can still contain personal information. The separate web step receives allowlisted catalog identities and fixed questions. Custom items and unsupported brands need manual confirmation. Check cited passages and variants. A timeout or invalid response leaves local results in place. Retry explicitly after checking the connection.

Engineering reads the same approved product preferences page that Sales uses. It reads an optional technical section from the same response. Sales keeps its product preferences separate. To override the technical source only, set ENGINEERING_NOTION_TOKEN and ENGINEERING_NOTION_PAGE_IDS (up to four comma-separated page IDs) with read-only access. Put approved paragraphs or list items under the heading **ProTech OS approved engineering rules**. Keep this section flat and short. Nested, incomplete or inaccessible references produce a warning. Existing approved sales preferences remain context only.

## Web research test

An administrator can confirm one paid test from Research settings. It sends a single public research request for the Episode EA-300-LYNK. The question compares wireless distribution of Control4 audio with local casting. No quote, customer, private transcript or Notion page is used. The test uses the saved key separately from the recurring review allowance and leaves automatic research off if it was off.

The installation records the attempt before contacting OpenAI. Refreshing the page or submitting again cannot repeat it. Each request consumes its attempt. After a failure or a search with no usable citations, an administrator can explicitly approve a fresh paid test. The limit is three attempts in total per installation. Successful and in-progress tests cannot be repeated. Only completed searches count. The source count measures distinct search URLs. Cited findings require an exact model passage and a matching search URL. Verify those passages and the actual signal path before promising compatibility.

## Operations

Migrations 0065 and 0066 provide reviews, settings, usage reservations, per-response cost accounting, approval state, product lessons and public evidence reuse. Saved reviews refresh on relevant editor saves. The engineering-review job runs every five minutes and handles one queued or due review per invocation, subject to job controls. Reads invalidate changed designs and results over 30 days old. Product records show recent catalog-linked comparisons and public research leads. Earlier mismatches on the same pair require a fresh check. Customer notes and transcript excerpts stay out of product lessons.

For regression checks run the engineering server suites and the Engineering and proposals-to-job Playwright specs with isolated test databases. Use synthetic cases and mocked providers. Verify that disabling the pilot, exhausting reservations, concurrent edits and revoking permissions never turn missing evidence into a pass.
