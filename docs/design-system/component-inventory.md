# Component inventory

Use the live /design catalog and the [design guide](README.md) to choose a shared control. This list flags places to inspect. A source site may serve many screens or repeat for every record.

Run `node scripts/ui-surface-coverage.mjs` from the app root. Use `--list-controls` for locations. If a family grows in one file, inspect the change and reuse the shared control where possible. For a necessary exception, explain the interaction beside the implementation and test it at phone and desktop widths. After review, run `node scripts/ui-surface-coverage.mjs --write-components` and inspect the diff. Route regeneration with `--write` leaves this baseline alone.

## Reading the results

- Count reachable JSX sites. Outside the three field primitives, the shared ui and ds directories are checked for raw fields, field overrides, unnamed icons and actions that require hovering. Exclude vendored liquid-glass controls and hidden inputs. Count a field’s explicit widget role alongside the field itself.
- Informational counts include `kit-field` for imported Input, Textarea, ChoiceField and SelectTrigger, `adapter-field` for fields imported from a local UI index, `styled-*` for native elements using a shared field class, and `native` for browser pickers, ranges, checkboxes, radio buttons and files. Test native keyboard and picker behavior separately.
- Check `field-edge` for private borders and corners, `field-fill` for backgrounds, `field-font` for typography and `field-bare` for removed edges or transparent fills. Each family counts once per field, even inside class helpers. A field may appear in several families. Use `--list-controls` to find the source lines and confirm any intentional inline editor treatment.
- Check legacy aliases and filter controls once at the source. Their imports count as shared styles. A `field-missing-base` flag means a definition no longer carries a recognized field class.
- Names starting with `local-` indicate possible adapters by declaration name. A domain component can share a name with a kit control. Treat these as informational leads and inspect the implementation before proposing any replacement.
- Picker searches use CommandInput and the shared embedded Input. Keep cmdk selection logic and give Command a descriptive label. Browser text prompts must use TextActionDialog so Cancel can never submit a blank answer.
- The native PDF text editor and three shared material controls are named explicitly. The Project materials name, quantity and pickup controls must retain their fixed mobile slots. Signing uses PDF coordinates. An editor marker is valid only for the expected file and element, once. The check rejects private text fields and field appearance overrides even during inventory regeneration.
- Keep controls discoverable without a mouse. An unnamed icon action, a button that is invisible until hover or a native choice with a private accent utility fails review even after inventory regeneration. Check wrapper visibility and computed colors in the browser too.
- Use Button for text-only Retry, Try again, More and Less commands. Give custom radio groups keyboard handling. The check covers literal command labels and same-file group markup. Exercise dynamic labels, composed groups and actual arrow-key behavior in the browser.
- Specialist interactions such as canvas controls, inventory scanning, package actions and printed tables can require native primitives. Keep their surrounding toolbars, dialogs and labels consistent. No app gets a blanket exemption.
- The scan reads literal classes and inline styles, including direct references to module constants. It can miss dynamic values, CSS rules, wrapper props and replacements with the same counts. Follow the [surface inventory](surface-coverage.md) and inspect rendered controls, motion and alignment in the browser.

## Summary

| Family | JSX sites |
| --- | ---: |
| adapter-field | 154 |
| button | 10 |
| combobox | 8 |
| dialog | 3 |
| editor-material-name | 1 |
| editor-material-pickup | 1 |
| editor-material-quantity | 1 |
| editor-pdf-text | 1 |
| kit-field | 1083 |
| listbox | 4 |
| local-Badge | 1 |
| local-Button | 1 |
| local-Checkbox | 1 |
| local-Dialog | 1 |
| local-Field | 7 |
| local-FilterSwitch | 1 |
| local-Input | 1 |
| local-Menu | 1 |
| local-SearchField | 1 |
| local-Segmented | 1 |
| local-Select | 1 |
| local-Switch | 1 |
| local-Tabs | 1 |
| local-Textarea | 1 |
| native | 133 |
| slider | 1 |
| styled-select | 1 |
| summary | 81 |
| table | 2 |

## Source locations

| Client source | Sites by family |
| --- | --- |
| [components/alphabet-index.tsx](../../client/src/components/alphabet-index.tsx) | slider 1 |
| [components/catalog-source.tsx](../../client/src/components/catalog-source.tsx) | kit-field 1 |
| [components/client-portal/send-to-client.tsx](../../client/src/components/client-portal/send-to-client.tsx) | kit-field 2 |
| [components/engineering/AskEngineering.tsx](../../client/src/components/engineering/AskEngineering.tsx) | kit-field 3, native 2 |
| [components/job-link.tsx](../../client/src/components/job-link.tsx) | combobox 1, kit-field 1, listbox 1 |
| [components/network/Power.tsx](../../client/src/components/network/Power.tsx) | kit-field 3 |
| [components/network/Workspace.tsx](../../client/src/components/network/Workspace.tsx) | kit-field 16, summary 4 |
| [components/upcoming-projects.tsx](../../client/src/components/upcoming-projects.tsx) | kit-field 1, native 1 |
| [connect/NewSession.tsx](../../client/src/connect/NewSession.tsx) | kit-field 5 |
| [connect/Recap.tsx](../../client/src/connect/Recap.tsx) | kit-field 4 |
| [connect/ReviewSpace.tsx](../../client/src/connect/ReviewSpace.tsx) | kit-field 4 |
| [connect/SessionPanel.tsx](../../client/src/connect/SessionPanel.tsx) | kit-field 1 |
| [messages/Composer.tsx](../../client/src/messages/Composer.tsx) | kit-field 4, native 3 |
| [messages/Dialogs.tsx](../../client/src/messages/Dialogs.tsx) | kit-field 4, native 1 |
| [messages/MessageActions.tsx](../../client/src/messages/MessageActions.tsx) | kit-field 3 |
| [messages/Search.tsx](../../client/src/messages/Search.tsx) | kit-field 4, native 1 |
| [pages/activity.tsx](../../client/src/pages/activity.tsx) | kit-field 1 |
| [pages/admin/archive-folders.tsx](../../client/src/pages/admin/archive-folders.tsx) | kit-field 5 |
| [pages/admin/automations.tsx](../../client/src/pages/admin/automations.tsx) | kit-field 1 |
| [pages/admin/business-rules.tsx](../../client/src/pages/admin/business-rules.tsx) | kit-field 5, local-Field 1 |
| [pages/admin/client-portal-card.tsx](../../client/src/pages/admin/client-portal-card.tsx) | kit-field 6 |
| [pages/admin/companycam-card.tsx](../../client/src/pages/admin/companycam-card.tsx) | kit-field 1 |
| [pages/admin/companycam-move.tsx](../../client/src/pages/admin/companycam-move.tsx) | kit-field 1 |
| [pages/admin/feedback-development.tsx](../../client/src/pages/admin/feedback-development.tsx) | kit-field 2 |
| [pages/admin/feedback.tsx](../../client/src/pages/admin/feedback.tsx) | kit-field 1 |
| [pages/admin/integrations.tsx](../../client/src/pages/admin/integrations.tsx) | kit-field 10, native 2 |
| [pages/admin/openrouter-card.tsx](../../client/src/pages/admin/openrouter-card.tsx) | kit-field 4 |
| [pages/admin/parcel-comparison.tsx](../../client/src/pages/admin/parcel-comparison.tsx) | kit-field 1 |
| [pages/admin/release-handoff.tsx](../../client/src/pages/admin/release-handoff.tsx) | kit-field 1 |
| [pages/admin/roles.tsx](../../client/src/pages/admin/roles.tsx) | kit-field 4 |
| [pages/admin/source-review.tsx](../../client/src/pages/admin/source-review.tsx) | kit-field 1 |
| [pages/admin/tokens.tsx](../../client/src/pages/admin/tokens.tsx) | kit-field 3 |
| [pages/admin/users.tsx](../../client/src/pages/admin/users.tsx) | kit-field 6 |
| [pages/admin/vendor-credentials.tsx](../../client/src/pages/admin/vendor-credentials.tsx) | kit-field 2 |
| [pages/auth.tsx](../../client/src/pages/auth.tsx) | kit-field 1, local-Field 1 |
| [pages/autosms/dashboard.tsx](../../client/src/pages/autosms/dashboard.tsx) | kit-field 4, native 1 |
| [pages/autosms/messages.tsx](../../client/src/pages/autosms/messages.tsx) | kit-field 2 |
| [pages/autosms/settings.tsx](../../client/src/pages/autosms/settings.tsx) | kit-field 19 |
| [pages/autosms/templates.tsx](../../client/src/pages/autosms/templates.tsx) | kit-field 5 |
| [pages/balances/PayInvoicesDialog.tsx](../../client/src/pages/balances/PayInvoicesDialog.tsx) | dialog 1, kit-field 1, native 1, table 1 |
| [pages/balances/home.tsx](../../client/src/pages/balances/home.tsx) | summary 1 |
| [pages/balances/invoices.tsx](../../client/src/pages/balances/invoices.tsx) | table 1 |
| [pages/balances/partner-ledger.tsx](../../client/src/pages/balances/partner-ledger.tsx) | kit-field 1, summary 2 |
| [pages/clean-kit.tsx](../../client/src/pages/clean-kit.tsx) | local-Field 1 |
| [pages/conduit/CablePicker.tsx](../../client/src/pages/conduit/CablePicker.tsx) | kit-field 3 |
| [pages/conduit/ConduitCalculator.tsx](../../client/src/pages/conduit/ConduitCalculator.tsx) | kit-field 7 |
| [pages/conduit/DevicePicker.tsx](../../client/src/pages/conduit/DevicePicker.tsx) | kit-field 4 |
| [pages/conduit/MaterialList.tsx](../../client/src/pages/conduit/MaterialList.tsx) | kit-field 1 |
| [pages/crm/calls-to-make.tsx](../../client/src/pages/crm/calls-to-make.tsx) | kit-field 5, native 2 |
| [pages/crm/catalog.tsx](../../client/src/pages/crm/catalog.tsx) | kit-field 8 |
| [pages/crm/change-review.tsx](../../client/src/pages/crm/change-review.tsx) | kit-field 2 |
| [pages/crm/client-archive.tsx](../../client/src/pages/crm/client-archive.tsx) | kit-field 1, native 1 |
| [pages/crm/client-profile.tsx](../../client/src/pages/crm/client-profile.tsx) | summary 1 |
| [pages/crm/common.tsx](../../client/src/pages/crm/common.tsx) | summary 1 |
| [pages/crm/customers.tsx](../../client/src/pages/crm/customers.tsx) | kit-field 27 |
| [pages/crm/daily-reports.tsx](../../client/src/pages/crm/daily-reports.tsx) | kit-field 2, native 1 |
| [pages/crm/field-change-dialog.tsx](../../client/src/pages/crm/field-change-dialog.tsx) | kit-field 6 |
| [pages/crm/field-equipment.tsx](../../client/src/pages/crm/field-equipment.tsx) | kit-field 1 |
| [pages/crm/field-visits.tsx](../../client/src/pages/crm/field-visits.tsx) | summary 1 |
| [pages/crm/inquiries.tsx](../../client/src/pages/crm/inquiries.tsx) | kit-field 18, native 1 |
| [pages/crm/inquiry-detail.tsx](../../client/src/pages/crm/inquiry-detail.tsx) | kit-field 6 |
| [pages/crm/inquiry-sources.tsx](../../client/src/pages/crm/inquiry-sources.tsx) | kit-field 1 |
| [pages/crm/installation-evidence.tsx](../../client/src/pages/crm/installation-evidence.tsx) | kit-field 3, native 1 |
| [pages/crm/job-access.tsx](../../client/src/pages/crm/job-access.tsx) | kit-field 5 |
| [pages/crm/job-handover.tsx](../../client/src/pages/crm/job-handover.tsx) | kit-field 4, native 1, summary 3 |
| [pages/crm/job-kickoff.tsx](../../client/src/pages/crm/job-kickoff.tsx) | kit-field 1, summary 6 |
| [pages/crm/job-lifecycle.tsx](../../client/src/pages/crm/job-lifecycle.tsx) | kit-field 21, native 3 |
| [pages/crm/job-messages.tsx](../../client/src/pages/crm/job-messages.tsx) | kit-field 5, native 1 |
| [pages/crm/job-money.tsx](../../client/src/pages/crm/job-money.tsx) | kit-field 14, native 3 |
| [pages/crm/job-profit.tsx](../../client/src/pages/crm/job-profit.tsx) | kit-field 2, summary 4 |
| [pages/crm/kickoff-dialog.tsx](../../client/src/pages/crm/kickoff-dialog.tsx) | kit-field 8, native 1 |
| [pages/crm/pipeline.tsx](../../client/src/pages/crm/pipeline.tsx) | kit-field 21, native 2 |
| [pages/crm/report-controls.tsx](../../client/src/pages/crm/report-controls.tsx) | kit-field 5, native 1, summary 1 |
| [pages/crm/report-form.tsx](../../client/src/pages/crm/report-form.tsx) | kit-field 5 |
| [pages/crm/review.tsx](../../client/src/pages/crm/review.tsx) | kit-field 4 |
| [pages/crm/visit-dialogs.tsx](../../client/src/pages/crm/visit-dialogs.tsx) | kit-field 18, native 2, summary 1 |
| [pages/customer-link.tsx](../../client/src/pages/customer-link.tsx) | summary 1 |
| [pages/design.tsx](../../client/src/pages/design.tsx) | kit-field 8 |
| [pages/design/catalog.tsx](../../client/src/pages/design/catalog.tsx) | kit-field 2 |
| [pages/drive/DriveApp.tsx](../../client/src/pages/drive/DriveApp.tsx) | kit-field 1 |
| [pages/drive/DriveBrowser.tsx](../../client/src/pages/drive/DriveBrowser.tsx) | kit-field 6, native 2 |
| [pages/grouped.tsx](../../client/src/pages/grouped.tsx) | local-FilterSwitch 1 |
| [pages/intake/IntakePage.tsx](../../client/src/pages/intake/IntakePage.tsx) | kit-field 4 |
| [pages/intake/Questionnaire.tsx](../../client/src/pages/intake/Questionnaire.tsx) | kit-field 5 |
| [pages/inventory-app/components/inventory/add-folder-modal.tsx](../../client/src/pages/inventory-app/components/inventory/add-folder-modal.tsx) | kit-field 1 |
| [pages/inventory-app/components/inventory/add-group-modal.tsx](../../client/src/pages/inventory-app/components/inventory/add-group-modal.tsx) | kit-field 1 |
| [pages/inventory-app/components/inventory/add-item-modal.tsx](../../client/src/pages/inventory-app/components/inventory/add-item-modal.tsx) | kit-field 22, native 2 |
| [pages/inventory-app/components/inventory/add-location-modal.tsx](../../client/src/pages/inventory-app/components/inventory/add-location-modal.tsx) | kit-field 1 |
| [pages/inventory-app/components/inventory/batch-edit-modal.tsx](../../client/src/pages/inventory-app/components/inventory/batch-edit-modal.tsx) | kit-field 2 |
| [pages/inventory-app/components/inventory/csv-import-modal.tsx](../../client/src/pages/inventory-app/components/inventory/csv-import-modal.tsx) | kit-field 1, native 1 |
| [pages/inventory-app/components/inventory/edit-folder-modal.tsx](../../client/src/pages/inventory-app/components/inventory/edit-folder-modal.tsx) | kit-field 1 |
| [pages/inventory-app/components/inventory/edit-item-modal.tsx](../../client/src/pages/inventory-app/components/inventory/edit-item-modal.tsx) | kit-field 19, native 2 |
| [pages/inventory-app/components/inventory/edit-location-modal.tsx](../../client/src/pages/inventory-app/components/inventory/edit-location-modal.tsx) | kit-field 1 |
| [pages/inventory-app/components/inventory/grouped-item-row.tsx](../../client/src/pages/inventory-app/components/inventory/grouped-item-row.tsx) | kit-field 1 |
| [pages/inventory-app/components/inventory/item-row.tsx](../../client/src/pages/inventory-app/components/inventory/item-row.tsx) | kit-field 2 |
| [pages/inventory-app/components/inventory/move-items-modal.tsx](../../client/src/pages/inventory-app/components/inventory/move-items-modal.tsx) | kit-field 4 |
| [pages/inventory-app/components/inventory/section-divider.tsx](../../client/src/pages/inventory-app/components/inventory/section-divider.tsx) | kit-field 1 |
| [pages/inventory-app/components/reservations.tsx](../../client/src/pages/inventory-app/components/reservations.tsx) | summary 1 |
| [pages/inventory-app/pages/home.tsx](../../client/src/pages/inventory-app/pages/home.tsx) | summary 1 |
| [pages/inventory-app/pages/location.tsx](../../client/src/pages/inventory-app/pages/location.tsx) | kit-field 5 |
| [pages/inventory-app/pages/logs.tsx](../../client/src/pages/inventory-app/pages/logs.tsx) | kit-field 1, summary 1 |
| [pages/inventory-app/pages/product-check.tsx](../../client/src/pages/inventory-app/pages/product-check.tsx) | kit-field 6, native 1, summary 1 |
| [pages/inventory-app/pages/search.tsx](../../client/src/pages/inventory-app/pages/search.tsx) | kit-field 3 |
| [pages/inventory-app/pages/serial-field.tsx](../../client/src/pages/inventory-app/pages/serial-field.tsx) | kit-field 1 |
| [pages/inventory-app/pages/staging-board.tsx](../../client/src/pages/inventory-app/pages/staging-board.tsx) | kit-field 1 |
| [pages/inventory-app/pages/staging.tsx](../../client/src/pages/inventory-app/pages/staging.tsx) | kit-field 16, native 1, summary 2 |
| [pages/job-settings.tsx](../../client/src/pages/job-settings.tsx) | kit-field 4 |
| [pages/kgear/calculator.tsx](../../client/src/pages/kgear/calculator.tsx) | kit-field 5 |
| [pages/layout/PlanVersions.tsx](../../client/src/pages/layout/PlanVersions.tsx) | kit-field 4 |
| [pages/layout/common.tsx](../../client/src/pages/layout/common.tsx) | kit-field 1 |
| [pages/layout/editor/AutoGenerate.tsx](../../client/src/pages/layout/editor/AutoGenerate.tsx) | kit-field 4 |
| [pages/layout/editor/DraftSelection.tsx](../../client/src/pages/layout/editor/DraftSelection.tsx) | kit-field 1 |
| [pages/layout/editor/Editor.tsx](../../client/src/pages/layout/editor/Editor.tsx) | kit-field 1, native 1 |
| [pages/layout/editor/FloorsPanel.tsx](../../client/src/pages/layout/editor/FloorsPanel.tsx) | kit-field 4, native 1 |
| [pages/layout/editor/InspectorPanel.tsx](../../client/src/pages/layout/editor/InspectorPanel.tsx) | kit-field 13, native 3 |
| [pages/layout/editor/PlanEquipment.tsx](../../client/src/pages/layout/editor/PlanEquipment.tsx) | kit-field 3 |
| [pages/layout/editor/PlanMediaBox.tsx](../../client/src/pages/layout/editor/PlanMediaBox.tsx) | kit-field 1 |
| [pages/layout/editor/PlanPhotos.tsx](../../client/src/pages/layout/editor/PlanPhotos.tsx) | kit-field 1 |
| [pages/layout/editor/PlateDesigner.tsx](../../client/src/pages/layout/editor/PlateDesigner.tsx) | kit-field 5 |
| [pages/layout/editor/WholeHome.tsx](../../client/src/pages/layout/editor/WholeHome.tsx) | kit-field 1, summary 1 |
| [pages/layout/editor/dialogs.tsx](../../client/src/pages/layout/editor/dialogs.tsx) | kit-field 1 |
| [pages/main.tsx](../../client/src/pages/main.tsx) | kit-field 1, summary 2 |
| [pages/missioncontrol/components/question-card.tsx](../../client/src/pages/missioncontrol/components/question-card.tsx) | kit-field 1 |
| [pages/missioncontrol/components/tv-dashboard.tsx](../../client/src/pages/missioncontrol/components/tv-dashboard.tsx) | button 1 |
| [pages/missioncontrol/settings.tsx](../../client/src/pages/missioncontrol/settings.tsx) | kit-field 2, summary 1 |
| [pages/money/accounting.tsx](../../client/src/pages/money/accounting.tsx) | kit-field 3 |
| [pages/money/billing.tsx](../../client/src/pages/money/billing.tsx) | kit-field 8, native 2 |
| [pages/money/collection-review.tsx](../../client/src/pages/money/collection-review.tsx) | kit-field 2 |
| [pages/money/dtools-archive.tsx](../../client/src/pages/money/dtools-archive.tsx) | kit-field 2, summary 1 |
| [pages/money/follow-up.tsx](../../client/src/pages/money/follow-up.tsx) | kit-field 2, native 1 |
| [pages/money/invoice-delivery.tsx](../../client/src/pages/money/invoice-delivery.tsx) | kit-field 3, native 1 |
| [pages/money/invoice-detail.tsx](../../client/src/pages/money/invoice-detail.tsx) | summary 1 |
| [pages/money/invoices.tsx](../../client/src/pages/money/invoices.tsx) | kit-field 3 |
| [pages/money/payments.tsx](../../client/src/pages/money/payments.tsx) | kit-field 9, native 2 |
| [pages/my-day.tsx](../../client/src/pages/my-day.tsx) | summary 1 |
| [pages/onboarding/learner.tsx](../../client/src/pages/onboarding/learner.tsx) | kit-field 3 |
| [pages/onboarding/manage.tsx](../../client/src/pages/onboarding/manage.tsx) | kit-field 6 |
| [pages/onboarding/people.tsx](../../client/src/pages/onboarding/people.tsx) | kit-field 16, local-Field 1, native 2 |
| [pages/onboarding/step.tsx](../../client/src/pages/onboarding/step.tsx) | kit-field 3 |
| [pages/origin/database.tsx](../../client/src/pages/origin/database.tsx) | kit-field 3 |
| [pages/origin/project-builder.tsx](../../client/src/pages/origin/project-builder.tsx) | button 1, kit-field 5 |
| [pages/owner-review.tsx](../../client/src/pages/owner-review.tsx) | summary 3 |
| [pages/parking/ParkingApp.tsx](../../client/src/pages/parking/ParkingApp.tsx) | kit-field 3, summary 2 |
| [pages/parking/capture.tsx](../../client/src/pages/parking/capture.tsx) | kit-field 5, native 2 |
| [pages/parking/ticket.tsx](../../client/src/pages/parking/ticket.tsx) | kit-field 4 |
| [pages/pay/PayPage.tsx](../../client/src/pages/pay/PayPage.tsx) | kit-field 2 |
| [pages/personal-preferences.tsx](../../client/src/pages/personal-preferences.tsx) | kit-field 1 |
| [pages/photos/Camera.tsx](../../client/src/pages/photos/Camera.tsx) | kit-field 1 |
| [pages/photos/CameraCapture.tsx](../../client/src/pages/photos/CameraCapture.tsx) | button 1 |
| [pages/photos/MarkupIcons.tsx](../../client/src/pages/photos/MarkupIcons.tsx) | kit-field 1 |
| [pages/photos/NewPhotoProject.tsx](../../client/src/pages/photos/NewPhotoProject.tsx) | kit-field 1 |
| [pages/photos/PhotoPublish.tsx](../../client/src/pages/photos/PhotoPublish.tsx) | kit-field 2 |
| [pages/photos/PhotosPage.tsx](../../client/src/pages/photos/PhotosPage.tsx) | kit-field 8, native 2 |
| [pages/photos/components.tsx](../../client/src/pages/photos/components.tsx) | kit-field 3, native 2 |
| [pages/photos/markup.tsx](../../client/src/pages/photos/markup.tsx) | kit-field 1 |
| [pages/photos/projects.tsx](../../client/src/pages/photos/projects.tsx) | kit-field 2 |
| [pages/photos/viewer.tsx](../../client/src/pages/photos/viewer.tsx) | kit-field 2 |
| [pages/portal/AcceptAndSign.tsx](../../client/src/pages/portal/AcceptAndSign.tsx) | kit-field 1 |
| [pages/portal/ChangeOrderPage.tsx](../../client/src/pages/portal/ChangeOrderPage.tsx) | kit-field 1 |
| [pages/projects-app/components/combobox-with-add.tsx](../../client/src/pages/projects-app/components/combobox-with-add.tsx) | combobox 1, kit-field 2 |
| [pages/projects-app/components/create-project-dialog.tsx](../../client/src/pages/projects-app/components/create-project-dialog.tsx) | kit-field 5, native 1 |
| [pages/projects-app/components/daily-notes.tsx](../../client/src/pages/projects-app/components/daily-notes.tsx) | kit-field 2, native 1 |
| [pages/projects-app/components/daily-tasks.tsx](../../client/src/pages/projects-app/components/daily-tasks.tsx) | kit-field 3 |
| [pages/projects-app/components/document-rename.tsx](../../client/src/pages/projects-app/components/document-rename.tsx) | kit-field 1 |
| [pages/projects-app/components/document-upload.tsx](../../client/src/pages/projects-app/components/document-upload.tsx) | kit-field 3 |
| [pages/projects-app/components/guide-links.tsx](../../client/src/pages/projects-app/components/guide-links.tsx) | kit-field 1, native 1, summary 1 |
| [pages/projects-app/components/item-drawer.tsx](../../client/src/pages/projects-app/components/item-drawer.tsx) | kit-field 14, native 1 |
| [pages/projects-app/components/location-combobox.tsx](../../client/src/pages/projects-app/components/location-combobox.tsx) | combobox 1, kit-field 1 |
| [pages/projects-app/components/manual-restore-dialog.tsx](../../client/src/pages/projects-app/components/manual-restore-dialog.tsx) | kit-field 1, native 1, summary 4 |
| [pages/projects-app/components/materials-table.tsx](../../client/src/pages/projects-app/components/materials-table.tsx) | editor-material-name 1, editor-material-pickup 1, editor-material-quantity 1, kit-field 4 |
| [pages/projects-app/components/project-accounts.tsx](../../client/src/pages/projects-app/components/project-accounts.tsx) | kit-field 4 |
| [pages/projects-app/components/project-contact-details.tsx](../../client/src/pages/projects-app/components/project-contact-details.tsx) | kit-field 2 |
| [pages/projects-app/components/project-documents.tsx](../../client/src/pages/projects-app/components/project-documents.tsx) | kit-field 1, native 1 |
| [pages/projects-app/components/project-wifi-details.tsx](../../client/src/pages/projects-app/components/project-wifi-details.tsx) | kit-field 2 |
| [pages/projects-app/components/technician-checklist.tsx](../../client/src/pages/projects-app/components/technician-checklist.tsx) | kit-field 5, native 1, summary 3 |
| [pages/projects-app/field-reports/editor.tsx](../../client/src/pages/projects-app/field-reports/editor.tsx) | kit-field 3, native 1 |
| [pages/projects-app/field-reports/index.tsx](../../client/src/pages/projects-app/field-reports/index.tsx) | kit-field 4, native 2 |
| [pages/projects-app/field-reports/voice.tsx](../../client/src/pages/projects-app/field-reports/voice.tsx) | kit-field 1 |
| [pages/projects-app/notes/index.tsx](../../client/src/pages/projects-app/notes/index.tsx) | kit-field 1 |
| [pages/projects-app/notes/photos.tsx](../../client/src/pages/projects-app/notes/photos.tsx) | kit-field 2, native 2 |
| [pages/projects-app/pages/admin-audit.tsx](../../client/src/pages/projects-app/pages/admin-audit.tsx) | summary 1 |
| [pages/projects-app/pages/admin-settings.tsx](../../client/src/pages/projects-app/pages/admin-settings.tsx) | kit-field 2 |
| [pages/projects-app/pages/dashboard.tsx](../../client/src/pages/projects-app/pages/dashboard.tsx) | kit-field 1 |
| [pages/projects-app/pages/manuals.tsx](../../client/src/pages/projects-app/pages/manuals.tsx) | kit-field 3, native 1 |
| [pages/projects-app/pages/project-detail.tsx](../../client/src/pages/projects-app/pages/project-detail.tsx) | kit-field 5 |
| [pages/projects-app/pages/reports.tsx](../../client/src/pages/projects-app/pages/reports.tsx) | kit-field 1 |
| [pages/proposals/components/CommandPalette.tsx](../../client/src/pages/proposals/components/CommandPalette.tsx) | kit-field 1 |
| [pages/proposals/components/DToolsRecordsView.tsx](../../client/src/pages/proposals/components/DToolsRecordsView.tsx) | summary 1 |
| [pages/proposals/components/DToolsSync.tsx](../../client/src/pages/proposals/components/DToolsSync.tsx) | summary 3 |
| [pages/proposals/components/catalog/ImageUpload.tsx](../../client/src/pages/proposals/components/catalog/ImageUpload.tsx) | adapter-field 1, kit-field 1, native 1 |
| [pages/proposals/components/catalog/ProductForm.tsx](../../client/src/pages/proposals/components/catalog/ProductForm.tsx) | adapter-field 12 |
| [pages/proposals/components/payments/PaymentFlow.tsx](../../client/src/pages/proposals/components/payments/PaymentFlow.tsx) | adapter-field 3 |
| [pages/proposals/components/proposal/ProposalDocument.tsx](../../client/src/pages/proposals/components/proposal/ProposalDocument.tsx) | kit-field 1, summary 1 |
| [pages/proposals/components/protech/CustomerProposalDialog.tsx](../../client/src/pages/proposals/components/protech/CustomerProposalDialog.tsx) | adapter-field 4, listbox 1 |
| [pages/proposals/components/quote/CatalogBar.tsx](../../client/src/pages/proposals/components/quote/CatalogBar.tsx) | combobox 1 |
| [pages/proposals/components/quote/LineEditor.tsx](../../client/src/pages/proposals/components/quote/LineEditor.tsx) | adapter-field 1, kit-field 2 |
| [pages/proposals/components/quote/ProductPicker.tsx](../../client/src/pages/proposals/components/quote/ProductPicker.tsx) | adapter-field 5 |
| [pages/proposals/components/quote/QuoteItemDrawer.tsx](../../client/src/pages/proposals/components/quote/QuoteItemDrawer.tsx) | adapter-field 4, summary 1 |
| [pages/proposals/components/quote/inputs.tsx](../../client/src/pages/proposals/components/quote/inputs.tsx) | adapter-field 4 |
| [pages/proposals/components/ui/index.tsx](../../client/src/pages/proposals/components/ui/index.tsx) | kit-field 3, local-Badge 1, local-Button 1, local-Checkbox 1, local-Dialog 1, local-Field 1, local-Input 1, local-Menu 1, local-Segmented 1, local-Select 1, local-Tabs 1, local-Textarea 1 |
| [pages/proposals/pages/agents/AgentConnections.tsx](../../client/src/pages/proposals/pages/agents/AgentConnections.tsx) | adapter-field 2 |
| [pages/proposals/pages/catalog/Catalog.tsx](../../client/src/pages/proposals/pages/catalog/Catalog.tsx) | adapter-field 2 |
| [pages/proposals/pages/catalog/CatalogMaintenance.tsx](../../client/src/pages/proposals/pages/catalog/CatalogMaintenance.tsx) | kit-field 1, native 1 |
| [pages/proposals/pages/catalog/ImportWizard.tsx](../../client/src/pages/proposals/pages/catalog/ImportWizard.tsx) | adapter-field 4, kit-field 1, native 1 |
| [pages/proposals/pages/clients/Clients.tsx](../../client/src/pages/proposals/pages/clients/Clients.tsx) | adapter-field 9 |
| [pages/proposals/pages/consultations/ConsultationDetail.tsx](../../client/src/pages/proposals/pages/consultations/ConsultationDetail.tsx) | adapter-field 2 |
| [pages/proposals/pages/consultations/Consultations.tsx](../../client/src/pages/proposals/pages/consultations/Consultations.tsx) | adapter-field 4, native 1 |
| [pages/proposals/pages/engineering/BenchTests.tsx](../../client/src/pages/proposals/pages/engineering/BenchTests.tsx) | kit-field 23, native 1 |
| [pages/proposals/pages/engineering/DesignChecks.tsx](../../client/src/pages/proposals/pages/engineering/DesignChecks.tsx) | adapter-field 1 |
| [pages/proposals/pages/engineering/DraftCorrections.tsx](../../client/src/pages/proposals/pages/engineering/DraftCorrections.tsx) | adapter-field 4 |
| [pages/proposals/pages/engineering/Engineering.tsx](../../client/src/pages/proposals/pages/engineering/Engineering.tsx) | adapter-field 2 |
| [pages/proposals/pages/engineering/EngineeringTab.tsx](../../client/src/pages/proposals/pages/engineering/EngineeringTab.tsx) | adapter-field 2 |
| [pages/proposals/pages/engineering/Inquiries.tsx](../../client/src/pages/proposals/pages/engineering/Inquiries.tsx) | adapter-field 10, native 1 |
| [pages/proposals/pages/engineering/LayoutPreview.tsx](../../client/src/pages/proposals/pages/engineering/LayoutPreview.tsx) | adapter-field 1 |
| [pages/proposals/pages/engineering/Observations.tsx](../../client/src/pages/proposals/pages/engineering/Observations.tsx) | adapter-field 7 |
| [pages/proposals/pages/library/ProposalLibrary.tsx](../../client/src/pages/proposals/pages/library/ProposalLibrary.tsx) | adapter-field 2 |
| [pages/proposals/pages/opportunities/Opportunities.tsx](../../client/src/pages/proposals/pages/opportunities/Opportunities.tsx) | adapter-field 5, combobox 1, listbox 1 |
| [pages/proposals/pages/opportunities/VisitPanel.tsx](../../client/src/pages/proposals/pages/opportunities/VisitPanel.tsx) | adapter-field 5, native 1 |
| [pages/proposals/pages/payments/Payments.tsx](../../client/src/pages/proposals/pages/payments/Payments.tsx) | adapter-field 2 |
| [pages/proposals/pages/projects/ChangeOrders.tsx](../../client/src/pages/proposals/pages/projects/ChangeOrders.tsx) | adapter-field 10 |
| [pages/proposals/pages/projects/ProjectDetail.tsx](../../client/src/pages/proposals/pages/projects/ProjectDetail.tsx) | adapter-field 3, native 1 |
| [pages/proposals/pages/proposal/PublicationView.tsx](../../client/src/pages/proposals/pages/proposal/PublicationView.tsx) | summary 1 |
| [pages/proposals/pages/quotes/QuoteEditor.tsx](../../client/src/pages/proposals/pages/quotes/QuoteEditor.tsx) | adapter-field 6, summary 1 |
| [pages/proposals/pages/quotes/QuotesDirectory.tsx](../../client/src/pages/proposals/pages/quotes/QuotesDirectory.tsx) | adapter-field 4 |
| [pages/proposals/pages/quotes/editor/CrewPlan.tsx](../../client/src/pages/proposals/pages/quotes/editor/CrewPlan.tsx) | adapter-field 1 |
| [pages/proposals/pages/quotes/editor/PresentationSettings.tsx](../../client/src/pages/proposals/pages/quotes/editor/PresentationSettings.tsx) | adapter-field 3 |
| [pages/proposals/pages/quotes/editor/ProTechTab.tsx](../../client/src/pages/proposals/pages/quotes/editor/ProTechTab.tsx) | adapter-field 2 |
| [pages/proposals/pages/quotes/editor/ReviewTab.tsx](../../client/src/pages/proposals/pages/quotes/editor/ReviewTab.tsx) | adapter-field 2, summary 2 |
| [pages/proposals/pages/quotes/editor/sections.tsx](../../client/src/pages/proposals/pages/quotes/editor/sections.tsx) | adapter-field 11, native 1, summary 5 |
| [pages/proposals/pages/settings/Settings.tsx](../../client/src/pages/proposals/pages/settings/Settings.tsx) | adapter-field 8, kit-field 2, native 2 |
| [pages/proposals/pages/studio/Studio.tsx](../../client/src/pages/proposals/pages/studio/Studio.tsx) | adapter-field 6, kit-field 1, native 1 |
| [pages/protrack-app/components/add-package-form.tsx](../../client/src/pages/protrack-app/components/add-package-form.tsx) | kit-field 5 |
| [pages/protrack-app/components/camera-capture.tsx](../../client/src/pages/protrack-app/components/camera-capture.tsx) | kit-field 2, native 2 |
| [pages/protrack-app/components/email-scan-card.tsx](../../client/src/pages/protrack-app/components/email-scan-card.tsx) | kit-field 1 |
| [pages/protrack-app/components/label-manager.tsx](../../client/src/pages/protrack-app/components/label-manager.tsx) | kit-field 2 |
| [pages/protrack-app/components/package-card.tsx](../../client/src/pages/protrack-app/components/package-card.tsx) | kit-field 5 |
| [pages/protrack-app/components/package-detail.tsx](../../client/src/pages/protrack-app/components/package-detail.tsx) | kit-field 5 |
| [pages/protrack-app/components/tracking-review.tsx](../../client/src/pages/protrack-app/components/tracking-review.tsx) | kit-field 1 |
| [pages/protrack-app/pages/audit-logs.tsx](../../client/src/pages/protrack-app/pages/audit-logs.tsx) | kit-field 4, native 2 |
| [pages/protrack-app/pages/home.tsx](../../client/src/pages/protrack-app/pages/home.tsx) | kit-field 3, native 1 |
| [pages/protrack-app/pages/unassigned-photos.tsx](../../client/src/pages/protrack-app/pages/unassigned-photos.tsx) | kit-field 2, native 2 |
| [pages/purchasing/ledger.tsx](../../client/src/pages/purchasing/ledger.tsx) | kit-field 3, native 1, summary 2 |
| [pages/purchasing/more.tsx](../../client/src/pages/purchasing/more.tsx) | kit-field 14, native 1, styled-select 1, summary 3 |
| [pages/purchasing/native-returns.tsx](../../client/src/pages/purchasing/native-returns.tsx) | kit-field 19, local-Field 1, native 1, summary 1 |
| [pages/purchasing/orders.tsx](../../client/src/pages/purchasing/orders.tsx) | kit-field 4, summary 1 |
| [pages/purchasing/procurement.tsx](../../client/src/pages/purchasing/procurement.tsx) | kit-field 14 |
| [pages/purchasing/returns.tsx](../../client/src/pages/purchasing/returns.tsx) | kit-field 11, native 1 |
| [pages/purchasing/to-order.tsx](../../client/src/pages/purchasing/to-order.tsx) | kit-field 9 |
| [pages/rackbuilder/BuilderPage.tsx](../../client/src/pages/rackbuilder/BuilderPage.tsx) | kit-field 1 |
| [pages/rackbuilder/CircuitEditor.tsx](../../client/src/pages/rackbuilder/CircuitEditor.tsx) | kit-field 7 |
| [pages/rackbuilder/DestinationSearch.tsx](../../client/src/pages/rackbuilder/DestinationSearch.tsx) | combobox 1 |
| [pages/rackbuilder/DevicesPage.tsx](../../client/src/pages/rackbuilder/DevicesPage.tsx) | kit-field 6, native 1 |
| [pages/rackbuilder/Elevation.tsx](../../client/src/pages/rackbuilder/Elevation.tsx) | button 3 |
| [pages/rackbuilder/EquipmentArt.tsx](../../client/src/pages/rackbuilder/EquipmentArt.tsx) | kit-field 1 |
| [pages/rackbuilder/FieldCheck.tsx](../../client/src/pages/rackbuilder/FieldCheck.tsx) | kit-field 2 |
| [pages/rackbuilder/MediaBoxes.tsx](../../client/src/pages/rackbuilder/MediaBoxes.tsx) | kit-field 2 |
| [pages/rackbuilder/MediaFields.tsx](../../client/src/pages/rackbuilder/MediaFields.tsx) | kit-field 4 |
| [pages/rackbuilder/MediaParts.tsx](../../client/src/pages/rackbuilder/MediaParts.tsx) | kit-field 2 |
| [pages/rackbuilder/MediaWiring.tsx](../../client/src/pages/rackbuilder/MediaWiring.tsx) | kit-field 1 |
| [pages/rackbuilder/ProjectFlow.tsx](../../client/src/pages/rackbuilder/ProjectFlow.tsx) | kit-field 2 |
| [pages/rackbuilder/RackPanelArt.tsx](../../client/src/pages/rackbuilder/RackPanelArt.tsx) | local-Switch 1 |
| [pages/rackbuilder/RouteEditor.tsx](../../client/src/pages/rackbuilder/RouteEditor.tsx) | kit-field 1 |
| [pages/rackbuilder/SignalPanel.tsx](../../client/src/pages/rackbuilder/SignalPanel.tsx) | kit-field 8 |
| [pages/rackbuilder/Wiring.tsx](../../client/src/pages/rackbuilder/Wiring.tsx) | button 2, kit-field 3, summary 1 |
| [pages/rackbuilder/WiringPathEditor.tsx](../../client/src/pages/rackbuilder/WiringPathEditor.tsx) | kit-field 1 |
| [pages/rackbuilder/common.tsx](../../client/src/pages/rackbuilder/common.tsx) | kit-field 3 |
| [pages/service/CaseWork.tsx](../../client/src/pages/service/CaseWork.tsx) | kit-field 4, native 1 |
| [pages/service/CheckIns.tsx](../../client/src/pages/service/CheckIns.tsx) | kit-field 2, native 1 |
| [pages/service/Contracts.tsx](../../client/src/pages/service/Contracts.tsx) | kit-field 16, local-Field 1 |
| [pages/service/OwnerGuide.tsx](../../client/src/pages/service/OwnerGuide.tsx) | kit-field 5, native 2 |
| [pages/service/PriorityInvitations.tsx](../../client/src/pages/service/PriorityInvitations.tsx) | kit-field 12, native 3 |
| [pages/service/ServiceApp.tsx](../../client/src/pages/service/ServiceApp.tsx) | kit-field 18, native 1 |
| [pages/service/ServicePortal.tsx](../../client/src/pages/service/ServicePortal.tsx) | kit-field 4 |
| [pages/service/Transition.tsx](../../client/src/pages/service/Transition.tsx) | kit-field 7, native 1 |
| [pages/service/common.tsx](../../client/src/pages/service/common.tsx) | kit-field 1 |
| [pages/service/membership/Review.tsx](../../client/src/pages/service/membership/Review.tsx) | kit-field 2 |
| [pages/service/plans.tsx](../../client/src/pages/service/plans.tsx) | kit-field 4, native 1 |
| [pages/service/sites.tsx](../../client/src/pages/service/sites.tsx) | kit-field 9, native 1 |
| [pages/sign/components/field-editor.tsx](../../client/src/pages/sign/components/field-editor.tsx) | kit-field 10 |
| [pages/sign/components/signature-dialog.tsx](../../client/src/pages/sign/components/signature-dialog.tsx) | kit-field 1 |
| [pages/sign/contacts.tsx](../../client/src/pages/sign/contacts.tsx) | kit-field 5 |
| [pages/sign/document-detail.tsx](../../client/src/pages/sign/document-detail.tsx) | kit-field 1 |
| [pages/sign/document-new.tsx](../../client/src/pages/sign/document-new.tsx) | kit-field 2, native 1 |
| [pages/sign/documents.tsx](../../client/src/pages/sign/documents.tsx) | kit-field 3 |
| [pages/sign/settings.tsx](../../client/src/pages/sign/settings.tsx) | kit-field 4, native 1 |
| [pages/sign/sign.tsx](../../client/src/pages/sign/sign.tsx) | button 2, editor-pdf-text 1, kit-field 2 |
| [pages/sign/templates.tsx](../../client/src/pages/sign/templates.tsx) | kit-field 3 |
| [pages/timeclock-app/components/address-autocomplete.tsx](../../client/src/pages/timeclock-app/components/address-autocomplete.tsx) | combobox 1, kit-field 1, listbox 1 |
| [pages/timeclock-app/components/admin-pto-settings.tsx](../../client/src/pages/timeclock-app/components/admin-pto-settings.tsx) | kit-field 5, native 1 |
| [pages/timeclock-app/components/clock-in-form.tsx](../../client/src/pages/timeclock-app/components/clock-in-form.tsx) | kit-field 1 |
| [pages/timeclock-app/components/clock-out-card.tsx](../../client/src/pages/timeclock-app/components/clock-out-card.tsx) | kit-field 2 |
| [pages/timeclock-app/components/clock-out-request-dialog.tsx](../../client/src/pages/timeclock-app/components/clock-out-request-dialog.tsx) | kit-field 3, native 2 |
| [pages/timeclock-app/components/dispatch-editor.tsx](../../client/src/pages/timeclock-app/components/dispatch-editor.tsx) | kit-field 6, native 3 |
| [pages/timeclock-app/components/invoice-hours.tsx](../../client/src/pages/timeclock-app/components/invoice-hours.tsx) | kit-field 5, native 2 |
| [pages/timeclock-app/components/late-clock-in-dialog.tsx](../../client/src/pages/timeclock-app/components/late-clock-in-dialog.tsx) | kit-field 3, native 2 |
| [pages/timeclock-app/components/manual-entry-dialog.tsx](../../client/src/pages/timeclock-app/components/manual-entry-dialog.tsx) | kit-field 6, native 3 |
| [pages/timeclock-app/components/paid-lunch.tsx](../../client/src/pages/timeclock-app/components/paid-lunch.tsx) | kit-field 2, native 1 |
| [pages/timeclock-app/components/pay-run-actions.tsx](../../client/src/pages/timeclock-app/components/pay-run-actions.tsx) | kit-field 6, native 1, summary 1 |
| [pages/timeclock-app/components/pay-settings.tsx](../../client/src/pages/timeclock-app/components/pay-settings.tsx) | kit-field 3, native 1, summary 1 |
| [pages/timeclock-app/components/project-selector.tsx](../../client/src/pages/timeclock-app/components/project-selector.tsx) | kit-field 1 |
| [pages/timeclock-app/components/pto-card.tsx](../../client/src/pages/timeclock-app/components/pto-card.tsx) | kit-field 1 |
| [pages/timeclock-app/components/report-workers.tsx](../../client/src/pages/timeclock-app/components/report-workers.tsx) | kit-field 1 |
| [pages/timeclock-app/components/subcontractor-dialog.tsx](../../client/src/pages/timeclock-app/components/subcontractor-dialog.tsx) | kit-field 5, native 1 |
| [pages/timeclock-app/pages/admin/paychecks.tsx](../../client/src/pages/timeclock-app/pages/admin/paychecks.tsx) | kit-field 2, native 1, summary 1 |
| [pages/timeclock-app/pages/admin/projects.tsx](../../client/src/pages/timeclock-app/pages/admin/projects.tsx) | kit-field 2, summary 1 |
| [pages/timeclock-app/pages/admin/reports.tsx](../../client/src/pages/timeclock-app/pages/admin/reports.tsx) | kit-field 10, native 4 |
| [pages/timeclock-app/pages/admin/requests.tsx](../../client/src/pages/timeclock-app/pages/admin/requests.tsx) | kit-field 1 |
| [pages/timeclock-app/pages/admin/users.tsx](../../client/src/pages/timeclock-app/pages/admin/users.tsx) | kit-field 5 |
| [pages/timeclock-app/pages/settings.tsx](../../client/src/pages/timeclock-app/pages/settings.tsx) | kit-field 2 |
| [pages/timeclock-team-alerts.tsx](../../client/src/pages/timeclock-team-alerts.tsx) | kit-field 1 |
| [pages/today-decisions.tsx](../../client/src/pages/today-decisions.tsx) | kit-field 5, native 1 |
| [pages/today.tsx](../../client/src/pages/today.tsx) | summary 1 |
| [shell/AppsPanel.tsx](../../client/src/shell/AppsPanel.tsx) | dialog 1 |
| [shell/DrawerCrmSearch.tsx](../../client/src/shell/DrawerCrmSearch.tsx) | dialog 1, kit-field 1 |
| [shell/FeedbackComposer.tsx](../../client/src/shell/FeedbackComposer.tsx) | kit-field 1 |
| [shell/ReportBugButton.tsx](../../client/src/shell/ReportBugButton.tsx) | kit-field 1 |
| [shell/SidebarTools.tsx](../../client/src/shell/SidebarTools.tsx) | combobox 1, kit-field 1, local-SearchField 1 |
