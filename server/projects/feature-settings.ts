import { anthropicEnabled } from "../proposals/anthropic-policy";
import type { NextFunction, Request, RequestHandler, Response } from "express4";
import { eq, sql } from "drizzle-orm";
import {
  dropdownOptions,
  dtoolsImportSettings,
  featureSettings,
  PACKAGE_SYNC_SETTING_ID,
  PACKAGE_SYNC_SETTING_KEY,
} from "@shared/schema/projects";
import {
  FEATURE_DEFINITIONS,
  type FeatureId,
} from "@shared/projects/feature-settings";
import { db } from "./db";

export type FeatureSettingsResponse = {
  features: Record<FeatureId, boolean>;
  requestedFeatures: Record<FeatureId, boolean>;
};

/**
 * This is intentionally additive and idempotent. Deployments do not run a
 * migration command during startup, so the feature table must be safe to
 * create alongside the existing D-Tools schema guards.
 */
let featureSchemaReady: Promise<void> | undefined;

export async function ensureFeatureSettingsSchema(): Promise<void> {
  if (!featureSchemaReady) {
    featureSchemaReady = (async () => {
      await db.execute(sql`
        CREATE TABLE IF NOT EXISTS projects.feature_settings (
          id varchar(100) PRIMARY KEY,
          enabled boolean NOT NULL DEFAULT true,
          updated_at timestamp DEFAULT now()
        )
      `);
      // Seed only settings that do not already have an authoritative legacy
      // table. Existing rows are never overwritten, so this is safe for
      // upgrades.
      const defaults = FEATURE_DEFINITIONS
        .filter(({ id }) => id !== "package_sync" && id !== "dtools_auto_import")
        .map(({ id }) => ({ id, enabled: true }));
      await db.insert(featureSettings).values(defaults).onConflictDoNothing();
    })().catch((error) => {
      featureSchemaReady = undefined;
      throw error;
    });
  }
  await featureSchemaReady;
}

function defaultRequestedFeatures(): Record<FeatureId, boolean> {
  return Object.fromEntries(
    FEATURE_DEFINITIONS.map((definition) => [definition.id, true]),
  ) as Record<FeatureId, boolean>;
}

async function readRequestedFeatures(): Promise<Record<FeatureId, boolean>> {
  const requested = defaultRequestedFeatures();
  const [rows, packageRows, dtoolsRows] = await Promise.all([
    db.select({ id: featureSettings.id, enabled: featureSettings.enabled }).from(featureSettings),
    db.select({ enabled: dropdownOptions.isActive })
      .from(dropdownOptions)
      .where(eq(dropdownOptions.id, PACKAGE_SYNC_SETTING_ID)),
    db.select({ enabled: dtoolsImportSettings.enabled })
      .from(dtoolsImportSettings)
      .where(eq(dtoolsImportSettings.id, "dtools-auto-import")),
  ]);

  for (const row of rows) {
    if (row.id in requested && typeof row.enabled === "boolean") {
      requested[row.id as FeatureId] = row.enabled;
    }
  }
  // These two persisted settings predate the feature registry and remain
  // authoritative. Never introduce a second conflicting copy of either.
  if (packageRows[0]?.enabled !== undefined && packageRows[0]?.enabled !== null) {
    requested.package_sync = packageRows[0].enabled;
  } else {
    // ProTech OS: no stored setting means off, as packageSyncEnabled() (the sync itself) treats it.
    requested.package_sync = false;
  }
  if (dtoolsRows[0]?.enabled !== undefined && dtoolsRows[0]?.enabled !== null) {
    requested.dtools_auto_import = dtoolsRows[0].enabled;
  }
  return requested;
}

export async function getFeatureSettings(): Promise<FeatureSettingsResponse> {
  // Keep utility callers (background jobs and isolated integration tests) safe
  // even when they do not run the full HTTP startup sequence first.
  await ensureFeatureSettingsSchema();
  const requestedFeatures = await readRequestedFeatures();
  const features = { ...requestedFeatures } as Record<FeatureId, boolean>;

  // Dependencies affect effective availability only. The requested value is
  // retained in the response so an administrator can restore a parent without
  // unexpectedly changing a child's saved preference.
  for (const definition of FEATURE_DEFINITIONS) {
    if (definition.parent) {
      features[definition.id] = requestedFeatures[definition.id] && features[definition.parent];
    }
  }
  // Leave saved preferences intact. Only the optional AI features are unavailable.
  if (!anthropicEnabled()) {
    features.ai_checklist = false;
    features.ai_manual_matching = false;
  }
  return { features, requestedFeatures };
}

export async function isFeatureEnabled(id: FeatureId): Promise<boolean> {
  const settings = await getFeatureSettings();
  return settings.features[id];
}

export class FeatureDisabledError extends Error {
  readonly code = "featureDisabled";
  readonly featureId: FeatureId;

  constructor(featureId: FeatureId) {
    super(`Feature '${featureId}' is disabled`);
    this.name = "FeatureDisabledError";
    this.featureId = featureId;
  }
}

export async function assertFeatureEnabled(id: FeatureId): Promise<void> {
  if (!(await isFeatureEnabled(id))) throw new FeatureDisabledError(id);
}

export function sendFeatureDisabled(res: Response, id?: FeatureId): Response {
  return res.status(403).json({
    code: "featureDisabled",
    message: "This feature is disabled",
    ...(id ? { featureId: id } : {}),
  });
}

export function requireFeature(id: FeatureId): RequestHandler {
  return async (_req: Request, res: Response, next: NextFunction) => {
    try {
      if (!(await isFeatureEnabled(id))) return sendFeatureDisabled(res, id);
      next();
    } catch (error) {
      next(error);
    }
  };
}

/**
 * Persist one administrator preference. package_sync and dtools_auto_import
 * deliberately update their existing setting tables, preserving the original
 * authorities used by their integrations.
 */
export async function setFeatureRequested(id: FeatureId, enabled: boolean): Promise<FeatureSettingsResponse> {
  await ensureFeatureSettingsSchema();
  const now = new Date();
  if (id === "package_sync") {
    await db.insert(dropdownOptions)
      .values({
        id: PACKAGE_SYNC_SETTING_ID,
        type: "app_setting",
        value: PACKAGE_SYNC_SETTING_KEY,
        isActive: enabled,
        sortOrder: 0,
      })
      .onConflictDoUpdate({
        target: dropdownOptions.id,
        set: { isActive: enabled, updatedAt: now },
      });
  } else if (id === "dtools_auto_import") {
    await db.insert(dtoolsImportSettings)
      .values({
        id: "dtools-auto-import",
        enabled,
        nextCheckAt: enabled ? now : null,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: dtoolsImportSettings.id,
        set: {
          enabled,
          // Match the pre-feature setting endpoint: pausing automation keeps
          // the last persisted due time, while enabling it schedules an
          // immediate catch-up check.
          ...(enabled ? { nextCheckAt: now } : {}),
          updatedAt: now,
        },
      });
  } else {
    await db.insert(featureSettings)
      .values({ id, enabled, updatedAt: now })
      .onConflictDoUpdate({
        target: featureSettings.id,
        set: { enabled, updatedAt: now },
      });
  }
  return getFeatureSettings();
}