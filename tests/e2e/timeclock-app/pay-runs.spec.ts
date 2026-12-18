import { expect, test, type Page } from "@playwright/test";
import type { LedgerEntry, PayDashboard, PayRun } from "../../../shared/timeclock/pay-run";
import { login } from "../login";

const run: PayRun = {
  userId: "one", name: "Jamie Crew", version: "v1", state: "ready", start: "2026-12-06", end: "2026-12-12",
  handoff: "Jamie Crew · Wise · Gross USD 1,075.00", regularMinutes: 1920, overtimeMinutes: 120,
  ptoMinutes: 480, sickMinutes: 0, excludedDriveMinutes: 45, baseCents: 80000, overtimeCents: 7500,
  leaveCents: 20000, grossCents: 107500, issues: [], sourceHash: "hash", weeks: [],
  profile: { effective: "2026-11-01", classification: "w2", basis: "hourly", amountCents: 2500, unit: "hour",
    frequency: "weekly", schedule: "full-time", provider: "wise", overtimeRateCents: 3750 },
};
const item: LedgerEntry = {
  ...run, id: "record", status: "approved", provider: "wise", legacy: false, archived: false,
  netCents: null, deductionsCents: null, payDate: null, reference: null, note: null, approvedAt: "2026-12-14T17:00:00Z",
};

async function payroll(page: Page, fail = false) {
  await login(page, "admin@e2e.test");
  const dashboard: PayDashboard = {
    today: "2026-12-16", runs: [
      { ...run }, { ...run, start: "2026-12-13", end: "2026-12-19", state: "open", handoff: "" },
      { ...run, userId: "two", name: "Alex Lee", profile: null, state: "blocked", issues: ["Missing profile"], handoff: "" },
    ],
    ledger: [
      { ...item, id: "old", userId: "former", name: "Past Worker", legacy: true, archived: true, status: "unverified", start: "2026-11-01", end: "2026-11-07" },
      { ...item, id: "stale", status: "changed", start: "2026-11-08", end: "2026-11-14" },
    ],
  };
  const writes: Array<{ path: string; body: Record<string, unknown> }> = [];
  await page.route("**/api/timeclock/admin/pay-runs**", route => {
    const req = route.request();
    const path = new URL(req.url()).pathname.split("/").pop()!;
    if (req.method() === "GET") return route.fulfill({ json: dashboard });
    const body = req.postDataJSON();
    writes.push({ path, body });
    if (fail) return route.fulfill({ status: 409, json: { message: "Changed since review." } });
    if (path === "approve") {
      dashboard.ledger.unshift({ ...item });
      dashboard.runs[0].state = "approved";
    } else if (path === "receipt" && body.status === "paid") {
      Object.assign(dashboard.ledger[0], body);
    } else if (path === "receipt" && body.status === "adjustment") {
      dashboard.ledger.push({ ...item, ...body, id: "adj", parentId: "record" });
    }
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto("/timeclock/admin/paychecks");
  await expect(page.getByTestId("pay-run-one-2026-12-06")).toBeVisible();
  return writes;
}

async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await expect(page.getByRole("dialog")).toHaveCount(1);
  // The decorative glass canvas extends behind the frame. Check the actual controls.
  expect(await page.getByRole("dialog").evaluate(node => {
    const frame = node.getBoundingClientRect();
    return Array.from(node.querySelectorAll("input, button, select, textarea")).every(el => {
      const bounds = el.getBoundingClientRect();
      return bounds.left >= frame.left - 1 && bounds.right <= frame.right + 1;
    });
  })).toBe(true);
}

test("review one closed run, verify provider evidence and add a separate signed adjustment", async ({ page }) => {
  const writes = await payroll(page);
  const dialog = page.getByRole("dialog");
  await expect(page.getByTestId("paychecks-page").getByText(/Calculator|Add Wise Recipient|Create Paycheck|Pay via Wise/)).toHaveCount(0);
  await page.getByTestId("filter-pay-worker").selectOption("one");
  await expect(page.getByText("Alex Lee")).toBeHidden();
  await expect(page.getByTestId("link-pay-settings")).toHaveAttribute("href", "/timeclock/settings?section=payroll&worker=one");
  await page.getByTestId("review-pay-one-2026-12-13").click();
  await expect(dialog.getByTestId("approve-pay-run")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.getByTestId("filter-pay-date").fill("2026-12-10");
  await expect(page.getByTestId("pay-run-one-2026-12-13")).toHaveCount(0);
  await page.getByTestId("review-pay-one-2026-12-06").click();
  await fits(page);
  await expect(dialog).toContainText(run.handoff);
  await expect(dialog.getByTestId("approve-pay-run")).toBeDisabled();
  await dialog.getByRole("checkbox").click();
  await dialog.getByTestId("approve-pay-run").click();
  await expect(page.getByTestId("copy-pay-handoff")).toBeVisible();
  expect(writes).toEqual([{ path: "approve", body: { userId: "one", start: run.start, version: "v1" } }]);
  await page.getByTestId("confirm-pay-record").click();
  await fits(page);
  await dialog.getByLabel("Result").selectOption("paid");
  await dialog.getByLabel("Provider reference").fill("WR-128");
  await dialog.getByLabel("Pay date").fill("2026-12-15");
  await dialog.getByLabel("Gross", { exact: true }).fill("1075");
  await dialog.getByLabel("Net", { exact: true }).fill("925.25");
  await dialog.getByLabel("Deductions").fill("150");
  await expect(dialog.getByTestId("save-pay-confirmation")).toBeDisabled();
  await dialog.getByLabel("Deductions").fill("149.75");
  await dialog.getByTestId("save-pay-confirmation").click();
  await expect(page.getByTestId("ledger-record")).toContainText("Paid");
  await expect(page.getByTestId("copy-pay-handoff")).toHaveCount(0);
  expect(writes[1]).toEqual({ path: "receipt", body: { id: "record", provider: "wise", reference: "WR-128",
    status: "paid", payDate: "2026-12-15", grossCents: 107500, netCents: 92525, deductionsCents: 14975 } });
  await page.getByTestId("confirm-pay-record").click();
  await dialog.getByLabel("Provider reference").fill("WR-129");
  await dialog.getByLabel("Pay date").fill("2026-12-16");
  await dialog.getByLabel("Gross", { exact: true }).fill("-20");
  await dialog.getByLabel("Net", { exact: true }).fill("-20");
  await dialog.getByLabel("Deductions").fill("0");
  await expect(dialog.getByTestId("save-pay-confirmation")).toBeDisabled();
  await dialog.getByLabel("Reason for adjustment").fill("Provider correction");
  await dialog.getByTestId("save-pay-confirmation").click();
  await expect(page.getByTestId("ledger-adj")).toContainText("Adjustment");
  expect(writes[2].body).toMatchObject({ status: "adjustment", grossCents: -2000, netCents: -2000, id: "record" });
  expect(writes).toHaveLength(3);
});

test("stale approvals stop and archived history stays read-only", async ({ page }) => {
  const writes = await payroll(page, true);
  const options = page.getByTestId("filter-pay-worker").locator("option");
  await expect(options).toHaveText(["All employees", "Alex Lee", "Jamie Crew"]);
  await page.getByTestId("review-pay-two-2026-12-06").click();
  await expect(page.getByTestId("approve-pay-run")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Set up employee pay" })).toHaveAttribute("href", "/timeclock/settings?section=payroll&worker=two");
  await page.keyboard.press("Escape");
  await page.getByTestId("review-pay-one-2026-12-06").click();
  await page.getByRole("dialog").getByRole("checkbox").click();
  await page.getByTestId("approve-pay-run").click();
  await expect(page.getByRole("alert")).toContainText("Changed since review.");
  await expect(page.getByTestId("approve-pay-run")).toBeDisabled();
  await page.keyboard.press("Escape");
  await page.getByTestId("tab-ledger").click();
  const history = page.getByTestId("ledger-old");
  await expect(history.getByText("Past Worker")).toBeVisible();
  await expect(options).toHaveText(["All employees", "Alex Lee", "Jamie Crew"]);
  await history.getByText("Unverified").click();
  await expect(history).toContainText("Archived");
  await expect(history.getByText("32h regular · 2h OT · 8h PTO")).toBeVisible();
  await expect(history.getByRole("button")).toHaveCount(0);
  await page.getByTestId("ledger-stale").getByText("Changed", { exact: true }).click();
  await expect(page.getByTestId("copy-pay-handoff")).toHaveCount(0);
  await page.getByTestId("confirm-pay-stale").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Result").selectOption("submitted");
  await dialog.getByLabel("Provider reference").fill("QB-123");
  await dialog.getByLabel("Pay date").fill("2026-12-17");
  await dialog.getByLabel("Gross", { exact: true }).fill("1075");
  await dialog.getByLabel("Net", { exact: true }).fill("1075");
  await dialog.getByLabel("Deductions").fill("0");
  await expect(dialog.getByTestId("save-pay-confirmation")).toBeDisabled();
  await dialog.getByLabel("What did you reconcile with Grok?").fill("Checked the updated hours.");
  await expect(dialog.getByTestId("save-pay-confirmation")).toBeEnabled();
  expect(writes).toHaveLength(1);
});
