import { test, expect } from "@playwright/test";
import { login } from "../login";
import { getPayrollDateKey } from "../../../shared/timeclock/payroll-period";
import type { DispatchStop, ManualDispatch, DispatchOptions } from "../../../shared/timeclock/dispatch";

const options: DispatchOptions = {
  workers: [{ workerId: "worker", workerName: "Terry Tech" }],
  projects: [{ projectId: "site", projectName: "Taylor", jobName: "Network setup" }],
};

test("technicians can see only their own Timeclock stops without loading the company calendar", async ({ page }) => {
  await login(page, "tech@e2e.test");
  const requested: string[] = [];
  page.on("request", req => {
    if (/timeclock\/(calendar\/|dispatch\/options|time-adjustment\/users)/.test(req.url())) requested.push(req.url());
  });
  const plan = page.waitForResponse(res => res.url().includes("/api/timeclock/dispatch?"));
  await page.goto("/timeclock/calendar");
  expect(await (await plan).json()).toMatchObject({ canPlan: false });
  await expect(page.getByText("My stops", { exact: true })).toBeVisible();
  await expect(page.getByTestId("add-stop")).toHaveCount(0);
  await expect(page.getByTestId("text-calendar-not-connected")).toHaveCount(0);
  expect(requested).toEqual([]);
});

test("the admin sees who changed an arrival and previews a cancellation before saving it", async ({ page }) => {
  await login(page, "admin@e2e.test");
  const date = getPayrollDateKey(new Date());
  let stop: DispatchStop = {
    id: "arrival", workerId: "worker", workerName: "Terry Tech", projectName: "Taylor", projectId: "site",
    stopKey: "first", date, arrival: "09:00", status: "scheduled", source: "slack", changedBy: "mike",
    issuedAt: new Date().toISOString(), revision: 2,
  };
  const writes: ManualDispatch[] = [];
  await page.route("**/api/timeclock/dispatch**", async route => {
    if (route.request().url().endsWith("/options")) return route.fulfill({ json: options });
    if (route.request().method() === "GET") return route.fulfill({ json: { today: date, stops: [stop], canPlan: true } });
    const input = route.request().postDataJSON() as ManualDispatch;
    writes.push(input);
    const updated = { ...stop, status: "cancelled" as const, changedBy: "admin" as const, source: "manual" as const, revision: 3 };
    if (!input.preview) stop = updated;
    await route.fulfill({ json: { stop: updated, preview: input.preview, replayed: false } });
  });
  await page.goto("/timeclock/calendar");
  await page.getByTestId("planned-stop").filter({ visible: true }).click();
  await expect(page.getByTestId("daily-stop")).toContainText("Arrive by 9:00 AM ET");
  await expect(page.getByTestId("daily-stop")).toContainText("Mike · Slack");
  await page.getByTestId("edit-stop").click();
  await page.getByRole("button", { name: "Cancel stop", exact: true }).click();
  await expect(page.getByTestId("stop-submit")).toHaveText("Confirm cancellation");
  expect(writes).toEqual([{ workerId: "worker", projectId: "site", date, arrival: "09:00",
    action: "cancel", preview: true, stopKey: "first", expectedRevision: 2 }]);
  await page.getByTestId("stop-submit").click();
  await expect(page.getByTestId("daily-stop")).toContainText("Cancelled");
  expect(writes[1]).toEqual({ ...writes[0], preview: false });
});

test("a PM corrects a stop only after a fresh preview and without accessing admin data", async ({ page }) => {
  await login(page, "pm@e2e.test");
  const date = getPayrollDateKey(new Date());
  let stop: DispatchStop = {
    id: "arrival", workerId: "worker", workerName: "Terry Tech", projectName: "Taylor", projectId: "site",
    stopKey: "second", date, arrival: "13:30", end: "15:00", travelMinutes: 30, status: "scheduled",
    source: "sms", changedBy: "mike", issuedAt: new Date().toISOString(), revision: 1,
  };
  const writes: ManualDispatch[] = [];
  const adminReads: string[] = [];
  page.on("request", req => {
    if (/timeclock\/(calendar\/|time-adjustment\/users|projects)/.test(req.url())) adminReads.push(req.url());
  });
  await page.route("**/api/timeclock/dispatch**", async route => {
    const request = route.request();
    if (request.url().endsWith("/options")) return route.fulfill({ json: options });
    if (request.method() === "GET") return route.fulfill({ json: { today: date, stops: [stop], canPlan: true } });
    const input = request.postDataJSON() as ManualDispatch;
    writes.push(input);
    if (writes.length === 1) return route.fulfill({ status: 409, json: { message: "Travel requires 30 minutes." } });
    const updated: DispatchStop = { ...stop, arrival: input.arrival, revision: 2, changedBy: "project_manager", source: "manual" };
    if (!input.preview) stop = updated;
    await route.fulfill({ json: { stop: updated, preview: input.preview, previewToken: "receipt", replayed: false } });
  });
  await page.goto("/timeclock/calendar");
  await page.getByTestId("planned-stop").filter({ visible: true }).click();
  await page.getByTestId("edit-stop").click();
  const submit = page.getByTestId("stop-submit");
  await page.locator("#stop-arrival").fill("13:00");
  await submit.click();
  await expect(page.getByRole("dialog")).toContainText("Travel requires 30 minutes.");
  await expect(page.locator("#stop-arrival")).toHaveValue("13:00");
  await page.locator("#stop-arrival").fill("14:00");
  await submit.click();
  await expect(submit).toHaveText("Save stop");
  expect(stop.arrival).toBe("13:30");
  expect(writes[1]).toMatchObject({ arrival: "14:00", end: "15:00", travelMinutes: 30, preview: true, expectedRevision: 1 });
  await submit.click();
  await expect(page.getByTestId("daily-stop")).toContainText("Project manager");
  await expect(page.getByTestId("daily-stop")).toContainText("2:00 PM ET");
  expect(writes[2]).toEqual({ ...writes[1], preview: false, previewToken: "receipt" });
  expect(adminReads).toEqual([]);
});

test("offline PM corrections cannot be queued and reconnect refreshes crew permissions", async ({ page, context }) => {
  await login(page, "pm@e2e.test");
  const today = getPayrollDateKey(new Date());
  const writes: unknown[] = [];
  let allowed = true;
  await page.route("**/api/timeclock/dispatch**", async route => {
    if (route.request().method() !== "GET") writes.push(route.request().postDataJSON());
    if (route.request().url().endsWith("/options")) return route.fulfill({ json: options });
    await route.fulfill({ json: { today, canPlan: allowed, stops: allowed ? [{
      id: "arrival", workerId: "worker", workerName: "Terry Tech", projectName: "Taylor", projectId: "site",
      stopKey: "first", date: today, arrival: "09:00", status: "scheduled", source: "sms", changedBy: "mike",
      issuedAt: new Date().toISOString(), revision: 1,
    }] : [] } });
  });
  await page.goto("/timeclock/calendar");
  await page.getByTestId("planned-stop").filter({ visible: true }).click();
  await page.getByTestId("edit-stop").click();
  await expect(page.getByTestId("stop-submit")).toBeEnabled();
  try {
    await context.setOffline(true);
    await expect(page.getByTestId("stop-submit")).toBeDisabled();
    await expect(page.getByRole("button", { name: "Cancel stop" })).toBeDisabled();
    await page.getByRole("button", { name: "Close", exact: true }).first().click();
    await expect(page.getByTestId("crew-offline")).toContainText("Offline");
    await expect(page.getByTestId("daily-stop")).toContainText("Taylor");
    await expect(page.getByTestId("edit-stop")).toHaveCount(0);
    await expect(page.getByTestId("add-stop")).toHaveCount(0);
    allowed = false;
  } finally {
    await context.setOffline(false);
  }
  await expect(page.getByTestId("crew-offline")).toHaveCount(0);
  await expect(page.getByTestId("daily-stop")).toHaveCount(0);
  await expect(page.getByTestId("add-stop")).toHaveCount(0);
  expect(writes).toEqual([]);
});
