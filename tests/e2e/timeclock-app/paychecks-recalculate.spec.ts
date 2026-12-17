import { test, expect, type Page } from "@playwright/test";
import type { LedgerEntry, PayDashboard, PayRun } from "../../../shared/timeclock/pay-run";
import { getAnchoredPayrollPeriod, getPayrollDateKey } from "../../../shared/timeclock/payroll-period";
import { signInForAppTest } from "./sign-in";

test.beforeEach(signInForAppTest);
test.use({ timezoneId: "Asia/Tokyo" });

const run: PayRun = {
  userId: "tech", name: "Payroll Technician", start: "2024-03-03", end: "2024-03-16",
  version: "opaque-server-version", sourceHash: "source", state: "ready", issues: [], handoff: "Gross USD 75.00",
  profile: { effective: "2024-03-03", classification: "w2", schedule: "full-time", basis: "hourly",
    unit: "hour", amountCents: 3000, overtimeRateCents: null, frequency: "biweekly", provider: "quickbooks" },
  regularMinutes: 150, overtimeMinutes: 0, ptoMinutes: 0, sickMinutes: 0, excludedDriveMinutes: 0, weeks: [],
  baseCents: 7500, overtimeCents: 0, leaveCents: 0, grossCents: 7500,
};
const saved: LedgerEntry = {
  ...run, id: "record", status: "approved", approvedAt: "2024-03-18T03:30:00Z",
  legacy: false, archived: false, provider: "quickbooks", netCents: null, deductionsCents: null,
  payDate: null, reference: null, note: null,
};

async function mockPayroll(page: Page, runs: PayRun[] = [run], ledger: LedgerEntry[] = []) {
  const data: PayDashboard = { today: "2024-03-17", runs, ledger };
  const reads: (string | null)[] = [];
  const writes: unknown[] = [];
  let hold: Promise<void> | undefined;
  let stale = false;
  await page.route("**/api/timeclock/**", async route => {
    const request = route.request();
    const { pathname, searchParams } = new URL(request.url());
    if (request.method() !== "GET") {
      writes.push({ path: pathname, method: request.method(), body: request.postDataJSON() });
      if (hold) await hold;
      if (stale) {
        data.runs = [{ ...run, version: "fresh", regularMinutes: 180, baseCents: 9000, grossCents: 9000, handoff: "Gross USD 90.00" }];
        return route.fulfill({ status: 409, json: { message: "Pay or time changed. Refresh before approving." } });
      }
      data.runs = [];
      data.ledger = [saved];
      return route.fulfill({ json: { ok: true } });
    }
    let json: unknown = [];
    if (pathname === "/api/timeclock/auth/me") json = { id: "payroll-admin", username: "Admin", role: "admin" };
    if (pathname === "/api/timeclock/time-entries/active") json = null;
    if (pathname === "/api/timeclock/admin/pay-runs") {
      reads.push(searchParams.get("date"));
      json = data;
    }
    await route.fulfill({ json });
  });
  await page.goto("/timeclock/admin/paychecks");
  const review = page.getByTestId("review-pay-tech-2024-03-03");
  await expect(review).toBeVisible();
  return { review, writes, reads, rejectStale: () => { stale = true; }, hold: (promise: Promise<void>) => { hold = promise; } };
}

test("QuickBooks Sunday–Saturday filters honor the Eastern date across DST", async ({ page }) => {
  const now = new Date("2024-03-18T03:30:00Z");
  const period = getAnchoredPayrollPeriod(now);
  const current: PayRun = { ...run, start: getPayrollDateKey(period.start), end: getPayrollDateKey(period.end), state: "open" };
  const mock = await mockPayroll(page, [current, run]);
  const filter = page.getByTestId("filter-pay-date");
  await expect(filter).toHaveAttribute("max", "2024-03-17");
  await expect(page.getByRole("heading", { name: "Mar 17 – Mar 30, 2024" })).toBeVisible();
  await filter.fill("2024-03-10");
  await expect(page.getByRole("heading", { name: "Mar 3 – Mar 16, 2024" })).toBeVisible();
  await expect(page.getByTestId("review-pay-tech-2024-03-17")).toHaveCount(0);
  expect(mock.reads).toContain("2024-03-10");
  await page.getByRole("button", { name: "Clear filters" }).click();
  await expect(filter).toHaveValue("");
  await expect(page.getByTestId("review-pay-tech-2024-03-17")).toBeVisible();
  expect(mock.writes).toEqual([]);
});

for (const width of [393, 1280]) {
  test(`approval locks the reviewed version while saving and refreshes the ledger (${width}px)`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const mock = await mockPayroll(page);
    await mock.review.click();
    const dialog = page.getByRole("dialog", { name: run.name });
    await expect(dialog).toContainText("2h 30m");
    await expect(dialog).toContainText("$30.00 per hour");
    await expect(dialog).toContainText("$75.00");
    await dialog.getByRole("checkbox").click();
    expect(mock.writes).toEqual([]);
    let release!: () => void;
    mock.hold(new Promise<void>(resolve => { release = resolve; }));
    try {
      await dialog.getByTestId("approve-pay-run").click();
      await expect(dialog.getByTestId("approve-pay-run")).toBeDisabled();
      await expect(dialog.getByRole("button", { name: "Cancel" })).toBeDisabled();
      await page.keyboard.press("Escape");
      await expect(dialog).toBeVisible();
      await expect.poll(() => mock.writes).toEqual([{
        path: "/api/timeclock/admin/pay-runs/approve", method: "POST",
        body: { userId: run.userId, start: run.start, version: run.version },
      }]);
    } finally {
      release();
    }
    await expect(dialog).not.toBeVisible();
    const history = page.getByTestId("ledger-record");
    await expect(history).toContainText("Payment unconfirmed");
    await expect(history).toContainText("Approved Mar 17, 2024");
    await expect(history).toContainText("$75.00");
    expect(mock.reads.length).toBeGreaterThan(1);
    expect(mock.writes).toHaveLength(1);
  });
}

test("a stale approval refreshes the calculation and requires a fresh review", async ({ page }) => {
  const mock = await mockPayroll(page);
  mock.rejectStale();
  await mock.review.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("$75.00");
  await dialog.getByRole("checkbox").click();
  await dialog.getByTestId("approve-pay-run").click();
  await expect(mock.review).toContainText("$90.00");
  await expect(dialog).not.toBeVisible();
  await mock.review.click();
  await expect(dialog).toContainText("$90.00");
  await expect(dialog.getByRole("checkbox")).not.toBeChecked();
  await expect(dialog.getByTestId("approve-pay-run")).toBeDisabled();
  expect(mock.writes).toHaveLength(1);
});

test("time changed after approval routes to the original ledger entry without recalculating it", async ({ page }) => {
  const mock = await mockPayroll(page, [{ ...run, state: "changed", handoff: "", id: saved.id }],
    [{ ...saved, status: "changed", grossCents: 3000, regularMinutes: 60, handoff: undefined }]);
  await expect(mock.review).toContainText("$75.00");
  await expect(mock.review).toContainText("Changed since approval");
  await mock.review.click();
  const history = page.getByTestId("ledger-record");
  await expect(history.getByText("1h regular")).toBeVisible();
  await expect(history).toContainText("$30.00");
  await expect(history).toContainText("Reconcile with Grok");
  await expect(history.getByRole("button", { name: /edit|recalculate|delete|copy for grok/i })).toHaveCount(0);
  await expect(page.getByTestId("approve-pay-run")).toHaveCount(0);
  expect(mock.writes).toEqual([]);
});
