# Files: a simple Drive for ProTech OS — feature list

New in ProTech OS (Ben, Dec 13: "implement a file system, kind of like Google Drive, just simple"). One **Files** module in the sidebar (Operations) with company folders anyone with access can make ("Manuals", "Templates", an admins-only "HR"), and a folder for **every customer and every job** that exists without anyone making it (Files › Customers › Smith Residence › Theater). The same folder shows as a **Files tab** on the customer's page and on the job's page. Documents ProTech OS already keeps for a customer or job (signed Sign PDFs, proposal and change-order PDFs, the Projects module's job documents, change-order photos, consultation recordings) appear in that folder read-only as **From Sign**, **From Projects** … without being copied.

Status: built. `S` = server test `tests/server/drive.test.ts`; `B` = browser test `tests/e2e/drive.spec.ts` (desktop and phone).

## Screens

| Where | File | What |
| --- | --- | --- |
| Sidebar → **Files** (`/files`, `/files/customers`, `/files/folder\|customer\|job/<id>`) | `client/src/pages/drive/DriveApp.tsx` | The browser, search across folders, the Trash link. |
| `/files/trash` | `DriveApp.tsx` `TrashView` | What you may restore, where it was, who trashed it, when it goes; Restore; Delete (Files manage); Empty trash (admins). |
| Customer → **Files** tab, Job → **Files** tab | `client/src/pages/drive/FilesTab.tsx` | The same browser starting in the customer's or job's folder, with "Open in Files". |
| The browser itself | `client/src/pages/drive/DriveBrowser.tsx`, `upload.ts` | Breadcrumbs, list / grid, sort, upload with progress, drag and drop, preview, rename, move, new folder, trash, "From other modules". |

## Features

| ID | Feature | Why | Code | Test |
| --- | --- | --- | --- | --- |
| FIL-001 | **Files** module (`drive` key, sidebar "Files", Operations) with view / edit / manage on the Roles page like every module. Defaults: Admin manage, Project Manager edit, Virtual Assistant edit, Technician view; other existing roles none (migration 0038). | Ben: "kind of like Google Drive"; roles control modules (D-14) | `shared/modules.ts`, `migrations/0040_drive.sql` | S "gives each built-in role…" |
| FIL-002 | Company folders: anyone with Files **edit** makes, renames, moves and trashes folders and files at the top level and inside company folders. | "Manuals", "Templates" | `server/drive/service.ts` `createFolder` | S, B |
| FIL-003 | **Admins only** folders (e.g. HR): an admin ticks it when making a company folder or from its menu; only admins signed in see the folder and everything inside it, in lists, downloads, search and the trash. Bot tokens never see them. | "HR — admin only" | `server/drive/places.ts` `canSee` | S "technicians browse…", "bot tools" |
| FIL-004 | Customer and job folders exist without anyone making them: Files › Customers lists every customer (merged and removed ones left out) and a customer's folder lists its jobs; the folder row is made the first time anyone opens it. A job's folder shows inside its customer's folder, worked out when read, so it follows the job; names follow D-Tools renames. A merged duplicate's folder opens the kept customer's. Customer and job folders cannot be renamed, moved or trashed. | "automatic folders per customer and per job" | `ensureCustomerFolder`, `ensureJobFolder`, `listPlace` | S "every customer and job has a folder…" |
| FIL-005 | Customers' and jobs' folders also need Customers view (the job hub's level), so they are hidden from people who cannot open customers. Technicians (Customers view) see every job's folder, as they see every job hub. | "jobs they can see" | `seesCustomers` | S "a role without Files…" |
| FIL-006 | Technicians (Files view) **add files and folders to customer and job folders** and rename, move or trash **what they added**; other people's files they open and download only. Files edit can change anything they can see. | "technicians view + upload to job folders" | `canAdd`, `canChange` | S, B "a technician adds files…" |
| FIL-007 | Every request is checked on the server: a place or file you may not see answers 404 (the same as a missing one, so ids cannot be probed); a change you may not make answers 403. | Plan §5 | `places.ts`, `routes.ts` | S |
| FIL-020 | Upload several files at once with a progress bar per file (three at a time), cancel, and a summary ("2 of 2 uploaded"). | Ben | `DriveBrowser.tsx` `startUploads`, `UploadPanel` | B |
| FIL-021 | Desktop: drop files anywhere on the folder; an outline says where they go. Phones: Upload opens the phone's picker (Photo Library, Take Photo, Files on iPhone) and a camera button goes straight to the camera. | "drag-and-drop on desktop, the phone file/camera picker" | `dropHandlers`, `drive-camera-input` | B "drag files…", "technician…" (phone) |
| FIL-022 | Two upload paths. The server first checks the person may add files there and records the file as uploading. Files up to **4 MB** then go through the server; **bigger files (up to 2 GB) go from the browser straight to private Vercel Blob** with a token for that one pathname, that size and 30 minutes, and the server checks the stored object's size before the file is listed. Only finished files are listed. | Vercel requests stop at about 4.5 MB; big PDFs and videos | `planUpload`, `receiveUpload`, `completeUpload`; `server/platform/files.ts` `grantUpload`, `size` | S "small files go through the server, big files straight to Blob…" |
| FIL-023 | A direct upload bigger than announced is refused and its object removed; an upload that never finished is cleared (row and object) by the daily job after a day; a body that does not match the announced size is refused. | No stray storage | `completeUpload`, `emptyTrash` | S "a direct upload bigger…", "local storage…" |
| FIL-024 | Any file type is accepted. Downloads are always `nosniff`; only images, PDFs, video and audio may open in the page, everything else downloads. | Simple Drive; safe | `sendStored` | S |
| FIL-025 | Downloads: every request checks access. Small files come through the server; bigger files (Blob) get a redirect to a **signed URL that expires in 5 minutes**. No permanent public URL ever exists. | Hard rule: no public file URLs | `sendStored`, `signedReadUrl` | S |
| FIL-030 | **From other modules**, read-only, in the customer's or job's folder (not copied): **Sign** documents (the signed PDF once completed, else the document as sent, with its status; proposal and change-order signing documents in their job's folder, the rest in the customer's; voided ones left out). | "existing documents appear in the right folder without copying" | `server/drive/linked.ts` | S "shows Sign PDFs…" |
| FIL-031 | From **Projects**: a job's documents (floor plans, proposals, other) from the Projects module. | Job documents | `linkedForJob` | S |
| FIL-032 | From **Change orders**: photos taken for a job's change-order lines; and any other `core.files` row filed against the customer or the job. | Field photos already stored | `linkedForJob`, `linkedForCustomer` | S |
| FIL-033 | From **Consultations**: a customer's consultation recordings (Proposals view). | Recordings already stored | `linkedForCustomer` | – |
| FIL-034 | Each one needs its own module's view level (a technician without Sign never sees proposal or change-order PDFs, which carry prices) and the folder's own rules; downloads through `/api/drive/linked/<source>/<id>` check both every time. "Open in Sign / Projects" links to the record. | Money never shows to field roles (D-39) | `loadLinked`, `GET /linked/:source/:id` | S |
| FIL-040 | Browse: breadcrumbs (Files › Customers › Smith Residence › Theater › Drawings), list and grid views (remembered per browser), sort by name, last changed or size, a filter box on long folders and on Customers. | Ben | `DriveBrowser.tsx` | B |
| FIL-041 | Preview in the page: images, PDFs (every page, drawn by the same viewer as Sign, so iPhone shows all pages), video and audio; Download from the preview or the menu. | "preview images and PDFs in the page" | `PreviewDialog` | B |
| FIL-042 | Rename, Move (browse to any folder you may add to: a company folder, a customer's or a job's, and Move here), New folder. A folder cannot go inside itself; admins-only folders stay with the company folders. | Ben | `NameDialog`, `MoveDialog`, `moveFile`, `moveFolder` | S "moves files and folders…", B |
| FIL-043 | **Trash**: trashing a folder hides everything inside it; Restore puts it back where it was (or, if the folder it was in is still in the trash, where that folder stood). Each entry shows where it was, who trashed it and the day it goes. | "trash (restore within 30 days)" | `trashFile`, `restoreFile`, `listTrash` | S "trash, restore…", "technicians see and restore only…", B |
| FIL-044 | Daily job `drive-trash` (08:29 UTC) deletes for good what has been in the trash for **30 days**, folders with everything inside them and their stored files. Files **manage** can delete one item for good from the trash; admins can **Empty trash** now. | "a daily job empties it" | `server/drive/jobs.ts`, `emptyTrash`, `vercel.json` | S |
| FIL-045 | Search by name across every folder you may see: files, folders, and customers' and jobs' folders by name, with where each one is; a file opens in preview or "Show folder". Trashed and admins-only things are left out for those who may not see them. | "search by name across folders you can see" | `searchDrive`, `SearchResults` | S "finds files…", B |
| FIL-046 | Every change is in the audit log (`drive.folder_created`, `drive.file_uploaded` with the path it took, `…_renamed`, `…_moved`, `…_trashed`, `…_restored`, `…_deleted`, `drive.trash_emptied`). | Plan §5 | `routes.ts` | – |
| FIL-050 | **Files tab** on the customer page and the job page: the same browser starting in that folder; you can go into subfolders (and a customer's jobs) but not above it; "Open in Files". The pages' desktop layout is unchanged (one more tab). | "a Files tab on the customer page and on the job page (same component)" | `FilesTab.tsx`, `crm/customer-hub.tsx`, `crm/customers.tsx`, `crm/job.tsx` | B |
| FIL-051 | Phones first: 40 px rows and buttons, names truncate, size and date on a second line, dialogs full width, no sideways scroll. | UI-030..038 | `DriveBrowser.tsx` | B (phone project) |
| FIL-060 | Bot tool `drive_list` (read): a place's folders, files and "from other modules" documents, by customerId, jobId or place. | GrokBot finds a job's files | `server/drive/tools.ts` | S "drive_list and drive_search…" |
| FIL-061 | Agents can list, search and inspect visible files. Folder creation, renaming and same-area file moves require Files edit access and `drive:write`. Customer and job areas also require CRM read access. No upload, sharing or deletion tool. | Scoped to the caller | `tools.ts`, `organize.ts` | S |

## Interfaces

| What | Where | Notes |
| --- | --- | --- |
| `FileStorage.size`, `grantUpload`, `signedReadUrl`; `storedSize()` | `server/platform/files.ts` | New optional storage methods: object size without downloading it (Blob `head`, local `stat`); a Blob client token for one pathname, size and expiry (`generateClientTokenFromReadWriteToken`); a signed GET URL that expires (`issueSignedToken` + `presignUrl`). Local storage has no `grantUpload`, so development uploads always go through the server. |
| Places (`root`, `customers`, `folder:<id>`, `customer:<id>`, `job:<id>`) | `shared/drive.ts` | Used by the API, the page addresses and the bot tools. |

## Data (migration `0040_drive.sql`, `core` schema)

`drive_folders` (kind folder / customer / job, parent, customer or job, admins only, trashed at / by) and `drive_items` (folder, name, type, size, SHA-256 when it came through the server, storage key, uploading / ready, added by, trashed at / by). Documents from other modules stay in their own tables.

## Decisions made for Ben

- **Technicians**: view plus **add** to customers' and jobs' folders (not company folders), and they can rename, move or trash what they added. Project managers and virtual assistants: edit. Ben can change any of this on the Roles page.
- **"Admins only" means admins**, not "Files manage": an admin role signed in. Bot tokens never see those folders, even an admin's token.
- **Every customer's and job's folder is visible to everyone with Files and Customers**, as job hubs are today (there is no per-job crew restriction in ProTech OS).
- **Sizes**: up to 2 GB per file. Files over 4 MB go straight to Blob and are downloaded through a 5-minute signed link; smaller ones go through the server.
- **Proposal and change-order PDFs** show as Sign documents (that is where ProTech OS keeps them) and only to people with Sign; intakes have no attachments today, so nothing comes from Intake.
- **Empty trash now** is for admins (it also empties admins-only folders); Files managers can delete single items for good.
- The shell's global search does not include Files yet (its groups are per module, not per folder); Files has its own search box.

## Before going live

1. `BLOB_READ_WRITE_TOKEN` is already set (Sign and every module use it): nothing new. Big uploads use the same private store.
2. Check on the preview deployment that a file over 4 MB uploads (the store must allow client uploads; the page's security policy already allows `vercel.com/api/blob` and `*.blob.vercel-storage.com`).
3. On the preview deployment, open the preview of a PDF over 4 MB: the page reads it from the signed Blob link, which needs the Blob host to allow the app's origin (CORS). If it does not, the preview says it could not load and Download still works.
4. Cron `/api/jobs/drive-trash` is in `vercel.json`.
5. Roles page: check the Files level for any custom roles (they start with none).
