import { test, expect, type Page } from "@playwright/test";
import { signInForAppTest } from "./sign-in";
import type { PayProfile, PaySettings } from "../../../shared/timeclock/pay-run";

test.beforeEach(signInForAppTest);

const hourly: PayProfile = {
  effective: "2026-12-06", classification: "w2", schedule: "full-time", basis: "hourly", amountCents: 2875,
  unit: "hour", frequency: "biweekly", provider: "quickbooks", overtimeRateCents: 4313,
};

async function setup(page: Page, role = "admin") {
  const data: PaySettings = { today: "2026-12-17", employees: [
    { userId: "alex", name: "Alex Lee", hourlyRate: 25, profiles: [hourly, { ...hourly, effective: "2026-11-22", amountCents: 2500, overtimeRateCents: 3750 }], version: "v2" },
    { userId: "sam", name: "Sam Blake", hourlyRate: 22, profiles: [], version: "v1",
      suggestion: { provider: "wise", basis: "salary", unit: "biweekly", frequency: "biweekly", effective: "2026-12-07" } },
    { userId: "kelly", name: "Kelly Ortiz", hourlyRate: null, profiles: [], version: "v3" },
  ] };
  const writes: { method: string; url: string; body: { profile: PayProfile; version: string } }[] = [];
  let reads = 0;
  let reject = false;
  await page.route("**/api/timeclock/**", async route => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace("/api/timeclock", "/api");
    const method = request.method();
    let json: unknown = [];
    if (path === "/api/auth/me") json = { id: "me", role, username: "Admin", employmentType: "employee" };
    if (path === "/api/time-entries/active") json = null;
    if (path === "/api/calendar/status") json = { connected: false };
    if (path === "/api/pto") json = { year: Number(url.searchParams.get("year")), balances: [], sickBalances: [], requests: [] };
    if (path === "/api/admin/pay-settings") { json = data; reads++; }
    if (method !== "GET") {
      const body = request.postDataJSON();
      writes.push({ method, url: path, body });
      const worker = data.employees.find(w => path === "/api/admin/pay-settings/" + w.userId);
      if (!worker || method !== "PUT") return route.abort();
      if (reject) {
        reject = false;
        return route.fulfill({ status: 409, json: { message: "Choose a later period." } });
      }
      worker.profiles.unshift(body.profile);
      worker.version += "-new";
      json = { ok: true };
    }
    return route.fulfill({ json });
  });
  return { writes, reads: () => reads, rejectNext: () => { reject = true; } };
}

test("mobile deep link opens the right worker, separates suggestions from history and saves a Wise salary", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  const { writes } = await setup(page);
  await page.goto("/timeclock/settings?section=payroll&worker=sam");
  const dialog = page.getByRole("dialog", { name: "Sam Blake" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId("pay-classification")).toHaveValue("");
  await expect(dialog.getByTestId("pay-amount")).toHaveValue("");
  await expect(dialog.getByTestId("pay-provider")).toHaveValue("wise");
  await expect(dialog.getByTestId("pay-unit")).toHaveValue("biweekly");
  await expect(dialog.getByTestId("pay-effective")).toHaveValue("2026-12-07");
  await dialog.getByTestId("pay-classification").selectOption("1099");
  await dialog.getByTestId("pay-schedule").selectOption("part-time");
  await expect(dialog.getByTestId("pay-eligible")).toHaveValue("yes");
  await expect(dialog.getByTestId("pay-overtime")).toHaveText("—");
  await dialog.getByTestId("pay-amount").fill("2000");
  await expect(dialog.getByTestId("pay-equivalent")).toHaveText("$25.00/hr");
  await expect(dialog.getByTestId("pay-overtime")).toHaveText("$37.50/hr");
  await expect(dialog).toContainText("40 hours per week");
  expect(await dialog.locator("fieldset").evaluate(el => el.scrollWidth > el.clientWidth + 1)).toBe(false);
  await dialog.getByTestId("pay-unit").selectOption("year");
  await dialog.getByTestId("pay-amount").fill("52500.33");
  await dialog.getByTestId("pay-eligible").selectOption("no");
  await expect(dialog.getByTestId("pay-overtime")).toHaveCount(0);
  await expect(dialog.getByTestId("pay-equivalent")).toHaveText("$25.24/hr");
  expect(await dialog.evaluate(el => el.scrollWidth > el.clientWidth + 1)).toBe(false);
  await dialog.getByTestId("save-pay-settings").click();
  await expect(dialog).not.toBeVisible();
  expect(writes).toEqual([{ method: "PUT", url: "/api/admin/pay-settings/sam", body: { version: "v1", profile: {
    classification: "1099", schedule: "part-time", basis: "salary", unit: "year", amountCents: 5250033, frequency: "biweekly",
    provider: "wise", effective: "2026-12-07", overtimeRateCents: null,
  } } }]);
  await expect(page.getByTestId("pay-worker-sam")).toContainText("$52,500.33 per year");
  await page.getByTestId("edit-pay-sam").click();
  await expect(dialog.getByTestId("pay-eligible")).toHaveValue("no");
  await expect(dialog.getByTestId("pay-overtime")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByTestId("pay-worker-kelly")).toContainText("Not set up");
  await page.getByTestId("edit-pay-kelly").click();
  await expect(page.getByTestId("pay-basis")).toHaveValue("");
  await expect(page.getByTestId("pay-eligible")).toHaveValue("yes");
  await expect(page.getByTestId("pay-provider")).toHaveValue("");
  await expect(page.getByTestId("pay-effective")).toHaveValue("");
  expect(writes).toHaveLength(1);
});

test("admin reviews pay history and schedules hourly and overtime rates on a full QuickBooks period", async ({ page }) => {
  const { writes, reads, rejectNext } = await setup(page);
  await page.goto("/timeclock/settings");
  const toggle = page.getByTestId("toggle-pay-settings");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  expect(reads()).toBe(0);
  await toggle.click();
  await expect(page.getByTestId("pay-worker-alex")).toContainText("OT $43.13/hr");
  await page.getByTestId("edit-pay-alex").click();
  const dialog = page.getByRole("dialog", { name: "Alex Lee" });
  await dialog.getByText("Pay history (2)").click();
  await expect(dialog).toContainText("$25.00/hr");
  await expect(dialog.getByTestId("pay-overtime")).toHaveText("$43.13/hr");
  await expect(dialog.getByTestId("pay-equivalent")).toHaveCount(0);
  await expect(dialog.getByRole("spinbutton")).toHaveCount(1);
  await dialog.getByTestId("pay-amount").fill("30.25");
  await expect(dialog.getByTestId("pay-overtime")).toHaveText("$45.38/hr");
  await dialog.getByTestId("pay-effective").fill("2026-12-13");
  await expect(dialog.getByTestId("save-pay-settings")).toBeDisabled();
  expect(writes).toHaveLength(0);
  await dialog.getByTestId("pay-effective").fill("2026-12-20");
  rejectNext();
  await dialog.getByTestId("save-pay-settings").click();
  await expect(dialog.getByRole("alert")).toContainText("Choose a later period.");
  await expect(dialog.getByTestId("pay-amount")).toHaveValue("30.25");
  await dialog.getByTestId("pay-effective").fill("2027-01-03");
  await dialog.getByTestId("save-pay-settings").click();
  await expect(dialog).not.toBeVisible();
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual({ method: "PUT", url: "/api/admin/pay-settings/alex", body: { version: "v2",
    profile: { ...hourly, amountCents: 3025, overtimeRateCents: 4538, effective: "2027-01-03" } } });
  await expect(page.getByTestId("pay-worker-alex")).toContainText("$28.75/hr");
  await expect(page.getByTestId("pay-worker-alex")).toContainText("From Jan 3, 2027 · $30.25/hr");
});

test("salary amount and period determine the hourly equivalent and overtime independently of pay frequency", async ({ page }) => {
  const { writes } = await setup(page);
  await page.goto("/timeclock/settings?section=payroll&worker=sam");
  const dialog = page.getByRole("dialog", { name: "Sam Blake" });
  const amount = dialog.getByTestId("pay-amount");
  const unit = dialog.getByTestId("pay-unit");
  const equivalent = dialog.getByTestId("pay-equivalent");
  const overtime = dialog.getByTestId("pay-overtime");
  await dialog.getByTestId("pay-classification").selectOption("w2");
  await dialog.getByTestId("pay-schedule").selectOption("full-time");
  await expect(dialog.getByRole("spinbutton")).toHaveCount(1);
  await expect(dialog).toContainText("Overtime (1.5×)");
  await amount.fill("1600");
  await expect(equivalent).toHaveText("$20.00/hr");
  await expect(overtime).toHaveText("$30.00/hr");
  await unit.selectOption("week");
  await expect(equivalent).toHaveText("$40.00/hr");
  await expect(overtime).toHaveText("$60.00/hr");
  await unit.selectOption("month");
  await amount.fill("5200");
  await expect(equivalent).toHaveText("$30.00/hr");
  await expect(overtime).toHaveText("$45.00/hr");
  await unit.selectOption("year");
  await amount.fill("52000");
  await expect(equivalent).toHaveText("$25.00/hr");
  await expect(overtime).toHaveText("$37.50/hr");
  await dialog.getByTestId("save-pay-settings").click();
  await expect(dialog).not.toBeVisible();
  expect(writes).toHaveLength(1);
  expect(writes[0].body.profile).toMatchObject({
    basis: "salary", unit: "year", frequency: "biweekly", amountCents: 5200000, overtimeRateCents: 3750,
  });
});

test("invalid amounts clear calculated rates and prevent saving until corrected", async ({ page }) => {
  const { writes } = await setup(page);
  await page.goto("/timeclock/settings?section=payroll&worker=alex");
  const dialog = page.getByRole("dialog", { name: "Alex Lee" });
  const amount = dialog.getByTestId("pay-amount");
  const save = dialog.getByTestId("save-pay-settings");
  for (const invalid of ["0", "-10", "12.345", "10000000.01"]) {
    await amount.fill(invalid);
    await expect(dialog.getByTestId("pay-overtime")).toHaveText("—");
    await expect(dialog.getByRole("alert")).toContainText("positive USD amount");
    await expect(save).toBeDisabled();
  }
  await amount.fill("30");
  await expect(dialog.getByTestId("pay-overtime")).toHaveText("$45.00/hr");
  await expect(save).toBeEnabled();
  await dialog.getByTestId("pay-basis").selectOption("salary");
  await dialog.getByTestId("pay-unit").selectOption("year");
  await amount.fill("0.01");
  await expect(dialog.getByRole("alert")).toContainText("at least $0.01 per hour");
  await expect(save).toBeDisabled();
  expect(writes).toHaveLength(0);
});

test("monthly, weekly and QuickBooks anchors are validated before submitting", async ({ page }) => {
  const { writes } = await setup(page);
  await page.goto("/timeclock/settings?section=payroll&worker=sam");
  const set = page.getByTestId("save-pay-settings");
  await page.getByTestId("pay-frequency").selectOption("monthly");
  await expect(page.getByRole("alert")).toContainText("first of the month");
  await page.getByTestId("pay-effective").fill("2027-01-01");
  await expect(set).toBeEnabled();
  await page.getByTestId("pay-frequency").selectOption("weekly");
  await expect(set).toBeDisabled();
  await page.getByTestId("pay-effective").fill("2026-12-13");
  await expect(set).toBeEnabled();
  await page.getByTestId("pay-provider").selectOption("quickbooks");
  await page.getByTestId("pay-frequency").selectOption("biweekly");
  await expect(page.getByRole("alert")).toContainText("QuickBooks period");
  await expect(set).toBeDisabled();
  expect(writes).toHaveLength(0);
});

test("technicians cannot open payroll settings from a deep link", async ({ page }) => {
  const { reads, writes } = await setup(page, "technician");
  await page.goto("/timeclock/settings?section=payroll&worker=sam");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Settings", { useInnerText: true });
  await expect(page.getByTestId("toggle-pay-settings")).toHaveCount(0);
  expect(reads()).toBe(0);
  expect(writes).toHaveLength(0);
});
