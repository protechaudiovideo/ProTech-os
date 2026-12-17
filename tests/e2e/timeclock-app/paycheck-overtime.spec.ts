import { test, expect, type Page } from "@playwright/test";
import type { PayDashboard, PayRun } from "../../../shared/timeclock/pay-run";
import { signInForAppTest } from "./sign-in";

test.beforeEach(signInForAppTest);

const run: PayRun = {
  userId: "ot-worker", name: "OT Worker", start: "2026-10-25", end: "2026-11-07",
  version: "v1", sourceHash: "hash", issues: [], state: "ready", handoff: "OT Worker · QuickBooks · 13.30 OT",
  profile: { effective: "2026-10-25", classification: "w2", schedule: "full-time", unit: "hour",
    basis: "hourly", amountCents: 2000, overtimeRateCents: 3000, frequency: "biweekly", provider: "quickbooks" },
  regularMinutes: 3840, overtimeMinutes: 798, ptoMinutes: 480, sickMinutes: 480, excludedDriveMinutes: 35,
  baseCents: 128000, overtimeCents: 39900, leaveCents: 32000, grossCents: 199900,
  weeks: [
    { start: "2026-10-25", end: "2026-10-31", regularMinutes: 2400, overtimeMinutes: 798,
      ptoMinutes: 0, sickMinutes: 0, excludedDriveMinutes: 35 },
    { start: "2026-11-01", end: "2026-11-07", regularMinutes: 1440, overtimeMinutes: 0,
      ptoMinutes: 480, sickMinutes: 480, excludedDriveMinutes: 0 },
  ],
};

async function setup(page: Page, dashboard: PayDashboard) {
  const writes: string[] = [];
  await page.route("**/api/timeclock/**", async route => {
    const req = route.request(), path = new URL(req.url()).pathname;
    if (req.method() !== "GET") {
      writes.push(path);
      return route.abort();
    }
    let json: unknown = [];
    if (path === "/api/timeclock/auth/me") json = { id: "ot-admin", username: "Admin", role: "admin" };
    if (path === "/api/timeclock/time-entries/active") json = null;
    if (path === "/api/timeclock/admin/pay-runs") json = dashboard;
    await route.fulfill({ json });
  });
  await page.goto("/timeclock/admin/paychecks");
  await page.getByTestId("review-pay-ot-worker-2026-10-25").click();
  return writes;
}

for (const width of [393, 1280]) {
  test(`weekly overtime, leave and unpaid drive stay separate with no manual override (${width}px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const writes = await setup(page, { today: "2026-11-09", runs: [run], ledger: [] });
    const dialog = page.getByRole("dialog", { name: run.name });
    await expect(dialog).toContainText("$20.00 per hour · $30.00/h OT");
    await expect(dialog).toContainText("$1,999.00");
    await expect(dialog).toContainText("$399.00");
    await expect(dialog).toContainText("$320.00");
    await expect(dialog).toContainText("8h PTO · 8h sick · 35m unpaid drive");
    await dialog.getByText("Weekly breakdown").click();
    await expect(dialog.getByText("40h regular · 13h 18m OT · 35m unpaid drive")).toBeVisible();
    await expect(dialog.getByText("24h regular · 8h PTO · 8h sick · 0h unpaid drive")).toBeVisible();
    await expect(dialog.getByRole("spinbutton")).toHaveCount(0);
    await expect(dialog.getByRole("textbox")).toHaveCount(0);
    await expect(dialog.getByTestId("approve-pay-run")).toBeDisabled();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    expect(writes).toEqual([]);
  });
}

test("an overlapping legacy paycheck preserves saved overtime and blocks a duplicate handoff", async ({ page }) => {
  const issue = "Existing paycheck covers these dates. Check the ledger.";
  const writes = await setup(page, {
    today: "2026-11-09", runs: [{ ...run, state: "blocked", issues: [issue], handoff: "" }],
    ledger: [{ id: "saved", userId: run.userId, name: run.name, start: run.start, end: run.end,
      legacy: true, archived: false, provider: "unknown", status: "unverified", approvedAt: null,
      regularMinutes: 4800, overtimeMinutes: 120, ptoMinutes: 0, sickMinutes: null, grossCents: 166000,
      netCents: null, deductionsCents: null, reference: null, payDate: null, note: null }],
  });
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText(issue);
  await expect(dialog).toContainText("13h 18m");
  await expect(dialog.getByTestId("approve-pay-run")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Done" }).click();
  await page.getByTestId("tab-ledger").click();
  const history = page.getByTestId("ledger-saved");
  await history.getByText("Unverified").click();
  await expect(history.getByText("80h regular · 2h OT")).toBeVisible();
  await expect(history).toContainText("$1,660.00");
  await expect(history.getByRole("button", { name: /edit|recalculate|delete|copy for grok/i })).toHaveCount(0);
  expect(writes).toEqual([]);
});
