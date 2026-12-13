# Photos (CompanyCam-lite): feature list

Ben, Dec 13: *"a version of CompanyCam ... a light version ... a place for technicians to take photos of a project, mark them up with a little drawing, caption the photos, and organize it by project. They should live within the client's profile ... a camera button or a photos section ... replace our CompanyCam."* The CompanyCam importer (moving every photo over) is a separate build that stores photos through `server/photos/api.ts` (below). ID prefix **PHO**.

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
| Photos `/photos` (sidebar "Photos") | `client/src/pages/photos/PhotosPage.tsx` | All photos, newest first, filtered by job, customer, tag, person and date, with a caption/tag search; admins can show deleted photos. **Take photos** picks the job first (recent jobs on top). On phones the filters fold behind "Filters". |
| Everywhere (signed in) | `UploadDock` in `client/src/App.tsx` | A small floating "Uploading…" pill while photos wait; opens the queue with progress, Retry and Remove. |

## Data (migration `0038_photos.sql`)

`core.photos`: job (`core.projects`) and/or customer, taken at, taken by (id and name), caption, tags (lower case), GPS, source (`app` / `companycam`) and source ref (unique together), extra JSON, the markup as vector JSON, its time and author, deleted at/by. The image copies are `core.files` rows (module `photos`, entity `photo`): original, display, thumbnail and the marked-up render. The migration gives existing built-in roles their Photos level.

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
| PHO-010 | Camera button on the job page header and in the job's Photos tab (`capture="environment"`, several at once), plus **From library** for photos already on the phone | Taking photos on site, phone first | `client/src/pages/photos/components.tsx` `CameraButton`, `TakePhotosButtons` | B "a technician takes photos…" |
| PHO-011 | The browser makes every copy: original (longest side ≤ 2560 px, JPEG 0.85), display 1600 px, thumbnail 400 px. EXIF time (with its offset) and GPS are read first; no EXIF time → now. If the copies would pass ~3.9 MB the original steps down in quality, then size. iPhone HEIC: Safari decodes it (and usually hands over a JPEG); a browser that cannot decode a photo sends it as it is when small enough, else says so | The server never resizes; each upload stays under the 4 MB request limit | `prepare.ts`, `exif.ts` | S "reads DateTimeOriginal…", B (2560 px original, EXIF time and GPS) |
| PHO-012 | Upload queue kept in IndexedDB until each photo is uploaded; one upload at a time with a progress bar | Signal drops on site; the app may be closed | `queue.ts` | B |
| PHO-013 | Network and server errors retry by themselves (5 s doubling to 5 min; at once when the phone is back online or the app is reopened); a refused photo shows the reason with Retry and Remove | Nothing lost, nothing stuck silently | `queue.ts`, `UploadDock` | B (dock disappears when done) |
| PHO-014 | Each photo has a client id; uploading it again returns the same photo | Retries never duplicate | `POST /api/photos/upload` (`app:upload:<id>`) | S "a retry with the same clientId…" |
| PHO-015 | One request carries the details and all copies (framed body); only image types; cut-off uploads are refused | All-or-nothing retries | `server/photos/routes.ts`, `shared/photos.ts` `frameHeader` | S |
| PHO-020 | Customer page **Take photos**: choose one of their jobs or "no job", then Camera or From library | Photos live in the client's profile | `TakePhotosDialogButton` | B "the customer's Photos tab…" |
| PHO-021 | Global **Take photos** (Photos page): job picker with the person's recent jobs on top (jobs they photographed in the last 60 days, jobs they are crewed on within a week of today), then active jobs; search by job, number or customer | "pick the job first" | `GET /api/photos/jobs`, `JobChooser` | S "the job picker…", B |
| PHO-030 | Caption (saved on Enter or leaving the field) and tags edited inline in the viewer; tag suggestions from existing tags; tags are trimmed and lower-cased | Captions and tags | `CaptionField`, `TagField`, `PATCH /api/photos/:id` | S, B |
| PHO-031 | Markup tools: freehand pen, arrow, line, box, circle, text | "mark them up with a little drawing" | `markup.tsx` | B (pen, arrow, box) |
| PHO-032 | Six colors, three stroke sizes, undo, redo, clear; touch and mouse (pointer events) | Usable on a phone with a finger | same | B |
| PHO-033 | Saving keeps the drawing as vector shapes (fractions of the photo, so it fits any copy) and a flattened JPEG made in the browser at the original's size; reopening shows the shapes to edit again | Edit later without losing quality | `PUT /api/photos/:id/markup` | S "saves the drawing and a flattened copy…", B |
| PHO-034 | The original is never changed; the viewer shows the marked-up copy with a **Show original** toggle | Keep the evidence | viewer | S (original bytes unchanged), B |
| PHO-035 | Saving with no shapes (or Clear then Save) removes the markup and its render; a replaced render's file is deleted | No orphan files | `DELETE /api/photos/:id/markup` | S |
| PHO-040 | `photos` module key: Project Manager manage, Technician edit, Virtual Assistant view, admins all | Per role and per user, like every module | `shared/modules.ts`, migration 0038 | S |
| PHO-041 | Seeing photos needs Photos "view" and Customers "view"; checked on every route, including the image files | Technicians see photos of jobs they can see | `server/photos/service.ts` | S "…cannot see jobs, so not their photos either" |
| PHO-042 | Technicians change only their own photos (caption, tags, markup, move) | Ben's rule | `canEditPhoto` | S |
| PHO-043 | Project managers and admins change everyone's | Ben's rule | same | S |
| PHO-044 | Admins delete (soft) and restore; deleted photos are hidden (404) for everyone else and listed for admins under "Deleted photos" | Nothing is lost by a wrong tap | `DELETE /api/photos/:id`, `POST …/restore` | S, B "an admin deletes and restores…" |
| PHO-045 | Images only through the server (`/api/photos/:id/image/thumb|display|original|annotated`), never public URLs; private browser caching with a version per file | No public file URLs | routes | S (401 signed out) |
| PHO-050 | Timeline: grouped by day, newest first, a grid of thumbnails (3 across on phones), pen badge on marked-up photos, caption on the tile, "Load more" | CompanyCam-style feed | `PhotoTimeline` | B |
| PHO-051 | Job page Photos tab with its count, waiting uploads for the job | Organized by project | `JobPhotosTab` | B |
| PHO-052 | Customer page Photos tab: every job's photos, job filter chips including "No job" | Lives in the client's profile | `CustomerPhotosTab` | B |
| PHO-053 | Photos page across all jobs: filters by job, customer, tag, person, from/to date (Eastern days), caption and tag search | Find a photo later | `PhotosPage`, `GET /api/photos`, `/facets` | S "filters by job, customer…", B |
| PHO-054 | Full-screen viewer: swipe (or arrow keys and buttons) between photos, caption, tags, who and when, job and customer links, a map link when the photo has GPS, Download | Tap to open | `PhotoViewer` | B |
| PHO-060 | Select several (or a whole day) on any timeline | Bulk actions | `PhotoTimeline` | B |
| PHO-061 | Download the selection (or a job's or customer's photos) as a zip streamed by the server: originals named "<job>/<date time> <caption>.jpg", the marked-up copy next to its original, and `photos.csv` with captions, tags and GPS. Up to 500 photos per zip | Hand photos to a client or an inspector | `GET /api/photos/zip` | S, B |
| PHO-062 | Move the selection to another job (the customer follows the job) | Photos taken under the wrong job | `POST /api/photos/move`, `MoveDialog` | S |
| PHO-070 | MCP `photos_list` (photos:read): a job's or customer's photos with caption, tags, who, when, GPS and the image path | GrokBot reads the photo log | `server/photos/tools.ts` | S |
| PHO-071 | MCP `photos_add_caption` (photos:write): set or append a caption; audited | Bots label photos from call summaries | same | S |
| PHO-080 | Every change is audited (uploaded, updated, marked up, moved, deleted, restored, downloaded) | Who did what | routes | S |
| PHO-090 | Places that already take photos stay as they are: ProTrack received photos, the change-order capture photo (job → Change orders). The daily report has no photos, so there is nothing to link into the Photos tab | No unrequested changes | — | existing specs |

## Notes and decisions made for Ben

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
