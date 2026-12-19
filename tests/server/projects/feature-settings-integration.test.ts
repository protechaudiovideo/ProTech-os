/**
 * Ported from the Replit app's server/feature-settings.integration.test.ts (node:test → vitest).
 * Persisted feature settings on the real `projects` schema of the ProTech OS test database.
 *
 * Dropped from the original, and why:
 *  - The opt-in flag (FEATURE_SETTINGS_TEST_DATABASE_URL / RUN_DTOOLS_IMPORT_DB_TESTS) and the throwaway
 *    `feature_test_*` schema with hand-written fixture tables: the suite now runs by default on the test
 *    database (TEST_DATABASE_URL), whose `projects` schema comes from the migrations; resetDb() empties it.
 *  - resetSettings() (UPDATE … SET enabled = true): resetDb() before each test truncates the same rows,
 *    and a missing row reads as enabled, so every test still starts from "all on".
 * Every assertion of the original is kept. requireAdmin is the ProTech OS shim
 * (replit_integrations/auth.ts), which keeps the app's message.
 */
import { afterEach, beforeEach, describe, it } from "vitest";
import assert from "node:assert/strict";
import { eq } from "drizzle-orm";
import { db, resetDb } from "../helpers";
import { dropdownOptions, dtoolsImportSettings, PACKAGE_SYNC_SETTING_ID, PACKAGE_SYNC_SETTING_KEY } from "@shared/schema/projects";
import { FEATURE_DEFINITIONS } from "@shared/projects/feature-settings";
import {
  ensureFeatureSettingsSchema,
  getFeatureSettings,
  isFeatureEnabled,
  requireFeature,
  setFeatureRequested,
} from "../../../server/projects/feature-settings";
import { fetchDToolsProjects, fetchDToolsProductLibrary, clearProductLibraryCache } from "../../../server/projects/dtools";
import { autoMatchManualsForItems } from "../../../server/projects/manual-matching";
import { storage } from "../../../server/projects/storage";
import { requireAdmin } from "../../../server/projects/replit_integrations/auth";

// D-Tools is never called: fetch is replaced in the one test that reaches the client.
process.env.DTOOLS_API_KEY ||= "integration-fixture-key";

const responseStub = () => {
  let statusCode = 200;
  let body: any;
  const response: any = {
    status(code: number) {
      statusCode = code;
      return response;
    },
    json(value: any) {
      body = value;
      return response;
    },
  };
  return {
    response,
    get statusCode() { return statusCode; },
    get body() { return body; },
  };
};

beforeEach(async () => {
  await resetDb();
  await ensureFeatureSettingsSchema();
  await db.insert(dropdownOptions)
    .values({ id: PACKAGE_SYNC_SETTING_ID, type: "app_setting", value: PACKAGE_SYNC_SETTING_KEY, isActive: true })
    .onConflictDoUpdate({ target: dropdownOptions.id, set: { isActive: true } });
  await db.insert(dtoolsImportSettings)
    .values({ id: "dtools-auto-import", enabled: true })
    .onConflictDoUpdate({ target: dtoolsImportSettings.id, set: { enabled: true } });
  clearProductLibraryCache();
});

afterEach(() => {
  clearProductLibraryCache();
});

describe("feature settings (Postgres)", () => {
  it("keeps requested defaults while pausing only the two Claude features", async () => {
    const settings = await getFeatureSettings();
    const ids = FEATURE_DEFINITIONS.map((definition) => definition.id).sort();
    assert.deepEqual(Object.keys(settings.features).sort(), ids);
    assert.deepEqual(Object.keys(settings.requestedFeatures).sort(), ids);
    assert.deepEqual(ids.filter((id) => !settings.features[id as keyof typeof settings.features]), ['ai_checklist', 'ai_manual_matching']);
    assert.ok(ids.every((id) => settings.requestedFeatures[id as keyof typeof settings.requestedFeatures]));
  });

  it("keeps requested child values while applying parent dependencies effectively", async () => {
    await setFeatureRequested("dtools", false);
    await setFeatureRequested("manuals", false);
    const settings = await getFeatureSettings();

    assert.equal(settings.requestedFeatures.dtools, false);
    assert.equal(settings.requestedFeatures.dtools_auto_import, true);
    assert.equal(settings.features.dtools_auto_import, false);
    assert.equal(settings.requestedFeatures.manual_matching, true);
    assert.equal(settings.requestedFeatures.ai_manual_matching, true);
    assert.equal(settings.requestedFeatures.manual_uploads, true);
    assert.equal(settings.features.manual_matching, false);
    assert.equal(settings.features.ai_manual_matching, false);
    assert.equal(settings.features.manual_uploads, false);
  });

  it("round-trips package sync and D-Tools auto-import through legacy authorities", async () => {
    await setFeatureRequested("package_sync", false);
    const [packageRow] = await db.select({ isActive: dropdownOptions.isActive }).from(dropdownOptions)
      .where(eq(dropdownOptions.id, PACKAGE_SYNC_SETTING_ID));
    assert.equal(packageRow!.isActive, false);
    assert.equal((await getFeatureSettings()).requestedFeatures.package_sync, false);

    await setFeatureRequested("dtools_auto_import", false);
    const [dtoolsRow] = await db.select({ enabled: dtoolsImportSettings.enabled }).from(dtoolsImportSettings)
      .where(eq(dtoolsImportSettings.id, "dtools-auto-import"));
    assert.equal(dtoolsRow!.enabled, false);
    assert.equal((await getFeatureSettings()).requestedFeatures.dtools_auto_import, false);

    await setFeatureRequested("package_sync", true);
    await setFeatureRequested("dtools_auto_import", true);
    const restored = await getFeatureSettings();
    assert.equal(restored.requestedFeatures.package_sync, true);
    assert.equal(restored.requestedFeatures.dtools_auto_import, true);
  });

  it("individual app connections suppress their sync without losing child preferences", async () => {
    await setFeatureRequested("inventory_app", false);
    let settings = await getFeatureSettings();
    assert.equal(settings.features.inventory_webhook, false);
    assert.equal(settings.requestedFeatures.inventory_webhook, true);
    assert.equal(settings.features.package_sync, true);
    await setFeatureRequested("package_tracker_app", false);
    settings = await getFeatureSettings();
    assert.equal(settings.features.package_sync, false);
    assert.equal(settings.requestedFeatures.package_sync, true);
    await setFeatureRequested("inventory_app", true);
    await setFeatureRequested("package_tracker_app", true);
    settings = await getFeatureSettings();
    assert.equal(settings.features.inventory_webhook, true);
    assert.equal(settings.features.package_sync, true);
  });

  it("blocks lower-level D-Tools calls, including a cached product library, when disabled", async () => {
    const originalFetch = globalThis.fetch;
    let fetchCalls = 0;
    try {
      globalThis.fetch = async () => {
        fetchCalls++;
        return new Response(JSON.stringify({ projects: [], totalProjects: 0 }), { status: 200 });
      };
      await fetchDToolsProductLibrary();
      assert.equal(fetchCalls, 1);

      await setFeatureRequested("dtools", false);
      globalThis.fetch = async () => {
        fetchCalls++;
        return new Response("unexpected outbound request", { status: 500 });
      };

      await assert.rejects(fetchDToolsProjects(), (error: any) => error?.code === "featureDisabled");
      await assert.rejects(fetchDToolsProductLibrary(), (error: any) => error?.code === "featureDisabled");
      assert.equal(fetchCalls, 1);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("skips automatic manual matching before reading manual data when disabled", async () => {
    await setFeatureRequested("manual_matching", false);
    const originalGetProductManuals = storage.getProductManuals;
    let reads = 0;
    (storage as any).getProductManuals = async () => {
      reads++;
      throw new Error("manual data should not be read");
    };
    try {
      await autoMatchManualsForItems([{ id: "item-1", itemName: "Fixture", brand: "Brand" }]);
      assert.equal(reads, 0);
      assert.equal(await isFeatureEnabled("manual_matching"), false);
    } finally {
      (storage as any).getProductManuals = originalGetProductManuals;
    }
  });

  it("returns featureDisabled from middleware and keeps admin middleware strict", async () => {
    await setFeatureRequested("exports", false);
    const featureResponse = responseStub();
    let featureNextCalls = 0;
    await requireFeature("exports")({} as any, featureResponse.response, () => featureNextCalls++);
    assert.equal(featureResponse.statusCode, 403);
    assert.equal(featureResponse.body.code, "featureDisabled");
    assert.equal(featureResponse.body.featureId, "exports");
    assert.equal(featureNextCalls, 0);

    const adminResponse = responseStub();
    let adminNextCalls = 0;
    await requireAdmin({ user: { role: "Manager" }, session: {} } as any, adminResponse.response, () => adminNextCalls++);
    assert.equal(adminResponse.statusCode, 403);
    assert.match(adminResponse.body.message, /Admin privileges required/);
    assert.equal(adminNextCalls, 0);
  });
});
