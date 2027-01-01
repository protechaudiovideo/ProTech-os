/**
 * The server is the source of truth for feature availability.  Keep this
 * registry free of credentials or environment-specific configuration so it is
 * safe to share with the client when the feature settings UI needs metadata.
 */
export const FEATURE_DEFINITIONS = [
  {
    id: "inventory_app",
    label: "Inventory app connection",
    description: "Enable the Inventory app shortcut and allow inventory status updates. Turn off to disconnect this app without deleting data.",
    category: "Integrations",
    parent: undefined,
  },
  {
    id: "package_tracker_app",
    label: "Package Tracker app connection",
    description: "Enable Package Tracker shortcuts, package lookups, and tracking sync. Turn off to disconnect this app without deleting data.",
    category: "Integrations",
    parent: undefined,
  },
  {
    id: "external_app_links",
    label: "External app links",
    description: "Links and hand-offs to connected external applications.",
    category: "Integrations",
    parent: undefined,
  },
  {
    id: "inventory_webhook",
    label: "Inventory deductions at staging",
    description: "Deduct warehouse stock once when a person marks an Inventory line staged in Projects.",
    category: "Integrations",
    parent: "inventory_app",
  },
  {
    id: "package_sync",
    label: "Package Tracker — tracking sync",
    description: "Sync package tracking updates into project items.",
    category: "Integrations",
    parent: "package_tracker_app",
  },
  {
    id: "calendar_sync",
    label: "Calendar sync",
    description: "Look up client details in Google Calendar (the calendar connected in Admin → Integrations).",
    category: "Integrations",
    parent: undefined,
  },
  {
    id: "dtools",
    label: "D-Tools",
    description: "Connect to D-Tools for project and product data.",
    category: "Integrations",
    parent: undefined,
  },
  {
    id: "dtools_auto_import",
    label: "D-Tools automatic import",
    description: "Automatically import newly discovered D-Tools projects.",
    category: "Integrations",
    parent: "dtools",
  },
  {
    id: "ai_scope_formatting",
    label: "AI scope formatting",
    description: "Use AI to format scope-of-work text without changing its wording.",
    category: "AI",
    parent: undefined,
  },
  {
    id: "ai_checklist",
    label: "AI technician checklists",
    description: "Generate technician checklists from project scopes.",
    category: "AI",
    parent: undefined,
  },
  {
    id: "manual_matching",
    label: "Manual matching",
    description: "Automatically match product manuals to imported items.",
    category: "Manuals",
    parent: "manuals",
  },
  {
    id: "ai_manual_matching",
    label: "AI manual matching",
    description: "Use AI to identify and name product manuals.",
    category: "Manuals",
    parent: "manuals",
  },
  {
    id: "manuals",
    label: "Product manuals",
    description: "Access the product manual library and its existing links.",
    category: "Manuals",
    parent: undefined,
  },
  {
    id: "manual_uploads",
    label: "Manual uploads",
    description: "Upload and add product manuals to the library.",
    category: "Manuals",
    parent: "manuals",
  },
  {
    id: "project_documents",
    label: "Project documents",
    description: "Store and manage documents attached to projects.",
    category: "Projects",
    parent: undefined,
  },
  {
    id: "reports",
    label: "Reports",
    description: "Access project reporting views and data.",
    category: "Project tools",
    parent: undefined,
  },
  {
    id: "exports",
    label: "Exports",
    description: "Export project data to spreadsheet and CSV files.",
    category: "Project tools",
    parent: undefined,
  },
] as const;

export type FeatureId = typeof FEATURE_DEFINITIONS[number]["id"];

export type FeatureDefinition = typeof FEATURE_DEFINITIONS[number];

export const FEATURE_IDS = FEATURE_DEFINITIONS.map((definition) => definition.id) as FeatureId[];