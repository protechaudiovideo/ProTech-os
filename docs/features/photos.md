# Photos (CompanyCam-lite): feature list

Ben, Dec 13: *"a version of CompanyCam ... a light version ... a place for technicians to take photos of a project, mark them up with a little drawing, caption the photos, and organize it by project. They should live within the client's profile ... a camera button or a photos section ... replace our CompanyCam."* The CompanyCam importer (moving every photo over) is a separate build that stores photos through `server/photos/api.ts` (below). ID prefix **PHO**.

## Start a consultation in Photos

Tap **+** beside the camera in **Projects** or **All photos**. New project requests one location fix. Check the suggested street number or enter the address yourself. The iPhone app uses Apple Maps. A browser with location permission uses the existing server address lookup. Editing a location field discards any late suggestion. **Locate me** retries the lookup.

Start typing the client's name. Select a match to open the client's existing photo folder without changing their information. A matching name, phone, email or service address prevents creating another client. Review any possible matches before adding a different client. If the check fails, retry it before saving. The server checks again at creation, including simultaneous submissions.

With Clients edit access, **Create project** adds a client and service address. It opens the client folder immediately. Use Camera, Library or the native **At this site** action there. The folder appears in the directory after the first photo upload. A new consultation with no work history appears under **Consultations** and **All**. No job, proposal or invoice is created.

## Import from this site on iPhone

In the native iPhone app, choose **Photos → Take photos → job → At this site** or open a project's **Photos** tab and choose **At this site**. The project can be empty. Apple Maps looks up the linked job property or a single service address. A client folder can also suggest the only saved billing address. For a job, choose an unlinked billing address explicitly. Confirm a billing address is the right site. When there are several possible sites, pick a saved address, enter a different one or use your current spot. Changing this search leaves the project address unchanged.

Allow Photos access, review the preselected matches, tap any to leave them out and choose **Upload**. The phone searches visible photos from the last 30 days within **0.1 mile**. Choose **¼ mile** or **½ mile** to widen that search. Hidden photos and screenshots are excluded. Limited access searches only the photos you shared. Photos with imprecise locations start unchecked. Review photos without a location separately and select each one by hand. Use **Library** for other files. Keep the app open during upload. Reopening the same site skips photos already imported there by this account from this library with this feature. A separate manual upload or another device may still produce duplicates.

The native app prepares two photos at a time using the same three JPEG sizes and framed upload endpoint as Photos. Capture date and available coordinates travel with approved photos. The server checks opaque retry IDs for matching candidates before transfer. The camera roll, raw asset identifiers and previews stay off the web page. Safari, desktop and older builds keep the standard picker.

**Dec 14 overhaul (D-51).** Ben, after opening the demo with ~6,840 photos copied from CompanyCam: *"Right now I just see a ton of photos. They're not organized by project at all ... when you click on a photo you can scroll behind it, the pop-up doesn't look very polished, not very Apple-like ... It's like a massive box for a tag. There's a lot of editing features that should be imported from CompanyCam."* Photos now opens on its **projects** (PHO-100..105), the viewer is a true full-screen iOS-style viewer with an info sheet and small tag chips (PHO-110..118), and Mark up gained crop, rotate and before/after (PHO-036, PHO-037). Every earlier feature, test id and flow is kept. Screens (phone, 393×852 at 2x): `docs/design-system/screens/photos2-*.png`.

Status: built. `S` = server test (`tests/server/photos.test.ts`), `B` = browser test (`tests/e2e/photos.spec.ts`, desktop and phone; `/photos` and a job's Photos tab are also in `tests/e2e/mobile.spec.ts`).

No prices or money appear anywhere in Photos.

## Who can do what (checked on the server)

Jobs and customers live in Customers, so every Photos action also needs Customers "view" (the people who can open the job hub).

| Who | Photos level (default) | Can |
| --- | --- | --- |
| Virtual assistants | view | See photos on jobs and customers, download, zip. |
| Technicians | edit | Also take photos; change the caption, tags and markup of **their own** photos; move their own photos to another job. |
| Project managers | manage | Also change and move **anyone's** photos. |
| Admins | (all) | Also delete (soft) and restore; see deleted photos. |
| Bots (token) | `photos:read` / `photos:write` | `photos_list`, `photos_add_caption` (with the token owner's rights). |

## Screens

| Where | File | What it shows |
| --- | --- | --- |
| Job page `/projects/:id` | `client/src/pages/crm/job.tsx`, `client/src/pages/photos/tabs.tsx` | **Take photos** (camera) in the header; a **Photos** tab (with its count) with Take photos, From library and the timeline. `?tab=photos` opens it. |
| Customer page `/customers/:id` | `client/src/pages/crm/customers.tsx`, `customer-hub.tsx` | **Take photos** quick action (choose one of their jobs or "no job"); a **Photos** tab with every job's photos and job filter chips ("All jobs", each job, "No job"). |
| Photos home `/photos` (sidebar "Photos"; section **Projects**) | `client/src/pages/photos/PhotosPage.tsx`, `projects.tsx` | Every project with photos, like CompanyCam: cover photo, name, address, photo count and when the last photo was taken, newest activity first; search, sort (recent activity, name, most photos) and Worked with (default) / Clients / Company / Consultations / All. Rows on phones, an album grid on wider screens. **Take photos** picks the job first (recent jobs on top). |
| A project `/photos/job-<id>`, `/photos/customer-<id>` (a customer's photos on no job), `/photos/none` (unassigned) | `projects.tsx` `ProjectPhotosPage` | Name, customer, job number and address (a map link); the camera and From library for that job; its tags as albums (chips with counts); its photos by day; Open job and Download all (zip). |
| All photos `/photos/all` (section **All photos**) | `PhotosPage.tsx` `AllPhotos` | All photos, newest first, filtered by job, customer, tag, person and date, with a caption/tag search; admins can show deleted photos. On phones the filters fold behind "Filters". Old links (`/photos?jobId=…`) open here with the filter. |
| The viewer (any timeline) | `client/src/pages/photos/viewer.tsx` | Full screen, black, above the navigation; swipe, zoom, swipe down to close; top bar and a toolbar of small icons; the info sheet. |
| Everywhere (signed in) | `UploadDock` in `client/src/App.tsx` | A small floating "Uploading…" pill while photos wait; opens the queue with progress, Retry and Remove. |

## Data (migration `0038_photos.sql`)

`core.photos`: job (`core.projects`) and/or customer, taken at, taken by (id and name), caption, tags (lower case), GPS, source (`app` / `companycam`) and source ref (unique together), extra JSON, the markup as vector JSON (version 2 adds the turn and the crop, PHO-036; version 1 drawings read the same), its time and author, deleted at/by. The image copies are `core.files` rows (module `photos`, entity `photo`): original, display, thumbnail and the marked-up render. The migration gives existing built-in roles their Photos level.

## Interface for the CompanyCam importer

| What | Where | Notes |
| --- | --- | --- |
| `savePhoto(db, input)` → `{ photoId, created }` | `server/photos/api.ts` | Stores the copies it is given (never resizes) and the row. Idempotent on (source, sourceRef), also under concurrent calls (a unique index; the loser's files are removed). A job's customer is filled in from the job. A missing display copy or thumbnail falls back to the next bigger copy when shown. Pixel size is read from the JPEG/PNG header. |
| `photoExists(db, source, sourceRef)` | same | For skipping photos already moved. |

## Features

| ID | Feature | Why | Code | Test |
| --- | --- | --- | --- | --- |
| PHO-001 | `savePhoto`: stores original, optional display, thumbnail and annotated copies and the row; idempotent per (source, sourceRef), concurrent calls store one photo | Importer contract; reruns never duplicate | `server/photos/api.ts` | S "stores the files and the row once…" |
| PHO-002 | `photoExists(db, source, sourceRef)` | Importer skips what is there | same | S |
| PHO-003 | A photo belongs to a job (and its customer) or to a customer with no job; the job's customer is filled in | "They should live within the client's profile" | same | S |
| PHO-004 | Stored: taken at, by, caption, tags, GPS, source, source ref, extra JSON, vector markup, soft delete | Ben's list | `shared/schema/photos.ts` | S |
| PHO-010 | Camera opens the live in-app camera with front and rear lenses, with a device camera fallback when access fails. **From library** still picks existing photos | Taking photos on site, phone first | `client/src/pages/photos/components.tsx` `CameraButton`, `TakePhotosButtons` | B "a technician takes photos…" |
| PHO-011 | The browser makes every copy: original (longest side ≤ 2560 px, JPEG 0.85), display 1600 px, thumbnail 400 px. EXIF time (with its offset) and GPS are read first; no EXIF time → now. If the copies would pass ~3.9 MB the original steps down in quality, then size. iPhone HEIC: Safari decodes it (and usually hands over a JPEG); a browser that cannot decode a photo sends it as it is when small enough, else says so | The server never resizes; each upload stays under the 4 MB request limit | `prepare.ts`, `exif.ts` | S "reads DateTimeOriginal…", B (2560 px original, EXIF time and GPS) |
| PHO-012 | Upload queue kept in IndexedDB until each photo is uploaded; one upload at a time with a progress bar | Signal drops on site; the app may be closed | `queue.ts` | B |
| PHO-013 | Network and server errors retry by themselves (5 s doubling to 5 min; at once when the phone is back online or the app is reopened); a refused photo shows the reason with Retry and Remove | Nothing lost, nothing stuck silently | `queue.ts`, `UploadDock` | B (dock disappears when done) |
| PHO-014 | Each photo has a client id; uploading it again returns the same photo | Retries never duplicate | `POST /api/photos/upload` (`app:upload:<id>`) | S "a retry with the same clientId…" |
| PHO-015 | One framed request for photos and small videos. Videos above 3 MiB upload in private resumable parts, then finalize with their details and two JPEG posters. Cut-off uploads are refused | All-or-nothing retries | `server/photos/routes.ts`, `shared/photos.ts` `frameHeader` | S |
| PHO-016 | Review the capture, retake, save or save and take another on the same job. Add a description, open the full Markup editor on a still photo, or do both. Done previews the edits before upload. Cancel discards only the current editing session. Saving preserves the original, editable marks, crop and rotation. | On-site capture | `Camera.tsx`, `prepare.ts`, `queue.ts` | B `camera.spec.ts`, S `photos.test.ts` |
| PHO-017 | Tap the microphone to dictate a description or photo text, including in Markup. When the shared Deepgram key is configured, Nova-3 handles AV terms with live partial text and a recorded retry for interruptions. Otherwise browser dictation preserves interim speech and times out on silence. | Hands-free notes | `Dictation.tsx` | B `camera.spec.ts` |
| PHO-018 | Video mode records for up to five minutes, stopping early near 64 MiB. Sound can be muted and microphone denial permits a silent recording. Large clips use expiring private playback links after an access check. Unfinished parts expire during daily cleanup after 24 hours. | Short walkthroughs | `CameraCapture.tsx`, `viewer.tsx`, `server/photos/routes.ts` | B `camera.spec.ts`, S `photos.test.ts` |
| PHO-019 | Device sessions reuse the chosen lens and permitted microphone while the camera is open. Source tracks are disabled between captures and released on close or background. Safari → Page Menu → Website Settings → Camera and Microphone → Allow applies to the current site. Home Screen apps may get separate prompts. | Reduce permission prompts | `cameraDevices.ts`, `CameraAccess.tsx` | B `camera.spec.ts` |
| PHO-020 | Customer page **Take photos**: choose one of their jobs or "no job", then Camera or From library | Photos live in the client's profile | `TakePhotosDialogButton` | B "the customer's Photos tab…" |
| PHO-021 | Global **Take photos** (Photos page): job picker with the person's recent jobs on top (jobs they photographed in the last 60 days, jobs they are crewed on within a week of today), then active jobs; search by job, number or customer | "pick the job first" | `GET /api/photos/jobs`, `JobChooser` | S "the job picker…", B |
| PHO-030 | Caption (saved on Enter or leaving the field) and tags edited in the viewer's info sheet; tag suggestions from existing tags; tags are trimmed and lower-cased | Captions and tags | `viewer.tsx` `CaptionField`, `TagChips`, `PATCH /api/photos/:id` | S, B |
| PHO-031 | Markup tools include pen, translucent highlighter, arrow, line, box, circle, multiline text and searchable Floorplan icons with labels | "mark them up with a little drawing" | `markup.tsx` | B (drawing, text and icons) |
| PHO-032 | Tap a tool again to turn it off. With no selection, pinch, twist or drag to adjust the view. Fit resets the view. Tap a mark to select it, then pinch to resize, twist to rotate or drag to move it. Use A− and A+ to adjust an icon label separately. Tap the check or an empty spot to deselect. Enter adds a line and Add places the text. | Usable on a phone with a finger | same | B |
| PHO-033 | Saving keeps the drawing as vector shapes (fractions of the photo, so it fits any copy) and a flattened JPEG made in the browser at the original's size; reopening shows the shapes to edit again | Edit later without losing quality | `PUT /api/photos/:id/markup` | S "saves the drawing and a flattened copy…", B |
| PHO-034 | The original is never changed; the viewer shows the marked-up copy with a **Show original** toggle | Keep the evidence | viewer | S (original bytes unchanged), B |
| PHO-035 | Saving with no shapes, no turn and no crop (or Clear then Save) removes the markup and its render; a replaced render's file is deleted; the server refuses an edit that changes nothing | No orphan files | `DELETE /api/photos/:id/markup`, `markupChangesPhoto` | S |
| PHO-036 | **Crop and rotate** (Mark up → crop icon): turn a quarter to the left, drag the box's corners or the box, Reset, Done. The photo is turned, then cut; the drawing moves with the photo (shapes are fractions of the edited frame, so text stays upright) and can be changed again later; saved as the marked-up copy at full size, the original untouched | CompanyCam's editing tools (D-51) | `markup.tsx` `CropBox`, `remapShapes`, `drawFrame`; `shared/photos.ts` `markupSchema` v2 | S "keeps the turn and the crop…", B |
| PHO-037 | **Before / after**: a photo with a drawing (no crop or turn) shows Compare in the viewer: the original left of a handle you drag, the marked-up copy right of it; Original / Markup flips between them | See what was drawn over | `viewer.tsx` `Compare` | B |
| PHO-040 | `photos` module key: Project Manager manage, Technician edit, Virtual Assistant view, admins all | Per role and per user, like every module | `shared/modules.ts`, migration 0038 | S |
| PHO-041 | Seeing photos needs Photos "view" and Customers "view"; checked on every route, including the image files | Technicians see photos of jobs they can see | `server/photos/service.ts` | S "…cannot see jobs, so not their photos either" |
| PHO-042 | Technicians change only their own photos (caption, tags, markup, move) | Ben's rule | `canEditPhoto` | S |
| PHO-043 | Project managers and admins change everyone's | Ben's rule | same | S |
| PHO-044 | Admins delete (soft) and restore; deleted photos are hidden (404) for everyone else and listed for admins under "Deleted photos" | Nothing is lost by a wrong tap | `DELETE /api/photos/:id`, `POST …/restore` | S, B "an admin deletes and restores…" |
| PHO-045 | Images only through the server (`/api/photos/:id/image/thumb|display|original|annotated`), never public URLs; private browser caching with a version per file | No public file URLs | routes | S (401 signed out) |
| PHO-050 | Timeline: grouped by day ("Today", "Yesterday", then the date), newest first, a tight grid of square thumbnails (3 across on phones, edge to edge on the Photos pages), a pen badge on marked-up photos, the caption as the tile's tooltip, the project's name on tiles only in All photos; more load as you scroll (60 at a time; "Load more" stays for keyboards) | CompanyCam-style feed, fast with thousands of photos | `PhotoTimeline`, `PhotoTile` | B |
| PHO-051 | Job page Photos tab with its count, waiting uploads for the job | Organized by project | `JobPhotosTab` | B |
| PHO-052 | Customer page Photos tab: every job's photos, job filter chips including "No job" | Lives in the client's profile | `CustomerPhotosTab` | B |
| PHO-053 | All photos (`/photos/all`) across all jobs: filters by job, customer, tag, person, from/to date (Eastern days), caption and tag search | Find a photo later | `AllPhotos`, `GET /api/photos`, `/facets` | S "filters by job, customer…", B |
| PHO-054 | Full-screen viewer: swipe (or arrow keys, and arrows for a mouse) between photos, caption, tags, who and when, project, job and customer links, a map link when the photo has GPS, Download | Tap to open | `PhotoViewer` | B |
| PHO-060 | Select several (or a whole day) on any timeline | Bulk actions | `PhotoTimeline` | B |
| PHO-061 | Download the selection (or a job's or customer's photos) as a zip streamed by the server: originals named "<job>/<date time> <caption>.jpg", the marked-up copy next to its original, and `photos.csv` with captions, tags and GPS. Up to 500 photos per zip | Hand photos to a client or an inspector | `GET /api/photos/zip` | S, B |
| PHO-062 | Move the selection to any other folder in Photos. Search by name, client, number or address and confirm the folder. Job and client links follow the destination. Original source details and markup stay intact. | Combine folders or correct filing | `POST /api/photos/move`, `MoveDialog` | S |
| PHO-070 | MCP `photos_list` (photos:read): a job's or customer's photos with caption, tags, who, when, GPS and the image path | GrokBot reads the photo log | `server/photos/tools.ts` | S |
| PHO-071 | MCP `photos_add_caption` (photos:write): set or append a caption; audited | Bots label photos from call summaries | same | S |
| PHO-072 | MCP `photos_folders` accepts `scope=worked` or `scope=consultations`. Omit scope to search all folders, including move destinations. Admin-only `photos_confirm_work` requires Photos write, a verified folder key and its exact customer ID. Use `confirmed` for owner-confirmed work, `invoice_review` for externally verified invoices and `clear` to remove a confirmation. Independent evidence still counts. | Correct client history without moving photos or editing financial records | same | S |
| PHO-080 | Every change is audited (uploaded, updated, marked up, moved, deleted, restored, downloaded) | Who did what | routes | S |
| PHO-100 | **Photos home organised by project**: one row per project with photos (cover = newest photo, name, address, photo count, when the last photo was taken), newest activity first, a page of 40 at a time as you scroll | Ben: "not organized by project at all … 6,000 of them just there" | `projects.tsx` `ProjectsHome`, `GET /api/photos/projects` | S "groups photos by job…", B |
| PHO-101 | Search projects by name, job number, customer or street; sort by recent activity, name or most photos (remembered on the device); Worked with (default) / Clients / Company / Consultations / All by client history across all folders. A D-Tools project (including published Proposals history) or a verified QuickBooks invoice (live, synced or archived) counts as work across the client. Previously unassigned copies are rechecked against current contact and site details without assigning documents. An administrator can confirm past work even when neither source is linked. A proposal, local job or manually entered invoice number alone does not qualify. Unassigned and company folders stay outside both history filters. | Find a project quickly | same (`q`, `sort`, `scope`) | S, B |
| PHO-102 | A project is a job; photos on a customer with no job are grouped per customer (CompanyCam projects the importer could only match to a customer land there, under the customer's name); a photo with neither is "Unassigned". Use the job’s assigned property, saved import evidence or a single unambiguous service address. A billing address on its own never determines a job site | Every photo is reachable by project; nothing is lost in a bucket | `server/photos/service.ts` `photoProjects` | S |
| PHO-103 | Counts, covers and last dates are worked out by the server in one query over the live photos (deleted ones do not count); with 6,900 photos it takes about 5 ms in the database and 12–18 ms per request locally, so no new index was needed | "Make it fast with 6,840+ photos" | `photoProjects`, `photoTotals` | S |
| PHO-104 | A project's page (`/photos/job-<id>`, `/photos/customer-<id>`, `/photos/none`): name, customer, job number, address with a map link, Take photos and From library for that job (or customer), Open job, Download all (zip, up to 500), its photos by day; also for a job with no photos yet | CompanyCam's project page | `ProjectPhotosPage`, `GET /api/photos/projects/:key` | S, B |
| PHO-105 | **Albums**: a project's tags as chips with counts (All, then the most used); one shows only those photos. CompanyCam's importer stored tags, not folders, so tags are the albums | "folders" from the data that exists | `AlbumChip`, `GET /api/photos/facets?jobId=` | S, B |
| PHO-110 | The viewer is a full-screen modal layer in a portal above everything (z 100, above the phone's floating bar): black, edge to edge, the page behind cannot scroll (body scroll locked, focus kept inside), Escape closes the sheet, then the viewer | "you can scroll behind it" | `viewer.tsx` (Radix Dialog primitives) | B (height, body overflow) |
| PHO-111 | Swipe left and right between photos (the neighbours are already loaded; a rubber band at the first and last), arrow keys, and round arrows for a mouse; the next page of photos loads near the end | iOS Photos | `Stage` | B |
| PHO-112 | Pinch to zoom (up to 5×, around the fingers), drag while zoomed, double-tap to zoom in at that point and again to zoom out, wheel or trackpad zoom on a computer; zoomed in, the full-size copy is shown | Read a label on a rack | `Stage` | B (double-tap) |
| PHO-113 | Swipe down to close (the photo follows the finger and the black fades); swipe up for the info sheet; a single tap hides or shows the bars | iOS Photos | `Stage` | B |
| PHO-114 | Top bar: close, the date, the time and "3 of 84", Share (the phone's share sheet with the photo itself, where the device can share files) and Download (the original) | Small, out of the way | `PhotoViewer` | B |
| PHO-115 | Bottom: the caption and project in one or two lines, then a toolbar of small icons with labels: Mark up (Edit when marked up), Tags, Info, Original / Markup, Compare, Delete / Restore (admins) | CompanyCam's actions, Apple's look | `PhotoViewer` | B |
| PHO-116 | **Info sheet** (a bottom sheet on phones, pulled down by its grabber; a side panel on wide screens): when and who, from CompanyCam, a caption field that grows with the text, tags, project, job, customer, map, size | "not a big form under the photo" | `InfoSheet` | B |
| PHO-117 | **Tag chips**: each tag a small chip (28 px) with ×; the last chip is the add-a-tag field (Enter or Add), with the company's tags as one-tap suggestions while typing | "a massive box for a tag" | `TagChips` | B (chip height) |
| PHO-118 | CompanyCam comments copied by the importer (`extra.comments`) are listed, read-only, in the info sheet. ProTech OS has no comments of its own (not built: no data model for them) | Nothing worth keeping is hidden | `InfoSheet` | — |
| PHO-090 | Places that already take photos stay as they are: ProTrack received photos, the change-order capture photo (job → Change orders). The daily report has no photos, so there is nothing to link into the Photos tab | No unrequested changes | — | existing specs |

## Notes and decisions made for Ben

- **Projects, not a feed (Dec 14).** Photos opens on its projects. "All photos" (the old page, with every filter) is the second section. A customer's photos that are on no job show as a project under the customer's name, since that is where the CompanyCam importer puts a project it could only match to a customer; Move (select, then Move) puts them on the right job.
- **Mark up saves one edited copy.** Each save replaces the previous marked-up copy; the original is never changed and Original / Compare show it. The drawing, turn and crop stay editable.

- **Technicians cannot delete photos** (admins only, as asked). They can fix captions, tags and markup on their own photos and move their own photos to the right job.
- Seeing photos also needs Customers "view" (that is where jobs live). Today every built-in role has it.
- Days on the timeline follow the phone's clock; the Photos page date filter and zip file names use Eastern time.
- A tile shows a pen badge for a marked-up photo rather than a small copy of the drawing (no extra file per photo); the viewer opens on the marked-up copy.
- Change-order capture photos stay on the change order; they are not copied into Photos.
- The customer's timeline does not get an entry per photo (it would flood it); say if one line per day of photos is wanted.

## Before going live

- Run migration `0038_photos.sql` (adds `core.photos` and the Photos level for the built-in roles). Check Admin → Roles if a custom role should see Photos.
- `BLOB_READ_WRITE_TOKEN` (already needed for files) — photos are stored in the same private Blob store.
- Try one large zip on Vercel (for example 200 photos): it streams, but if the function's response limit or time limit cuts it, download in smaller selections.
- On an iPhone, add ProTech OS to the Home Screen and take a test photo with the signal off, then on: it should upload by itself.


### Photo dictation

Set the team's Deepgram key in Admin → Integrations → Plaud recorder. The Plaud switch is independent. A Member key can mint 30-second usage tokens to start live transcription. Keys without that permission can transcribe a recording on stop. With no key, the browser handles speech. Both paths keep typed text and accept keyboard input. Voice processing can send audio to Deepgram or the browser's speech provider. Photos does not store the dictation recording. It sends only the unfinished audio for a recorded retry if the live session drops. Sound recorded as part of a video stays with that video.
