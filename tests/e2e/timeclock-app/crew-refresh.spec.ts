import { test, expect } from "@playwright/test";
import { getPayrollDateKey } from "../../../shared/timeclock/payroll-period";
import { login } from "../login";

test("an open crew screen picks up a remote correction without clocking in, even with no new unread messages", async ({ page }) => {
  await login(page, "tech@e2e.test");
  const today = getPayrollDateKey(new Date());
  let revision = 1;
  let feedReads = 0;
  let planReads = 0;
  const writes: string[] = [];
  await page.route("**/api/notifications", route => {
    feedReads++;
    return route.fulfill({ json: { items: [], unread: 0, crewSignal: "my-plan-" + revision } });
  });
  await page.route("**/api/timeclock/dispatch?mine=true", route => {
    planReads++;
    return route.fulfill({ json: { today, canPlan: false, stops: [
      { id: "first", date: today, projectName: "Taylor", revision, arrival: revision === 1 ? "09:00" : "10:30", status: "scheduled" },
    ] } });
  });
  page.on("request", r => {
    if (r.method() !== "GET" && r.url().includes("/api/timeclock/")) writes.push(r.url());
  });
  // Exercise the bell's existing foreground refresh without adding a schedule timer.
  // The route handler starts before the browser has received the bell's
  // response. Advancing its clock while that query is in flight can fold
  // two polls into one. Also avoid a rollover at Eastern midnight.
  await page.clock.install({ time: new Date(today + "T16:00:00Z") });
  const feedComplete = () => page.waitForResponse("**/api/notifications").then(response => response.finished());
  await Promise.all([feedComplete(), page.goto("/timeclock")]);
  const plan = page.getByTestId("today-stops");
  await expect(plan).toContainText("9:00 AM");
  await expect.poll(() => feedReads).toBeGreaterThan(0);
  const firstReads = planReads;
  const initial = feedReads;
  await Promise.all([feedComplete(), page.clock.fastForward(61_000)]);
  await expect.poll(() => feedReads).toBeGreaterThan(initial);
  expect(planReads).toBe(firstReads);
  revision++;
  await Promise.all([feedComplete(), page.clock.fastForward(61_000)]);
  await expect(plan).toContainText("10:30 AM");
  await expect(plan).toContainText("Updated");
  expect(planReads).toBe(firstReads + 1);
  expect(writes).toEqual([]);
});
