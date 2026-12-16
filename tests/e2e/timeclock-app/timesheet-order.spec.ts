// Ported from the Replit app's own Playwright test (timesheet-order.spec.ts). The app's API is answered by the test (as in the
// app's version); ProTech OS serves the page at /timeclock and the app's API under /api/timeclock, so routes and
// paths gain that prefix and the test signs in to ProTech OS first. Desktop project only (the tests set their
// own phone or desktop sizes).
import { signInForAppTest } from "./sign-in";
import { test, expect } from "@playwright/test";

test.beforeEach(signInForAppTest);

for (const width of [393, 1280]) {
  test(`timesheet sorts adjusted entries by start time at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 852 });
    const day = new Date().toISOString().slice(0, 10);
    const entries = [
      { id: "onsite", locationType: "on-site", start: "13:30", end: "21:25" },
      { id: "drive", locationType: "drive", start: "21:26", end: "21:37" },
      { id: "warehouse", locationType: "warehouse", start: "13:00", end: "13:30" },
    ].map(e => ({ ...e, userId: "tech", clockInTime: `${day}T${e.start}:00Z`,
      clockOutTime: `${day}T${e.end}:00Z`, breakMinutes: 0, isManual: false }));
    await page.route("**/api/timeclock/**", route => {
      const path = new URL(route.request().url()).pathname.replace(/^\/api\/timeclock\//, "/api/");
      const data = path === "/api/auth/me" ? { id: "tech", username: "Test", role: "technician" }
        : path === "/api/time-entries" ? entries : path === "/api/time-entries/active" ? null : [];
      return route.fulfill({ json: data });
    });
    await page.goto(`/timeclock/timesheet`, { waitUntil: "domcontentloaded" });
    const prefix = width < 768 ? "mobile-entry-" : "row-entry-";
    const rows = page.locator(`[data-testid^="${prefix}"]`);
    await expect(rows).toHaveCount(3);
    expect(await rows.evaluateAll(nodes => nodes.map(n => n.getAttribute("data-testid"))))
      .toEqual(["warehouse", "onsite", "drive"].map(id => prefix + id));
  });
}
