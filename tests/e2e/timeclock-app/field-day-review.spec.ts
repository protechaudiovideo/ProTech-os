import { test, expect } from "@playwright/test";
import { login } from "../login";

test("field review separates hours from job attribution, even after a human review", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await login(page, "admin@e2e.test");
  const start = "2026-02-12T14:00:00Z", end = "2026-02-12T22:00:00Z";
  let status = "pending";
  const writes: string[] = [];
  await page.route("**/api/timeclock/**", async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace("/api/timeclock", "");
    if (request.method() !== "GET") {
      writes.push(path);
      if (path !== "/admin/field-days/one/review") return route.abort();
      status = request.postDataJSON().status;
      return route.fulfill({ json: { status } });
    }
    if (path !== "/admin/field-days") return route.continue();
    await route.fulfill({ json: {
      days: [{
        id: "one", workerName: "Terry Tech", date: "2026-02-12", start, end, status,
        lunchStart: "2026-02-12T17:00:00Z", lunchMinutes: 20,
        segments: [{ start, activity: "job", label: "Oak Street", automatic: true }],
        comparison: {
          result: "time_only", minutes: 480, entryCount: 1, recordedMinutes: 480, open: false,
          timesAligned: true, activitiesAligned: true, jobCheck: "unverified", payCheck: "not_assessed",
          officialLunch: { start: "12:30", minutes: 25 }, lunchDiffers: true,
          official: [{ activity: "on-site", project: "Maple House", start, end, unpaidMinutes: 0 }],
        },
      }], nextOffset: null,
    } });
  });
  await page.goto("/timeclock/admin/reports");
  await page.getByTestId("report-all-workers").click();
  await page.getByTestId("field-days").click();
  const day = page.getByTestId("field-day");
  await expect(day).toContainText("Hours align · Check jobs");
  await day.locator("summary").click();
  await expect(day.getByText(/Oak Street/)).toBeVisible();
  await expect(day.getByText(/Maple House/)).toBeVisible();
  await expect(day.getByText("Paid lunch · Reports differ")).toBeVisible();
  await expect(day.getByText("12:00 PM · 20 min")).toBeVisible();
  await expect(day.getByText("12:30 PM · 25 min")).toBeVisible();
  await day.getByRole("button", { name: "Mark reviewed" }).click();
  await expect(day.locator("summary")).toContainText("Reviewed");
  await expect(day).toContainText("Check jobs");
  await expect(day).not.toContainText("Time matches");
  expect(writes).toEqual(["/admin/field-days/one/review"]);
});
