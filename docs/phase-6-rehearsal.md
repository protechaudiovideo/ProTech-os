# Phase 6 rehearsal: first copy of real data (Dec 11)

The first rehearsal copy ran on the preview build of 1c13a12 (Dec 11). It used the `rehearsal-preview` Neon branch (D-35) and copied from each Replit app's production database. The copy only reads those databases (read-only transactions, checked). Each preview build prints the report below to its build log ("Rehearsal report:"). Names and emails stay on Admin → Data move.

**Result: 9 of 10 apps copied, 0 failed checks.** KGEAR was not copied because `SRC_KGEAR_DATABASE_URL` is not set.

| App | Rows copied (main tables) | Checks | Needs a look |
|---|---|---|---|
| Origin | 136 speaker specs, 20 amplifier specs, 1 saved config | 15 pass | none (the built-in specs were replaced by production's) |
| Projects | 33 projects, 1,002 items, 967 item manuals, 330,813 package sync log rows, 180 D-Tools import runs | 58 pass, 1 warn | 5 people and 27 customers unmatched |
| Inventory | 317 items, 13 folders, 2,488 audit rows, 142 text logs, 349 voice aliases | 45 pass, 1 warn | 4 people unmatched |
| ProTrack | 698 packages, 4,342 tracking events, 586 label links, 3,440 audit rows | 18 pass, 8 warn | 5 people unmatched; "workspace" columns (fixed, below) |
| Timeclock | 1,360 time entries, 65 projects, 22 paychecks, 3,521 bot audit rows | 41 pass, 1 warn | 5 people and 65 customers unmatched |
| Sign | none (Sign is not used in production) | 28 pass, 1 warn | one column (fixed, below) |
| Auto SMS | 434 messages, 216 events, 130 inbound, 6 templates, 5 rules | 23 pass | none |
| Mission Control | 84 questions, 24 answers, 10 tasks | 14 pass | none |
| Rack Builder | 21 devices, 9 projects, 13 racks | 47 pass, 11 warn | 1 person unmatched (52 rows skipped for them); 12 rows wait for files |

Every table's row count, money totals and sampled rows matched the source wherever a check ran.

## After the fixes (build of 7ce710b, Dec 11)

| App | Checks | Left to look at |
|---|---|---|
| Sign (run 12) | 29 pass, 0 warn | none |
| ProTrack (run 13) | 25 pass, 1 warn | 5 people unmatched |
| Projects (run 11) | 58 pass, 1 warn | 5 people; customers unmatched down from 27 to **2** |
| Timeclock (run 10) | 41 pass, 1 warn | 5 people; 52 of 65 project client names for review (see note) |
| Inventory, Rack Builder, Origin, Auto SMS, Mission Control | unchanged | as in the first table |

Note on Timeclock: its projects have no customer link, so nothing is stored from this match. The client names are only listed for review on Admin → Data move. They match a customer only by name plus the same address (the matching rule, D-22). Many Timeclock projects have a job name or no address, so they stay on the list. No data is lost.

## What the warnings were, and what happened

1. **Unmatched customers (Projects 27, Timeclock 65).** The rehearsal database had no CRM customers yet, because the D-Tools import had never run there. **Fixed (Dec 11):** the rehearsal build now runs the D-Tools import once (read only). It ran on the build of 40c985a: 437 customers, 53 projects and 924 products. Projects and Timeclock were then copied again (runs 11 and 10). Customers that still don't match go on the review list; the next build's report shows how many.
2. **Unmatched people (Timeclock 5, Projects 5, ProTrack 5, Inventory 4, Rack Builder 1).** These are app users whose email has no ProTech OS account. Most are probably the same few staff. Their names are on Admin → Data move → each app → Unmatched. Their rows are still copied, except Rack Builder's 52, which need an owner. **Ben:** invite them in ProTech OS (production or the preview). The next preview build brings new accounts across and copies those apps again by itself.
3. **ProTrack "workspace" columns and two workspace tables.** The Replit app gained workspaces after this copy was written. Production has none (0 rows), so ProTech OS (one company) leaves them out. **Fixed:** they are now listed as not copied, with the reason. The copy stops if any workspace ever appears.
4. **Sign `sign_email_attempts.created_at`.** Production has the column, but the app's code doesn't. **Fixed:** it is copied when present.
5. **Rack Builder files (12 rows: proposal imports, artwork jobs).** These rows wait for the file export (attention item 23b). They are copied when the files are.

## Automatic from now on (no buttons)

Each preview build:
- copies any app with an address and no copy yet (KGEAR, once `SRC_KGEAR_DATABASE_URL` is added);
- runs the D-Tools customer import once, then copies again the apps that had unmatched customers;
- copies an app again when people it couldn't match have an account;
- copies an app again once the copy handles the column or table warnings of its last run (ProTrack and Sign, after the fixes above);
- carries on a copy an earlier build left running;
- prints the report.

A copy run again updates rows; it never duplicates them. Admin → Data move can still run any app again by hand.
