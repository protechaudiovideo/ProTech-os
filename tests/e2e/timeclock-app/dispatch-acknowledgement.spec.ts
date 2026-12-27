import { expect, test, type Page } from "@playwright/test";
import type { DispatchStop } from "../../../shared/timeclock/dispatch";
import { getPayrollDateKey } from "../../../shared/timeclock/payroll-period";
import { login } from "../login";

const today = getPayrollDateKey(new Date());
function visit(changes: Partial<DispatchStop> = {}): DispatchStop {
  return {
    id: "22b8fbb7-34d7-4a91-9781-52e9f4d13ca4", revision: 1, workerId: "worker", workerName: "Terry Tech",
    stopKey: "morning", date: today, projectId: "site", projectName: "Taylor", arrival: "09:00",
    status: "scheduled", source: "sms", changedBy: "mike", issuedAt: new Date().toISOString(),
    recordedAt: new Date().toISOString(), acknowledgedAt: null, canAcknowledge: true, ...changes,
  };
}
async function personalPlan(page: Page, stops: () => DispatchStop[]) {
  await login(page, "tech@e2e.test");
  await page.route("**/api/timeclock/dispatch?mine=true", route =>
    route.fulfill({ json: { today, canPlan: false, stops: stops() } }));
}

test("acknowledgement is explicit, scoped to a revision and checked after losing a response", async ({ page, context }) => {
  let stop = visit();
  await personalPlan(page, () => [stop]);
  const writes: unknown[] = [];
  await page.route("**/api/timeclock/dispatch/acknowledge", async route => {
    writes.push(route.request().postDataJSON());
    stop = { ...stop, acknowledgedAt: new Date().toISOString(), canAcknowledge: false };
    await route.abort("connectionreset");
  });
  const button = page.getByTestId("acknowledge-stop");
  const check = page.getByTestId("stop-acknowledged");
  await page.goto("/");
  await expect(button).toBeVisible();
  await expect(check).toHaveCount(0);
  try {
    await context.setOffline(true);
    await expect(page.getByTestId("crew-offline")).toBeVisible();
    await expect(button).toHaveCount(0);
  } finally {
    await context.setOffline(false);
  }
  await expect(button).toBeVisible();
  expect(writes).toEqual([]);
  await button.click();
  await expect(check).toBeVisible();
  await expect(button).toHaveCount(0);
  await page.goto("/my-day");
  await expect(check).toBeVisible();
  await page.goto("/timeclock");
  await expect(check).toBeVisible();
  await expect(page.getByRole("button", { name: "Start Drive" })).toBeEnabled();
  stop = visit({ revision: 2, arrival: "11:00" });
  await page.evaluate(() => window.dispatchEvent(new Event("protech:crew-refresh")));
  await expect(button).toBeVisible();
  await expect(check).toHaveCount(0);
  expect(writes).toEqual([{ id: stop.id, revision: 1 }]);
});

test("a stale response never acknowledges a replacement or hides a cancellation", async ({ page }) => {
  let stop = visit();
  await personalPlan(page, () => [stop]);
  const writes: unknown[] = [];
  await page.route("**/api/timeclock/dispatch/acknowledge", async route => {
    writes.push(route.request().postDataJSON());
    if (writes.length === 1) {
      stop = visit({ revision: 2, status: "cancelled" });
      return route.fulfill({ status: 409, json: { message: "This stop changed." } });
    }
    const acknowledgedAt = new Date().toISOString();
    if (writes.length === 3) stop = { ...stop, acknowledgedAt, canAcknowledge: false };
    await route.fulfill({ json: { id: stop.id, revision: stop.revision, acknowledgedAt } });
  });
  await page.goto("/timeclock");
  const button = page.getByTestId("acknowledge-stop");
  await button.click();
  await expect(page.getByText(/This stop changed/)).toBeVisible();
  await expect(page.getByTestId("today-stops")).toContainText("Cancelled · Taylor");
  expect(writes).toEqual([{ id: stop.id, revision: 1 }]);
  await button.click();
  await expect(page.getByText(/Couldn’t verify your response/)).toBeVisible();
  await expect(page.getByTestId("stop-acknowledged")).toHaveCount(0);
  await button.click();
  await expect(page.getByTestId("stop-acknowledged")).toBeVisible();
  expect(writes.slice(1)).toEqual([{ id: stop.id, revision: 2 }, { id: stop.id, revision: 2 }]);
});

test("a later revision is visible and actionable directly on Today", async ({ page }) => {
  const changed = visit({
    id: "661b8d93-40b3-47a1-87e9-2165a4481e88", projectName: "Jones", arrival: "15:00", revision: 3,
  });
  const writes: unknown[] = [];
  await personalPlan(page, () => [visit({ canAcknowledge: false }), changed]);
  await page.route("**/api/timeclock/dispatch/acknowledge", route => {
    writes.push(route.request().postDataJSON());
    changed.acknowledgedAt = new Date().toISOString();
    changed.canAcknowledge = false;
    return route.fulfill({ json: { id: changed.id, revision: 3, acknowledgedAt: changed.acknowledgedAt } });
  });
  await page.goto("/");
  await expect(page.getByTestId("today-stops")).toContainText("Updated · Jones");
  await page.getByRole("button", { name: /Got it · Jones/ }).click();
  await expect(page.getByTestId("acknowledge-stop")).toHaveCount(0);
  expect(writes).toEqual([{ id: changed.id, revision: 3 }]);
});

test("a planner sees each worker's actual acknowledgement and cannot act for them", async ({ page }) => {
  await login(page, "pm@e2e.test");
  const stop = visit({ canAcknowledge: false });
  await page.route("**/api/timeclock/dispatch?**", route =>
    route.fulfill({ json: { today, canPlan: true, stops: [stop] } }));
  await page.goto("/timeclock/calendar");
  await page.getByTestId("planned-stop").filter({ visible: true }).click();
  const row = page.getByTestId("daily-stop");
  await expect(row).toContainText("Not acknowledged");
  await expect(page.getByTestId("acknowledge-stop")).toHaveCount(0);
  stop.acknowledgedAt = new Date().toISOString();
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(row.getByTestId("stop-acknowledged")).toContainText("Acknowledged");
  stop.acknowledgedAt = null;
  stop.revision++;
  stop.arrival = "11:30";
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(row).toContainText("11:30 AM");
  await expect(row).toContainText("Not acknowledged");
  await expect(page.getByTestId("acknowledge-stop")).toHaveCount(0);
});
