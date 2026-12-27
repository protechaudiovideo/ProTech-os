import { readFile } from "node:fs/promises";
import { expect, test, type Page } from "@playwright/test";
import { login } from "../login";

async function openReports(page: Page, now: string) {
  await login(page, "admin@e2e.test");
  await page.clock.setFixedTime(new Date(now));
  await page.goto("/timeclock/admin/reports");
  await page.getByTestId("report-all-workers").click();
}

const yearEnd = {
  now: "2027-01-03T04:30:00Z", // Still Saturday in New York.
  start: "2026-12-20T05:00:00.000Z", next: "2027-01-03T05:00:00.000Z",
  title: "Sun, Dec 20 — Sat, Jan 2", today: "2027-01-02",
};

for (const period of [
  { timezoneId: "UTC", ...yearEnd },
  { timezoneId: "America/Los_Angeles", ...yearEnd },
  {
    timezoneId: "Asia/Manila", now: "2026-03-10T17:00:00Z",
    start: "2026-03-01T05:00:00.000Z", next: "2026-03-15T04:00:00.000Z",
    title: "Sun, Mar 1 — Sat, Mar 14", today: "2026-03-10",
  },
  {
    timezoneId: "America/New_York", now: "2027-11-09T17:00:00Z",
    start: "2027-11-07T04:00:00.000Z", next: "2027-11-21T05:00:00.000Z",
    title: "Sun, Nov 7 — Sat, Nov 20", today: "2027-11-09",
  },
]) {
  test.describe(period.timezoneId, () => {
    test.use({ timezoneId: period.timezoneId });
    test("Reports highlights the exact 14 Eastern payroll dates and navigates at Eastern midnight", async ({ page }) => {
      const starts: string[] = [], lunches: string[] = [];
      page.on("request", request => {
        const { pathname, searchParams } = new URL(request.url());
        if (pathname === "/api/timeclock/admin/time-entries" && searchParams.get("periodDays") === "14") {
          starts.push(searchParams.get("weekStart")!);
        }
        if (pathname === "/api/timeclock/paid-lunch" && searchParams.get("team") === "1") {
          lunches.push(searchParams.get("from") + "/" + searchParams.get("through"));
        }
      });
      await openReports(page, period.now);
      const days = Array.from({ length: 14 }, (_, index) =>
        new Date(Date.parse(period.start) + index * 86400000).toISOString().slice(0, 10));
      const picker = page.getByTestId("button-date-picker");
      await expect(picker).toHaveText(period.title);
      await expect.poll(() => starts.at(-1)).toBe(period.start);
      await expect.poll(() => lunches.at(-1)).toBe(days[0] + "/" + days[13]);
      await picker.click();
      await expect(page.locator('[data-day][aria-selected="true"]')).toHaveAttribute("data-day", days[0]!);
      await expect(page.locator("[data-day][data-today]")).toHaveAttribute("data-day", period.today);
      const highlighted = page.locator("[data-day].bg-brand-soft");
      expect(await highlighted.evaluateAll(cells => cells.map(cell => cell.getAttribute("data-day")))).toEqual(days);
      await page.keyboard.press("Escape");
      await page.getByTestId("button-next-period").click();
      await expect.poll(() => starts.at(-1)).toBe(period.next);
      await page.getByTestId("button-prev-period").click();
      await expect(picker).toHaveText(period.title);
      // Entries can come from cache when we return to this period.
      await expect.poll(() => lunches.at(-1)).toBe(days[0] + "/" + days[13]);
      if (period.start === yearEnd.start) {
        await picker.click();
        // A Sunday at local midnight can still be Saturday in New York.
        await page.locator('[data-day="2026-12-06"] button').click();
        await expect(picker).toHaveText("Sun, Dec 6 — Sat, Dec 19");
        await expect.poll(() => starts.at(-1)).toBe("2026-12-06T05:00:00.000Z");
      }
    });
  });
}

test.describe("Reports outside Eastern time", () => {
  test.use({ timezoneId: "UTC" });
  test("one warning for a lunch between shifts, Eastern row times and local edits", async ({ page }) => {
    const user = { id: "worker", username: "tech", displayName: "Terry Tech", role: "technician", isActive: true };
    const entries = [
      ["first", "2026-12-21T14:00:00.000Z", "2026-12-21T17:00:00.000Z"],
      ["second", "2026-12-21T17:30:00.000Z", "2026-12-21T22:00:00.000Z"],
      ["late", "2026-12-22T01:00:00.000Z", "2026-12-22T02:00:00.000Z"],
    ].map(([id, clockInTime, clockOutTime]) => ({
      id, user, userId: user.id, clockInTime, clockOutTime, breakMinutes: 0, locationType: "warehouse",
      address: "123 Test St", project: null, projectId: null, notes: null,
    }));
    const lunch = { workerId: user.id, date: "2026-12-21", start: "12:00", minutes: 20, version: 1 };
    let edit: Record<string, unknown> | undefined;
    await page.route("**/api/timeclock/admin/time-entries**", route => {
      if (route.request().method() === "GET") return route.fulfill({ json: entries });
      expect(route.request().method()).toBe("PUT");
      expect(new URL(route.request().url()).pathname).toBe("/api/timeclock/admin/time-entries/first");
      edit = route.request().postDataJSON();
      return route.fulfill({ json: Object.assign(entries[0]!, edit) });
    });
    await page.route("**/api/timeclock/paid-lunch?*", route =>
      route.fulfill({ json: [{ ...lunch, lunchNeedsReview: !edit }] }));
    await openReports(page, yearEnd.now);
    const day = page.getByTestId(/^button-toggle-day-/);
    await expect(day).toHaveCount(1);
    await expect(day).toContainText("Monday, Dec 21");
    await expect(page.getByTestId("section-week-0")).toContainText("· ET");
    const download = page.waitForEvent("download");
    await page.getByTestId("button-export-csv").click();
    const csv = await download;
    expect(csv.suggestedFilename()).toBe("time-report-Sun, Dec 20.csv");
    expect(await readFile(await csv.path(), "utf8")).toContain('"Mon, Dec 21","8:00 PM","9:00 PM"');
    await day.click();
    const first = page.getByTestId(/^(card|row)-report-entry-first$/).filter({ visible: true });
    await expect(first).toContainText("9:00 AM");
    await expect(first).toContainText("Check lunch · 12:00 PM · 20 min");
    await expect(page.getByText(/Check lunch/).filter({ visible: true })).toHaveCount(1);
    await first.getByRole("button", { name: /Clock-in details at 9:00 AM/ }).click();
    await expect(page.getByRole("dialog")).toContainText("Eastern time");
    await page.keyboard.press("Escape");
    await first.getByTestId(/^button-edit-entry-/).click();
    await expect(page.getByRole("dialog")).toContainText("Editing in local time");
    await expect(page.getByTestId("input-edit-clock-in-time")).toHaveValue("14:00");
    await page.getByTestId("input-edit-clock-out-time").fill("17:30");
    await page.getByTestId("button-edit-save").click();
    await expect(first).toContainText("Paid lunch · 12:00 PM · 20 min");
    await expect(page.getByText(/Check lunch/)).toHaveCount(0);
    expect(edit).toMatchObject({ clockInTime: "2026-12-21T14:00:00.000Z", clockOutTime: "2026-12-21T17:30:00.000Z", breakMinutes: 0 });
  });
});

test.describe("Precise corrections", () => {
  test.use({ timezoneId: "America/New_York" });

  test("editing notes preserves both exact punches in the repeated hour and protects the viewed version", async ({ page }) => {
    const entry = {
      id: "fall", userId: "worker", user: { id: "worker", displayName: "Robin Tech", role: "technician", isActive: true },
      clockInTime: "2027-11-07T06:15:52.125Z", clockOutTime: "2027-11-07T07:01:01.300Z",
      breakMinutes: 0, locationType: "warehouse", projectId: null, project: null, notes: null,
      reportVersion: "a".repeat(64),
    };
    let edit: Record<string, unknown> | undefined;
    let remove: Record<string, unknown> | undefined;
    await page.route("**/api/timeclock/admin/time-entries**", route => {
      if (route.request().method() === "GET") return route.fulfill({ json: [entry] });
      edit = route.request().postDataJSON();
      return route.fulfill({ status: 409, json: { message: "Time entry changed" } });
    });
    await page.route("**/api/timeclock/time-entries/fall", route => {
      remove = route.request().postDataJSON();
      return route.fulfill({ status: 409, json: { message: "Time entry changed" } });
    });
    await page.route("**/api/timeclock/paid-lunch?*", route => route.fulfill({ json: [] }));
    await openReports(page, "2027-11-09T17:00:00Z");
    await page.getByTestId(/^button-toggle-day-/).click();
    const row = page.getByTestId(/^(card|row)-report-entry-fall$/).filter({ visible: true });
    await row.getByTestId(/^button-edit-entry-/).click();
    await expect(page.getByTestId("input-edit-clock-in-time")).toHaveValue("01:15");
    await page.getByTestId("input-edit-notes").fill("Corrected note only");
    await page.getByTestId("input-edit-clock-in-date").fill("2027-03-14");
    await page.getByTestId("input-edit-clock-in-time").fill("02:20");
    await page.getByTestId("button-edit-save").click();
    await expect(page.getByTestId("edit-entry-error")).toContainText("valid clock-in");
    expect(edit).toBeUndefined();
    await page.getByTestId("input-edit-clock-in-date").fill("2027-11-07");
    await page.getByTestId("input-edit-clock-in-time").fill("01:15");
    await page.context().setOffline(true);
    await page.getByTestId("button-edit-save").click();
    await expect(page.getByTestId("edit-entry-error")).toContainText("Nothing sent");
    await page.context().setOffline(false);
    expect(edit).toBeUndefined();
    await page.getByTestId("button-edit-save").click();
    await expect(page.getByTestId("edit-entry-error")).toBeVisible();
    expect(edit).toMatchObject({
      clockInTime: entry.clockInTime, clockOutTime: entry.clockOutTime,
      notes: "Corrected note only", reportVersion: entry.reportVersion,
    });
    await expect(page.getByTestId("edit-entry-error")).toContainText("Reopen");
    await page.getByTestId("button-edit-delete").click();
    await page.context().setOffline(true);
    await page.getByTestId("button-delete-confirm").click();
    await expect(page.getByTestId("delete-entry-error")).toContainText("Nothing sent");
    await page.context().setOffline(false);
    expect(remove).toBeUndefined();
    await page.getByTestId("button-delete-confirm").click();
    await expect(page.getByTestId("delete-entry-error")).toContainText("Reopen");
    expect(remove).toEqual({ reportVersion: entry.reportVersion });
  });
});
