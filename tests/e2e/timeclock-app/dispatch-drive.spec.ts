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
