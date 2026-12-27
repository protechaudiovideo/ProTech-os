import { test, expect } from "@playwright/test";
import { login } from "../login";
import { getPayrollDateKey } from "../../../shared/timeclock/payroll-period";
import type { DispatchStop, ManualDispatch } from "../../../shared/timeclock/dispatch";

test("technicians can see only their own Timeclock stops without loading the company calendar", async ({ page }) => {
  await login(page, "tech@e2e.test");
  const requested: string[] = [];
  page.on("request", req => {
    if (req.url().includes("/api/timeclock/calendar/")) requested.push(req.url());
  });
  const plan = page.waitForRequest(req => req.url().includes("/api/timeclock/dispatch?"));
  await page.goto("/timeclock/calendar");
  expect(new URL((await plan).url()).searchParams.get("mine")).toBe("true");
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
    if (route.request().method() === "GET") return route.fulfill({ json: { today: date, stops: [stop] } });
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
