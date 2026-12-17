import { test, expect } from "@playwright/test";
import { login } from "../login";
import { getPayrollDateKey } from "../../../shared/timeclock/payroll-period";

test.use({ timezoneId: "America/New_York" });

test("a technician checks in sick and the admin sees an all-day absence without Google", async ({ page, browser }) => {
  await login(page, "tech@e2e.test");
  const tech = await (await page.request.get("/api/timeclock/auth/me")).json();
  const admin = await browser.newPage({ baseURL: new URL(page.url()).origin });
  try {
    await login(admin, "admin@e2e.test");
    const today = getPayrollDateKey(new Date());
    const year = Number(today.slice(0, 4));
    const allowance = await admin.request.put("/api/timeclock/pto/allowances", {
      data: { year, userId: tech.id, leaveType: "sick", hours: 16 },
    });
    expect(allowance.ok()).toBeTruthy();
    await page.goto("/timeclock");
    await page.getByTestId("button-location-leave").click();
    await page.getByTestId("button-sick-today").click();
    const recorded = page.waitForResponse(response => response.url().endsWith("/api/timeclock/leave/requests"));
    await page.getByTestId("button-confirm-sick").click();
    const entry = await (await recorded).json();
    expect(entry).toMatchObject({ userId: tech.id, date: today, status: "approved", minutes: 480, leaveType: "sick" });
    await expect(page.getByTestId("balance-sick")).toContainText("1 day left");
    await page.goto("/timeclock/timesheet");
    await expect(page.getByTestId(`paid-leave-${today}`).filter({ visible: true })).toContainText("Sick leave · 8 paid hours");

    await admin.goto("/timeclock");
    const nav = admin.getByTestId("nav-calendar");
    await expect(admin.getByTestId("nav-reports")).toBeVisible();
    if (!await nav.isVisible()) await admin.getByTestId("button-user-menu").click();
    await nav.click();
    await expect(admin.getByTestId("text-calendar-not-connected")).toBeVisible();
    const event = admin.getByText("Sick day · Terry Tech").filter({ visible: true });
    await expect(event).toBeVisible();
    await event.click();
    await expect(admin.getByTestId(`daily-event-leave-${entry.id}`)).toContainText("All day");
    // Restore the day so the other device project can exercise the same workflow.
    const cancelled = await admin.request.patch(`/api/timeclock/pto/${entry.id}`, { data: { status: "cancelled" } });
    expect(cancelled.ok()).toBeTruthy();
    await admin.reload();
    await expect(admin.getByTestId("card-calendar")).toBeVisible();
    await expect(event).toHaveCount(0);
  } finally {
    await admin.close();
  }
});
