import { test, expect } from "@playwright/test";
import { getPayrollDateKey } from "../../../shared/timeclock/payroll-period";
import { login } from "../login";

test("a changed plan is informational until a technician explicitly starts driving", async ({ page }) => {
  await login(page, "tech@e2e.test");
  const today = getPayrollDateKey(new Date());
  const writes: unknown[] = [];
  await page.route("**/api/timeclock/time-entries/active", route => route.fulfill({ body: "null", contentType: "application/json" }));
  await page.route("**/api/timeclock/time-entries/clock-in", route => {
    writes.push(route.request().postDataJSON());
    return route.fulfill({ status: 201, json: { id: "fixture" } });
  });
  await page.route("**/api/timeclock/dispatch?mine=true", route => route.fulfill({ json: { today, stops: [
    { id: "stop1", date: today, projectName: "Taylor", revision: 2, arrival: "09:00", status: "scheduled" },
    { id: "stop2", date: today, projectName: "Jones", revision: 1, arrival: "13:30", status: "scheduled" },
    { id: "stop3", date: today, projectName: "Smith", revision: 2, arrival: "15:00", status: "cancelled" },
  ] }}));
  await page.goto("/timeclock");
  const stops = page.getByTestId("today-stops");
  await expect(stops).toContainText("Taylor");
  await expect(stops).toContainText("9:00 AM");
  await expect(stops).toContainText("Cancelled · Smith");
  await stops.getByText("1 more stop today").click();
  await expect(stops.getByText("Jones")).toBeVisible();
  expect(writes).toEqual([]);
  await page.getByRole("button", { name: "Start Drive" }).click();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0]).toMatchObject({ locationType: "drive" });
  expect(writes[0]).not.toHaveProperty("projectId");
});

test("personal crew arrivals refresh on focus and disappear if access is withdrawn", async ({ page }) => {
  await login(page, "tech@e2e.test");
  const today = getPayrollDateKey(new Date());
  let revision = 1;
  await page.route("**/api/timeclock/dispatch?mine=true", route => revision > 2
    ? route.fulfill({ status: 403, json: { message: "No access" } })
    : route.fulfill({ json: { today, canPlan: false, stops: [
      { id: "first", date: today, projectName: "Taylor", revision, arrival: revision === 1 ? "09:00" : "10:30", status: "scheduled" },
    ] } }));
  for (const path of ["/", "/my-day", "/timeclock"]) {
    revision = 1;
    await page.goto(path);
    const plan = page.getByTestId("today-stops");
    await expect(plan).toContainText("9:00 AM");
    revision++;
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(plan).toContainText("10:30 AM");
    await expect(plan).toContainText("Updated");
    revision++;
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(plan).toHaveCount(0);
  }
});

test("a crew plan stays marked offline until reconnect validates it, then refreshes on a change hint", async ({ page, context }) => {
  await login(page, "tech@e2e.test");
  const today = getPayrollDateKey(new Date());
  let arrival = "09:00";
  let reads = 0;
  let resume!: () => void;
  const hold = new Promise<void>(resolve => { resume = resolve; });
  await page.route("**/api/timeclock/dispatch?mine=true", async route => {
    reads++;
    if (arrival === "10:30") await hold;
    await route.fulfill({ json: { today, canPlan: false, stops: [
      { id: "first", date: today, projectName: "Taylor", revision: reads, arrival, status: "scheduled" },
      { id: "next", date: today, projectName: "Smith", revision: 1, arrival: "14:00", status: "scheduled" },
    ] } });
  });
  await page.goto("/");
  const plan = page.getByTestId("today-stops");
  const warning = page.getByTestId("crew-offline");
  await expect(plan).toContainText("9:00 AM");
  const hint = () => page.evaluate(() => window.dispatchEvent(new CustomEvent("protech:crew-refresh", {
    detail: { projectName: "Ignore event contents", arrival: "18:45" },
  })));
  try {
    await context.setOffline(true);
    await expect(warning).toContainText("Offline");
    await expect(plan).toContainText("9:00 AM");
    await expect(plan.getByRole("link")).toHaveCount(0);
    await plan.getByText(/1 more/).click();
    await expect(plan.getByText("Smith")).toBeVisible();
    const previous = reads;
    await hint();
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    expect(reads).toBe(previous);
    arrival = "10:30";
    await context.setOffline(false);
    await expect.poll(() => reads).toBeGreaterThan(previous);
    await expect(warning).toBeVisible();
  } finally {
    resume();
    await context.setOffline(false);
  }
  await expect(plan).toContainText("10:30 AM");
  await expect(warning).toHaveCount(0);
  await expect(plan.getByRole("link")).toBeVisible();
  arrival = "11:15";
  await hint();
  await expect(plan).toContainText("11:15 AM");
  await expect(plan).not.toContainText("Ignore event contents");
});
