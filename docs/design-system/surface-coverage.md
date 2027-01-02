# Design surface coverage

Run `node scripts/ui-surface-coverage.mjs` to check this inventory. After reviewing route changes, regenerate it with `--write`. Check URL guards and path parsers in the exceptional routes list manually when adding non-declarative routing.

The route scan reads Wouter declarations, the nested Proposals router, explicit link guards and the Files, Photos and Calculator path parsers. Each path represents a family including its parameter values, query strings and permission variants. A wildcard also covers a module fallback. The same URL can lead to different destinations depending on role or sign-in state.

See the [component inventory](component-inventory.md) for local controls and the separate review step for changing that baseline.

## Design policy

The [client entry](../../client/src/main.tsx) wraps the application with [DesignSurfaceProvider](../../client/src/components/ui/design-surface.tsx). Its [stylesheet](../../client/src/components/ui/design-surface.css) and document tokens reach lazy-loaded screens and portalled elements. Shared page and sidebar search use `SearchSurface`. The classes describe the intended treatment. Verify layout, contrast, scrolling, focus and fallback behavior in the browser separately.

Server-generated files, emails, third-party frames and manual download error responses (`/os-manuals/:objectPath(*)` and `/api/manuals/download-zip`) live outside the client entry. Preserve their independent formatting.

| Class | Entries | Surface |
| --- | ---: | --- |
| Staff | 186 | AppShell navigation and eligible search surfaces. Content and actions stay solid. |
| Editor | 1 | Staff shell with a tablet immersive mode. Drawing tools and canvas remain unobstructed. |
| Portal | 2 | Private portal navigation. Keep transaction controls and customer data solid. |
| Standalone | 21 | Entry, device, private link or document view. Style DocFrame navigation where present. Preserve solid content, printing and independent branding. |
| Mount | 18 | Nested route family. See the child router for individual destinations. |
| Redirect | 40 | No independent visual surface. Check its destination. |

## Source reachability

Following local static and literal dynamic imports and re-exports from `main.tsx` reaches 542 of 551 TSX modules under `client/src/pages`, including supporting components. Tree shaking and runtime execution can narrow this set. Unlinked modules below have no detected import path from this entry.
- Outside the entry graph — `pages/inventory-app/components/inventory/barcode-scanner.tsx`
- Outside the entry graph — `pages/inventory-app/components/inventory/item-card.tsx`
- Outside the entry graph — `pages/inventory-app/components/inventory/mcp-access-card.tsx`
- Outside the entry graph — `pages/projects-app/components/mcp-admin.tsx`
- Outside the entry graph — `pages/protrack-app/components/package-filters.tsx`
- Outside the entry graph — `pages/sign/components/brand.tsx`
- Outside the entry graph — `pages/timeclock-app/components/overtime-review.tsx`
- Outside the entry graph — `pages/timeclock-app/components/payroll-routing.tsx`
- Outside the entry graph — `pages/timeclock-app/hooks/use-mobile.tsx`

## [App.tsx](../../client/src/App.tsx)

| Path or state | Component or marker | Class |
| --- | --- | --- |
| `/c/:token` | `CustomerLinkPage` | Standalone |
| `/i/:token` | `IntakeClientPage` | Standalone |
| `/service-access/sample` | `MembershipSample` | Standalone |
| `/service-access/:token` | `ServicePortal` | Standalone |
| `/job-access` | `PrivateJobAccess` | Standalone |
| `/pay/:token` | `PayPage` | Standalone |
| `/pay/:token/receipt/:paymentId` | `ReceiptPage` | Standalone |
| `/pay/:token/invoice` | `PrintableInvoice` | Standalone |
| `/portal/:token/*?` | `PortalApp` | Mount |
| `/origin/shared/:token` | `OriginSharedApp` | Standalone |
| `/mission-control/device` | `MissionControlDeviceLink` | Standalone |
| `/mission-control` | `MissionControlScreen` | Standalone |
| `/account/:token` | `AccountLinkPage` | Standalone |
| `/setup` | `SetupPage` | Standalone |
| `/login` | `LoginPage` | Standalone |
| `(authentication challenge)` | `MfaPage` | Standalone |
| `(loading)` | `AppOpening` | Standalone |
| `(unavailable)` | `text-unavailable` | Standalone |
| `/sign/:token` | `SignPage` | Standalone |
| `/` | `HomePage` | Staff |
| `/login` | `Redirect` | Redirect |
| `/setup` | `Redirect` | Redirect |
| `/m/crm` | `Redirect` | Redirect |
| `/m/intake` | `Redirect` | Redirect |
| `/intake` | `IntakePage` | Staff |
| `/m/sign` | `Redirect` | Redirect |
| `/sign` | `SignDashboard` | Staff |
| `/sign/documents` | `SignDocuments` | Staff |
| `/sign/documents/new` | `SignDocumentNew` | Staff |
| `/sign/documents/:id` | `SignDocumentDetail` | Staff |
| `/sign/templates` | `SignTemplates` | Staff |
| `/sign/contacts` | `SignContacts` | Staff |
| `/sign/settings` | `SignSettings` | Staff |
| `/m/proposals` | `Redirect` | Redirect |
| `/m/projects` | `Redirect` | Redirect |
| `/m/inventory` | `Redirect` | Redirect |
| `/inventory/*?` | `InventoryApp` | Mount |
| `/m/timeclock` | `Redirect` | Redirect |
| `/timeclock/*?` | `TimeclockApp` | Mount |
| `/m/protrack` | `Redirect` | Redirect |
| `/protrack/*?` | `ProtrackApp` | Mount |
| `/conduit` | `ConduitCalculator` | Staff |
| `/calculator/*?` | `CalculatorApp` | Mount |
| `/m/origin` | `Redirect` | Redirect |
| `/origin/*?` | `Redirect` | Redirect |
| `/jobs/*?` | `ProjectsApp` | Mount |
| `/proposals/*?` | `ProposalsApp` | Mount |
| `/m/kgear` | `Redirect` | Redirect |
| `/kgear` | `Redirect` | Redirect |
| `/m/rackbuilder` | `Redirect` | Redirect |
| `/rack-builder/*?` | `RackBuilderApp` | Mount |
| `/m/layout` | `Redirect` | Redirect |
| `/layout/*?` | `LayoutApp` | Mount |
| `/m/autosms` | `Redirect` | Redirect |
| `/auto-sms/*?` | `AutoSmsApp` | Mount |
| `/m/missioncontrol` | `Redirect` | Redirect |
| `/mission-control/*?` | `Redirect` | Redirect |
| `/m/balances` | `Redirect` | Redirect |
| `/balances/*?` | `BalancesApp` | Mount |
| `/m/service` | `Redirect` | Redirect |
| `/service/*?` | `ServiceApp` | Mount |
| `/invoices` | `InvoicesPage` | Staff |
| `/invoices/:id` | `InvoiceDetailPage` | Staff |
| `/payments` | `PaymentsPage` | Staff |
| `/accounting` | `AccountingPage` | Staff |
| `/m/photos` | `Redirect` | Redirect |
| `/photos/*?` | `PhotosPage` | Mount |
| `/m/drive` | `Redirect` | Redirect |
| `/files/*?` | `DriveApp` | Mount |
| `/m/parkingtickets` | `Redirect` | Redirect |
| `/parking-tickets/*?` | `ParkingApp` | Mount |
| `/m/onboarding` | `Redirect` | Redirect |
| `/onboarding/*?` | `OnboardingApp` | Mount |
| `/m/purchasing` | `Redirect` | Redirect |
| `/purchasing/*?` | `PurchasingApp` | Mount |
| `/m/:key` | `ModulePage` | Staff |
| `/customers` | `CustomersPage` | Staff |
| `/customers/:id` | `CustomerDetailPage` | Staff |
| `/pipeline` | `PipelinePage` | Staff |
| `/follow-ups` | `FollowUpsPage` | Staff |
| `/projects` | `ProjectsPage` | Staff |
| `/projects/:id` | `ProjectDetailPage` | Staff |
| `/products` | `ProductsPage` | Staff |
| `/crm/review` | `ReviewPage` | Staff |
| `/crm/d-tools` | `Redirect` | Redirect |
| `/crm/job-links` | `JobLinksPage` | Staff |
| `/inbox` | `InboxPage` | Staff |
| `/inbox/answered` | `InboxPage` | Staff |
| `/feedback` | `FeedbackPage` | Staff |
| `/feedback/:id` | `FeedbackThread` | Staff |
| `/messages` | `MessagesPage` | Staff |
| `/notifications` | `NotificationsPage` | Staff |
| `/account` | `AccountPage` | Staff |
| `/activity/:app` | `ActivityPage` | Staff |
| `/settings/notifications/:app` | `SettingsHub` | Staff |
| `/settings/:group?` | `SettingsHub` | Staff |
| `/more` | `MorePage` | Staff |
| `/design` | `DesignPage` | Staff |
| `/admin/feedback` | `FeedbackPage` | Staff |
| `/admin/users` | `UsersPage` | Staff |
| `/admin/roles` | `RolesPage` | Staff |
| `/admin/tokens` | `TokensPage` | Staff |
| `/admin/data-move` | `DataMovePage` | Staff |
| `/admin/data-move/dtools` | `Redirect` | Redirect |
| `/admin/data-move/companycam` | `CompanyCamMovePage` | Staff |
| `/admin/business-rules` | `BusinessRulesPage` | Staff |
| `/admin/health` | `IntegrationHealthPage` | Staff |
| `/admin/integrations` | `IntegrationsPage` | Staff |
| `/admin/vendor-credentials` | `VendorCredentialsPage` | Staff |
| `/admin/automations` | `AutomationsPage` | Staff |
| `/my-day` | `MyDayPage` | Staff |
| `/job-settings` | `JobSettingsPage` | Staff |
| `*` | `NotFoundPage` | Staff |

## [pages/autosms/AutoSmsApp.tsx](../../client/src/pages/autosms/AutoSmsApp.tsx)

| Path or state | Component or marker | Class |
| --- | --- | --- |
| `/auto-sms` | `Dashboard` | Staff |
| `/auto-sms/templates` | `Templates` | Staff |
| `/auto-sms/messages` | `Messages` | Staff |
| `/auto-sms/conversations` | `Conversations` | Staff |
| `/auto-sms/settings` | `SettingsPage` | Staff |
| `/auto-sms/*` | `NotFound` | Staff |

## [pages/balances/BalancesApp.tsx](../../client/src/pages/balances/BalancesApp.tsx)

| Path or state | Component or marker | Class |
| --- | --- | --- |
| `/balances` | `Home` | Staff |
| `/balances/invoices/:siteId` | `InvoicesPage` | Staff |
| `/balances/*` | `NotFound` | Staff |

## [pages/calculator/CalculatorApp.tsx](../../client/src/pages/calculator/CalculatorApp.tsx)

| Path or state | Component or marker | Class |
| --- | --- | --- |
| `/calculator` | `Redirect` | Redirect |
| `/calculator/kgear` | `KgearCalculator` | Staff |
| `/calculator/origin/*?` | `OriginApp` | Mount |

## [pages/drive/DriveApp.tsx](../../client/src/pages/drive/DriveApp.tsx)

| Path or state | Component or marker | Class |
| --- | --- | --- |
| `/files` | `DriveBrowser` | Staff |
| `/files/customers` | `DriveBrowser` | Staff |
| `/files/trash` | `TrashView` | Staff |
| `/files/folder/:id` | `DriveBrowser` | Staff |
| `/files/job/:id` | `DriveBrowser` | Staff |
| `/files/customer/:id` | `DriveBrowser` | Staff |

## [pages/inventory-app/InventoryApp.tsx](../../client/src/pages/inventory-app/InventoryApp.tsx)

| Path or state | Component or marker | Class |
| --- | --- | --- |
| `/inventory` | `SearchPage` | Staff |
| `/inventory/catalog/:productId/:itemId` | `ItemCatalogPage` | Staff |
| `/inventory/reservations` | `ReservationsPage` | Staff |
| `/inventory/staging` | `StagingPage` | Staff |
| `/inventory/inventory` | `HomePage` | Staff |
| `/inventory/location/:locationId/:folderId` | `LocationPage` | Staff |
| `/inventory/location/:locationId` | `LocationPage` | Staff |
| `/inventory/search` | `Redirect` | Redirect |
| `/inventory/logs` | `LogsPage` | Staff |
| `/inventory/low-stock` | `LowStockPage` | Staff |
| `/inventory/low-stock/:locationSlug` | `LowStockLocationPage` | Staff |
| `/inventory/settings` | `SettingsPage` | Staff |
| `/inventory/*` | `NotFound` | Staff |

## [pages/layout/LayoutApp.tsx](../../client/src/pages/layout/LayoutApp.tsx)

| Path or state | Component or marker | Class |
| --- | --- | --- |
| `/layout` | `HomePage` | Staff |
| `/layout/icons` | `IconsPage` | Staff |
| `/layout/jobs/:coreProjectId` | `JobPage` | Staff |
| `/layout/plans/:planId` | `EditorPage` | Editor |
| `/layout/*` | `Redirect` | Redirect |

## [pages/onboarding/OnboardingApp.tsx](../../client/src/pages/onboarding/OnboardingApp.tsx)

| Path or state | Component or marker | Class |
| --- | --- | --- |
| `/onboarding` | `HomePage` | Staff |
| `/onboarding/step/:id` | `StepPage` | Staff |
| `/onboarding/library` | `LibraryPage` | Staff |
| `/onboarding/library/:id` | `LibraryItemPage` | Staff |
| `/onboarding/tools` | `ToolsPage` | Staff |
| `/onboarding/help` | `HelpPage` | Staff |
| `/onboarding/help/new` | `NewHelpPage` | Staff |
| `/onboarding/help/:id` | `HelpDetailPage` | Staff |
| `/onboarding/equipment` | `EquipmentPage` | Staff |
| `/onboarding/team` | `TeamPage` | Staff |
| `/onboarding/people` | `PeoplePage` | Staff |
| `/onboarding/people/:id` | `PersonPage` | Staff |
| `/onboarding/practicals/:id` | `PracticalPage` | Staff |
| `/onboarding/reviews` | `ReviewsPage` | Staff |
| `/onboarding/content` | `ContentPage` | Staff |
| `/onboarding/content/:id` | `ContentItemPage` | Staff |
| `/onboarding/policies` | `PoliciesPage` | Staff |
| `/onboarding/audit` | `AuditPage` | Staff |
| `/onboarding/*` | `NotFoundPage` | Staff |

## [pages/origin/OriginApp.tsx](../../client/src/pages/origin/OriginApp.tsx)

| Path or state | Component or marker | Class |
| --- | --- | --- |
| `/calculator/origin` | `Dashboard` | Staff |
| `/calculator/origin/dashboard` | `Redirect` | Redirect |
| `/calculator/origin/project-builder` | `ProjectBuilder` | Staff |
| `/calculator/origin/database` | `DatabasePage` | Staff |
| `/calculator/origin/*` | `MissingCalculatorPage` | Staff |

## [pages/parking/ParkingApp.tsx](../../client/src/pages/parking/ParkingApp.tsx)

| Path or state | Component or marker | Class |
| --- | --- | --- |
| `/parking-tickets` | `ListPage` | Staff |
| `/parking-tickets/new` | `CapturePage` | Staff |
| `/parking-tickets/settings` | `SettingsPage` | Staff |
| `/parking-tickets/:id` | `TicketPage` | Staff |
| `/parking-tickets/*` | `NotFoundPage` | Staff |

## [pages/photos/PhotosPage.tsx](../../client/src/pages/photos/PhotosPage.tsx)

| Path or state | Component or marker | Class |
| --- | --- | --- |
| `/photos` | `PhotosPage` | Staff |
| `/photos/all` | `PhotosPage` | Staff |
| `/photos/:projectKey` | `PhotosPage` | Staff |

## [pages/portal/PortalApp.tsx](../../client/src/pages/portal/PortalApp.tsx)

| Path or state | Component or marker | Class |
| --- | --- | --- |
| `/portal/:token` | `PortalHome` | Portal |
| `/portal/:token/change-orders/:id` | `ChangeOrderPage` | Portal |
| `/portal/:token/proposals/:id` | `ProposalPage` | Standalone |

## [pages/projects-app/ProjectsApp.tsx](../../client/src/pages/projects-app/ProjectsApp.tsx)

| Path or state | Component or marker | Class |
| --- | --- | --- |
| `/jobs` | `Dashboard` | Staff |
| `/jobs/projects/:id` | `ProjectDetail` | Staff |
| `/jobs/settings` | `AdminSettings` | Staff |
| `/jobs/admin/audit` | `AdminAudit` | Staff |
| `/jobs/field-reports` | `FieldReports` | Staff |
| `/jobs/reports` | `Reports` | Staff |
| `/jobs/manuals` | `Manuals` | Staff |
| `/jobs/*` | `NotFound` | Staff |

## [pages/proposals/App.tsx](../../client/src/pages/proposals/App.tsx)

| Path or state | Component or marker | Class |
| --- | --- | --- |
| `/proposals/proposal/:publicationId` | `PublicationView` | Standalone |
| `/proposals/quotes/:quoteId/preview` | `QuotePreview` | Standalone |
| `/proposals` | `Navigate` | Redirect |
| `/proposals/overview` | `Overview` | Staff |
| `/proposals/dashboard` | `Navigate` | Redirect |
| `/proposals/studio` | `Studio` | Staff |
| `/proposals/assistant` | `Navigate` | Redirect |
| `/proposals/studio/:transcriptId` | `TranscriptDetail` | Staff |
| `/proposals/consultations` | `Consultations` | Staff |
| `/proposals/engineering` | `Engineering` | Staff |
| `/proposals/consultations/:consultationId` | `ConsultationDetail` | Staff |
| `/proposals/opportunities` | `Opportunities` | Staff |
| `/proposals/quotes` | `QuotesDirectory` | Staff |
| `/proposals/quotes/:quoteId` | `QuoteEditor` | Staff |
| `/proposals/history` | `ProposalHistory` | Staff |
| `/proposals/history/reconcile` | `ReconcileHistory` | Staff |
| `/proposals/history/:kind/:id` | `DToolsHistory` | Staff |
| `/proposals/projects` | `Projects` | Staff |
| `/proposals/projects/:projectId` | `ProjectDetail` | Staff |
| `/proposals/clients` | `Clients` | Staff |
| `/proposals/catalog` | `Catalog` | Staff |
| `/proposals/library` | `ProposalLibrary` | Staff |
| `/proposals/payments` | `Payments` | Staff |
| `/proposals/accounting` | `Accounting` | Staff |
| `/proposals/agents` | `AgentConnections` | Staff |
| `/proposals/settings` | `Settings` | Staff |
| `/proposals/*` | `NotFound` | Staff |

## [pages/protrack-app/ProtrackApp.tsx](../../client/src/pages/protrack-app/ProtrackApp.tsx)

| Path or state | Component or marker | Class |
| --- | --- | --- |
| `/protrack` | `Home` | Staff |
| `/protrack/settings` | `Settings` | Staff |
| `/protrack/photos` | `UnassignedPhotos` | Staff |
| `/protrack/audit-logs` | `AuditLogsPage` | Staff |
| `/protrack/returns` | `ReturnsPage` | Staff |
| `/protrack/returns/:id` | `ReturnDetail` | Staff |
| `/protrack/*` | `NotFound` | Staff |

## [pages/purchasing/PurchasingApp.tsx](../../client/src/pages/purchasing/PurchasingApp.tsx)

| Path or state | Component or marker | Class |
| --- | --- | --- |
| `/purchasing` | `ToOrderPage` | Staff |
| `/purchasing/ledger` | `LedgerPage` | Staff |
| `/purchasing/orders` | `OrdersPage` | Staff |
| `/purchasing/orders/:id` | `OrderDetailPage` | Staff |
| `/purchasing/returns` | `Redirect` | Redirect |
| `/purchasing/returns/:id` | `Redirect` | Redirect |
| `/purchasing/inbox` | `InboxPage` | Staff |
| `/purchasing/payment-run` | `PaymentRunPage` | Staff |
| `/purchasing/settings` | `SettingsPage` | Staff |
| `/purchasing/*` | `NotFoundPage` | Staff |

## [pages/rackbuilder/RackBuilderApp.tsx](../../client/src/pages/rackbuilder/RackBuilderApp.tsx)

| Path or state | Component or marker | Class |
| --- | --- | --- |
| `/rack-builder` | `HomePage` | Staff |
| `/rack-builder/jobs/:coreProjectId` | `JobPage` | Staff |
| `/rack-builder/racks/:rackId` | `BuilderPage` | Staff |
| `/rack-builder/media-boxes` | `MediaBoxes` | Staff |
| `/rack-builder/media-boxes/:boxId` | `MediaBoxEditor` | Staff |
| `/rack-builder/devices` | `DevicesPage` | Staff |
| `/rack-builder/projects/:pid/racks/:rid` | `Redirect` | Redirect |
| `/rack-builder/library` | `Redirect` | Redirect |
| `/rack-builder/*` | `Redirect` | Redirect |

## [pages/service/ServiceApp.tsx](../../client/src/pages/service/ServiceApp.tsx)

| Path or state | Component or marker | Class |
| --- | --- | --- |
| `/service/overview` | `Contracts` | Staff |
| `/service/contracts` | `Contracts` | Staff |
| `/service/contracts/:id` | `ContractDetail` | Staff |
| `/service` | `TicketsPage` | Staff |
| `/service/tickets/:id` | `TicketPage` | Staff |
| `/service/sites` | `SitesPage` | Staff |
| `/service/sites/:id` | `SiteDetailPage` | Staff |
| `/service/check-ins` | `CheckIns` | Staff |
| `/service/check-ins/:id` | `CheckIns` | Staff |
| `/service/plans` | `PlansPage` | Staff |
| `/service/*` | `NotFoundPage` | Staff |

## [pages/timeclock-app/TimeclockApp.tsx](../../client/src/pages/timeclock-app/TimeclockApp.tsx)

| Path or state | Component or marker | Class |
| --- | --- | --- |
| `/timeclock` | `Dashboard` | Staff |
| `/timeclock/timesheet` | `Timesheet` | Staff |
| `/timeclock/calendar` | `Calendar` | Staff |
| `/timeclock/settings` | `Settings` | Staff |
| `/timeclock/my-requests` | `MyRequests` | Staff |
| `/timeclock/reminder` | `ReminderAction` | Staff |
| `/timeclock/admin/reports` | `AdminReports` | Staff |
| `/timeclock/admin/projects` | `AdminProjects` | Staff |
| `/timeclock/admin/users` | `AdminUsers` | Staff |
| `/timeclock/admin/requests` | `AdminRequests` | Staff |
| `/timeclock/admin/paychecks` | `AdminPaychecks` | Staff |
| `/timeclock/*` | `NotFound` | Staff |
