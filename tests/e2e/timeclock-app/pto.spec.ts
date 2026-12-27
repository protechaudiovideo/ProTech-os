// Ported from the Replit app's own Playwright test (pto.spec.ts). The app's API is answered by the test (as in the
// app's version); ProTech OS serves the page at /timeclock and the app's API under /api/timeclock, so routes and
// paths gain that prefix and the test signs in to ProTech OS first. Desktop project only (the tests set their
// own phone or desktop sizes).
import { signInForAppTest } from "./sign-in";
import { test, expect, type Page } from "@playwright/test";

test.beforeEach(signInForAppTest);
// The app ran this file at 320 x 850 (client/src/tests/pto.playwright.config.ts).
test.use({ viewport: { width: 320, height: 850 } });

async function mockLeave(page: Page, role: string, options: { failGet?: boolean; activeShift?: boolean; employmentType?: string; failSickPost?: boolean; fractionalHistory?: boolean } = {}) {
  const year = 2026;
  await page.clock.setFixedTime(new Date("2026-09-10T14:00:00Z"));
  const balance = { userId: "employee", displayName: "Morgan Field", allowedMinutes: 2400, approvedMinutes: 480, pendingMinutes: 480, remainingMinutes: 1440 };
  const sick = { ...balance, allowedMinutes: 1920, approvedMinutes: 120, pendingMinutes: 0, remainingMinutes: 1800 };
  const employees = [
    { id: "employee", role: "technician", username: "morgan", displayName: "Morgan Field", isActive: true, employmentType: "employee" },
    { id: "other", role: "technician", username: "avery", displayName: "Avery Reed", isActive: true, employmentType: "employee" },
    { id: "vendor", role: null, username: null, displayName: "Cedar Contracting", isActive: true, employmentType: "subcontractor" },
    { id: "archived", role: "technician", username: "riley", displayName: "Riley Webb", isActive: false, employmentType: "employee" },
  ];
  const requests: Array<Record<string, unknown>> = [
    ...(role === "admin" ? [{ id: "archived-request", userId: "archived", leaveType: "pto", date: `${year}-10-02`, minutes: 480, status: "pending" }] : []),
    { id: "pending-request", userId: "employee", leaveType: "pto", date: `${year}-10-03`, minutes: 480, notes: "Family appointment", status: "pending", reviewNote: null, createdAt: `${year}-09-01T12:00:00Z` },
    { id: "sick-record", userId: "employee", leaveType: "sick", date: `${year}-09-02`, minutes: 120, notes: "Recorded sick leave", status: "approved", reviewNote: null, sourceEventId: "event-1", createdAt: `${year}-09-01T12:00:00Z` },
  ];
  if (options.fractionalHistory) {
    balance.approvedMinutes = 15;
    balance.pendingMinutes = 1;
    balance.remainingMinutes = balance.allowedMinutes - 16;
    requests.push({ id: "fractional-record", userId: "employee", leaveType: "pto", date: `${year}-10-01`, minutes: 15, notes: null, status: "approved", reviewNote: null, createdAt: `${year}-09-01T12:00:00Z` });
    requests.push({ id: "minute-record", userId: "employee", leaveType: "pto", date: `${year}-09-30`, minutes: 1, notes: null, status: "approved", reviewNote: null, createdAt: `${year}-09-01T12:00:00Z` });
  }
  let failPost = true;
  let failSickPost = options.failSickPost;
  let failGet = options.failGet;
  let rejectCancel = false;
  const writes: { method: string; body: Record<string, unknown> }[] = [];
  const workWrites: { path: string; body: Record<string, unknown> }[] = [];
  await page.route("**/api/timeclock/**", async route => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace(/^\/api\/timeclock\//, "/api/");
    let data: unknown = [];
    if (path.startsWith("/api/time-entries/") && request.method() === "POST") {
      workWrites.push({ path, body: request.postDataJSON() });
    }
    if (path === "/api/auth/me") data = { id: role === "admin" ? "admin" : "employee", role, username: "Morgan", displayName: "Morgan Field", employmentType: options.employmentType ?? "employee" };
    if (path === "/api/admin/users") data = employees;
    if (path === "/api/time-entries/active") data = options.activeShift ? {
      id: "shift", userId: "employee", clockInTime: new Date().toISOString(), clockOutTime: null, locationType: "warehouse", breakMinutes: 0,
    } : null;
    if (path === "/api/calendar/status") data = { connected: false };
    if (path === "/api/pto" && request.method() === "GET") {
      if (failGet) return route.fulfill({ status: 503, json: { message: "Leave balances are temporarily unavailable." } });
      expect(url.searchParams.has("year")).toBeTruthy();
      const requested = Number(url.searchParams.get("year"));
      data = { year: requested, balances: [balance], sickBalances: [sick], requests: requests.filter(r => String(r.date).startsWith(String(requested))) };
    }
    if (path === "/api/leave/requests" && request.method() === "POST") {
      const body = request.postDataJSON();
      writes.push({ method: "POST", body });
      if (failSickPost) {
        failSickPost = false;
        return route.fulfill({ status: 400, json: { message: "Not enough sick leave remaining." } });
      }
      const target = body.leaveType === "sick" ? sick : balance;
      for (const date of body.dates ?? [body.date]) {
        const approved = body.leaveType === "sick";
        if (approved) target.approvedMinutes += body.hours * 60;
        else target.pendingMinutes += body.hours * 60;
        target.remainingMinutes -= body.hours * 60;
        requests.push({ id: `new-${date}`, ...body, date, userId: "employee", minutes: body.hours * 60,
          status: approved ? "approved" : "pending", reviewNote: null, createdAt: `${year}-09-10T14:00:00Z` });
      }
      return route.fulfill({ status: 200, json: requests.at(-1) });
    }
    if (path === "/api/leave" && request.method() === "POST") {
      const body = request.postDataJSON();
      writes.push({ method: "POST", body });
      if (failPost) {
        failPost = false;
        return route.fulfill({ status: 400, json: { message: "This date is already covered by a paid paycheck." } });
      }
      const target = body.leaveType === "sick" ? sick : balance;
      target.approvedMinutes += body.hours * 60;
      target.remainingMinutes -= body.hours * 60;
      requests.push({ id: "new-record", ...body, minutes: body.hours * 60, status: "approved", createdAt: `${year}-09-01T12:00:00Z` });
      return route.fulfill({ json: requests.at(-1) });
    }
    if (path === "/api/pto/pending-request" || path === "/api/pto/sick-record") {
      const body = request.postDataJSON();
      writes.push({ method: "PATCH", body });
      if (rejectCancel) return route.fulfill({ status: 400, json: { message: "Already-paid leave cannot be cancelled." } });
      const record = requests.find(r => path.endsWith(String(r.id)))!;
      record.status = body.status;
      record.reviewNote = body.reviewNote;
      if (record.leaveType === "sick") {
        sick.approvedMinutes = 0; sick.remainingMinutes = sick.allowedMinutes;
      } else {
        balance.pendingMinutes = 0; balance.remainingMinutes += 480;
      }
      return route.fulfill({ json: record });
    }
    if (path === "/api/pto/allowances") {
      const body = request.postDataJSON();
      writes.push({ method: "PUT", body });
      const target = body.leaveType === "sick" ? sick : balance;
      target.allowedMinutes = body.hours * 60;
      target.remainingMinutes = target.allowedMinutes - target.approvedMinutes - target.pendingMinutes;
      return route.fulfill({ json: target });
    }
    return route.fulfill({ json: data });
  });
  return { year, writes, workWrites, allowGet: () => { failGet = false; }, rejectCancellation: () => { rejectCancel = true; } };
}

for (const role of ["technician", "manager"]) {
  test(`${role} sees current balances, upcoming leave and history without a year picker`, async ({ page }) => {
    const { writes } = await mockLeave(page, role);
    await page.goto("/timeclock/");
    await expect(page.getByTestId("card-pto")).toHaveCount(0);
    await page.getByTestId("button-location-leave").click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText("2026 balances");
    await expect(dialog.getByTestId("balance-pto")).toContainText("3 days left");
    await expect(dialog).toContainText("3.75 days left");
    await expect(dialog).toContainText("8 paid hours per day");
    await expect(dialog.getByTestId("pto-request-sick-record")).toContainText("0.25 days");
    await expect(dialog.getByTestId("pto-request-pending-request")).toContainText("1 day");
    await expect(dialog.getByTestId("button-request-pto")).toHaveCount(role === "technician" ? 1 : 0);
    await expect(dialog.getByTestId("button-sick-today")).toHaveCount(role === "technician" ? 1 : 0);
    await expect(dialog.locator("input,textarea,select")).toHaveCount(0);
    expect(await dialog.evaluate(el => el.scrollWidth > el.clientWidth + 1)).toBeFalsy();
    expect(writes).toEqual([]);
  });
}

test("PTO allows selected full workdays from day 14 and reserves them together", async ({ page }) => {
  const { writes, workWrites } = await mockLeave(page, "technician");
  await page.goto("/timeclock");
  await page.getByTestId("other-start").click();
  await page.getByTestId("button-location-warehouse").click();
  await page.getByTestId("button-location-leave").click();
  await page.getByTestId("button-request-pto").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("Please talk to Ben");
  await expect(dialog).toContainText("14 days");
  await expect(dialog.locator("input[type=number],select")).toHaveCount(0);
  const day = (date: string) => dialog.locator(`[data-day="${date}"] button`);
  await expect(day("2026-09-23")).toBeDisabled();
  await expect(page.getByTestId("button-submit-leave")).toBeDisabled();
  await day("2026-09-24").click();
  await day("2026-09-28").click();
  await day("2026-09-29").click();
  await expect(day("2026-09-30")).toBeDisabled();
  await dialog.getByRole("button", { name: "Remove Sep 29, 2026" }).click();
  await expect(day("2026-09-30")).toBeEnabled();
  expect(await dialog.evaluate(el => el.scrollWidth > el.clientWidth + 1)).toBeFalsy();
  await page.getByTestId("input-request-leave-notes").fill("Travel");
  await page.getByTestId("button-submit-leave").click();
  await expect(dialog.getByRole("status")).toContainText("sent for review");
  expect(writes).toEqual([{ method: "POST", body: { leaveType: "pto", dates: ["2026-09-24", "2026-09-28"], hours: 8, notes: "Travel" } }]);
  expect(workWrites).toEqual([]);
  await expect(dialog.getByTestId("balance-pto")).toContainText("1 day left");
  await expect(dialog.getByTestId("pto-request-new-2026-09-24")).toContainText("pending");
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(page.getByTestId("button-location-warehouse")).toHaveAttribute("aria-pressed", "true");
});

test("sick check-in is today only, retryable, and shows on the timesheet without touching a shift", async ({ page }) => {
  const { writes, workWrites } = await mockLeave(page, "technician", { failSickPost: true, activeShift: true });
  await page.goto("/timeclock");
  await expect(page.getByTestId("card-clock-out")).toBeVisible();
  await page.getByTestId("button-location-leave").click();
  await page.getByTestId("button-sick-today").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.locator("input,textarea,select")).toHaveCount(0);
  await expect(dialog).toContainText("8 paid hours");
  expect(writes).toEqual([]);
  await page.getByTestId("button-confirm-sick").click();
  await expect(dialog.getByRole("alert")).toHaveText("Not enough sick leave remaining.");
  await page.getByTestId("button-confirm-sick").click();
  await expect(dialog.getByRole("status")).toContainText("Sick day recorded");
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual({ method: "POST", body: { leaveType: "sick", date: "2026-09-10", hours: 8 } });
  await expect(page.getByTestId("button-sick-today")).toBeDisabled();
  await expect(page.getByTestId("pto-request-new-2026-09-10")).toContainText("approved");
  await expect(dialog).toContainText("2.75 days left");
  expect(workWrites).toEqual([]);
  await page.goto("/timeclock/timesheet");
  await expect(page.getByTestId("card-timesheet-mobile")).toContainText("Sick leave · 8 paid hours");
  await expect(page.getByTestId("stat-work-hours")).toContainText("0 min");
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(page.getByTestId("card-timesheet-desktop")).toContainText("Sick leave · 8 paid hours");
});

test("subcontractors never see sick day requests even with a technician role", async ({ page }) => {
  const { writes } = await mockLeave(page, "technician", { employmentType: "subcontractor" });
  await page.goto("/timeclock");
  await expect(page.getByTestId("card-pto")).toHaveCount(0);
  await page.getByTestId("button-location-leave").click();
  await expect(page.getByTestId("button-request-pto")).toHaveCount(0);
  await expect(page.getByTestId("button-sick-today")).toHaveCount(0);
  await expect(page.getByRole("dialog").locator("input,textarea")).toHaveCount(0);
  expect(writes).toEqual([]);
});

test("balance errors can retry without presenting zero days", async ({ page }) => {
  const mock = await mockLeave(page, "technician", { failGet: true });
  await page.goto("/timeclock");
  await page.getByTestId("button-location-leave").click();
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText("temporarily unavailable", { timeout: 30000 });
  await expect(page.getByTestId("balance-pto")).toHaveCount(0);
  mock.allowGet();
  await page.getByRole("button", { name: "Retry leave history" }).click();
  await expect(page.getByRole("dialog")).toContainText("3 days left");
});

test("legacy fractional balances and history retain minute precision in days", async ({ page }) => {
  await mockLeave(page, "technician", { fractionalHistory: true });
  await page.goto("/timeclock");
  await page.getByTestId("button-location-leave").click();
  const dialog = page.getByRole("dialog");
  const balances = dialog.getByTestId("balance-pto");
  await expect(balances).toContainText("5 days");
  await expect(balances).toContainText("0.00208 days");
  await expect(balances).toContainText("4.96667 days");
  await expect(dialog.getByTestId("pto-request-fractional-record")).toContainText("0.03125 days");
  await expect(dialog.getByTestId("pto-request-minute-record")).toContainText("0.00208 days");
  await expect(dialog).not.toContainText("hrs");
});

test("settings summarizes pending leave and offers actions for active employees only", async ({ page }) => {
  const { writes } = await mockLeave(page, "admin");
  await page.goto("/timeclock/settings");
  const card = page.getByTestId("card-admin-pto");
  const toggle = card.getByTestId("toggle-paid-leave");
  await expect(toggle).toHaveAttribute("aria-expanded", "false");
  await expect(toggle).toContainText("1 pending");
  await expect(card.getByRole("table")).toHaveCount(0);
  await toggle.click();
  await expect(card.getByRole("rowheader")).toHaveCount(2);
  await expect(card.getByTestId("button-pto-allowance-employee")).toHaveText("3/5");
  await expect(card.getByTestId("button-sick-allowance-employee")).toHaveText("3.75/4");
  await expect(card.getByTestId("button-pto-allowance-employee").locator("svg")).toHaveCSS("width", "12px");
  await expect(card.getByTestId("button-approve-pto-archived-request")).toHaveCount(0);
  await card.getByRole("button", { name: "History & corrections" }).click();
  await expect(card).not.toContainText("Riley Webb");
  await expect(card.getByTestId(/archived/)).toHaveCount(0);
  expect(await card.evaluate(el => el.scrollWidth > el.clientWidth + 1)).toBeFalsy();
  await toggle.click();
  await expect(card.getByRole("table")).toHaveCount(0);
  expect(writes).toEqual([]);
});

test("admin sets separate allowances and reviews legacy pending requests", async ({ page }) => {
  const { year, writes } = await mockLeave(page, "admin");
  await page.goto("/timeclock");
  await page.getByTestId("button-location-leave").click();
  await page.getByRole("link", { name: "Manage team leave in Settings" }).click();
  await page.getByTestId("button-pto-allowance-employee").click();
  await expect(page.getByTestId("select-pto-year")).toHaveCount(0);
  await page.getByTestId("input-pto-allowance").fill("6.5");
  await expect(page.getByTestId("button-save-pto-allowance")).toBeDisabled();
  await page.getByTestId("input-pto-allowance").fill("6");
  await page.getByTestId("checkbox-pto-next-year").click();
  await page.getByTestId("button-save-pto-allowance").click();
  await expect(page.getByRole("dialog")).not.toBeVisible();
  expect(writes).toContainEqual({ method: "PUT", body: { userId: "employee", year, hours: 48, alsoSetNextYear: true, leaveType: "pto" } });
  await page.getByTestId("button-sick-allowance-employee").click();
  await page.getByTestId("input-pto-allowance").fill("5");
  await page.getByTestId("button-save-pto-allowance").click();
  await expect(page.getByRole("dialog")).not.toBeVisible();
  expect(writes).toContainEqual({ method: "PUT", body: { userId: "employee", year, hours: 40, leaveType: "sick" } });
  await expect(page.getByTestId("card-admin-pto")).not.toContainText("Cedar Contracting");
  await expect(page.getByTestId("card-admin-pto")).not.toContainText("Riley Webb");
  await page.getByTestId("button-reject-pto-pending-request").click();
  await page.getByTestId("input-pto-review-note").fill("Please choose another date");
  await page.getByTestId("button-confirm-pto-review").click();
  await expect(page.getByRole("dialog")).not.toBeVisible();
  expect(writes).toContainEqual({ method: "PATCH", body: { status: "rejected", reviewNote: "Please choose another date" } });
  await page.getByRole("button", { name: "History & corrections" }).click();
  await expect(page.getByTestId("admin-pto-request-pending-request")).toContainText("Please choose another date");
});

test("scoped employee leave records one full sick day; failed save preserves inputs", async ({ page }) => {
  const { year, writes } = await mockLeave(page, "admin");
  await page.goto("/timeclock/admin/users");
  await expect(page.getByTestId("button-user-leave-mobile-vendor")).toHaveCount(0);
  await page.getByTestId("button-user-leave-mobile-employee").click();
  const management = page.getByTestId("card-admin-pto");
  await expect(management).toContainText("Morgan Field");
  await expect(management.getByTestId("button-pto-allowance-employee")).toHaveAccessibleName(/3 days left of 5 days/);
  await expect(management.getByTestId("button-sick-allowance-employee")).toHaveAccessibleName(/3.75 days left of 4 days/);
  await expect(management).not.toContainText("Avery Reed");
  await management.getByTestId("button-record-leave-employee").click();
  await expect(page.getByTestId("input-leave-hours")).toHaveCount(0);
  await page.getByTestId("select-leave-type").selectOption("sick");
  await page.getByTestId("input-leave-date").fill(`${year}-09-04`);
  await page.getByTestId("input-leave-notes").fill("Medical appointment");
  await page.getByTestId("button-save-leave").click();
  const recordDialog = page.getByRole("dialog", { name: "Record paid leave", exact: true });
  await expect(recordDialog.getByRole("alert")).toHaveText("This date is already covered by a paid paycheck.");
  await expect(page.getByTestId("input-leave-notes")).toHaveValue("Medical appointment");
  expect(writes).toContainEqual({ method: "POST", body: { userId: "employee", leaveType: "sick", date: `${year}-09-04`, hours: 8, notes: "Medical appointment" } });
  await page.getByTestId("button-save-leave").click();
  await expect(recordDialog).not.toBeVisible();
  await expect(page.getByTestId("admin-pto-request-new-record")).toContainText("1 day");
});

test("admin cancels an approved sick record with confirmation and balance refresh", async ({ page }) => {
  const { writes } = await mockLeave(page, "admin");
  await page.goto("/timeclock/settings?section=leave");
  await page.getByRole("button", { name: "History & corrections" }).click();
  await page.getByTestId("button-cancel-pto-sick-record").click();
  await expect(page.getByRole("dialog")).toContainText("Already-paid leave cannot be cancelled");
  await page.getByTestId("input-pto-review-note").fill("Duplicate calendar entry");
  await page.getByTestId("button-confirm-pto-review").click();
  await expect(page.getByRole("dialog")).not.toBeVisible();
  expect(writes).toContainEqual({ method: "PATCH", body: { status: "cancelled", reviewNote: "Duplicate calendar entry" } });
  await expect(page.getByTestId("admin-pto-request-sick-record")).toContainText("cancelled");
  await expect(page.getByTestId("button-cancel-pto-sick-record")).toHaveCount(0);
});

test("paid cancellation errors stay visible and preserve the review note", async ({ page }) => {
  const mock = await mockLeave(page, "admin");
  mock.rejectCancellation();
  await page.goto("/timeclock/settings?section=leave");
  await page.getByRole("button", { name: "History & corrections" }).click();
  await page.getByTestId("button-cancel-pto-sick-record").click();
  await page.getByTestId("input-pto-review-note").fill("Correction");
  await page.getByTestId("button-confirm-pto-review").click();
  await expect(page.getByRole("dialog").getByRole("alert")).toHaveText("Already-paid leave cannot be cancelled.");
  await expect(page.getByTestId("input-pto-review-note")).toHaveValue("Correction");
});

for (const action of [
  { button: "approve", status: "approved" },
  { button: "cancel", status: "cancelled" },
]) {
  test(`admin can ${action.button} a legacy pending request`, async ({ page }) => {
    const { writes } = await mockLeave(page, "admin");
    await page.goto("/timeclock/settings?section=leave");
    await page.getByTestId(`button-${action.button}-pto-pending-request`).click();
    await page.getByTestId("button-confirm-pto-review").click();
    await expect(page.getByRole("dialog")).not.toBeVisible();
    expect(writes).toContainEqual({ method: "PATCH", body: { status: action.status } });
    await expect(page.getByTestId("button-approve-pto-pending-request")).toHaveCount(0);
  });
}

test("desktop Users exposes scoped employee leave, never subcontractor leave", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await mockLeave(page, "admin");
  await page.goto("/timeclock/admin/users");
  await expect(page.getByTestId("button-user-leave-vendor")).toHaveCount(0);
  await page.getByTestId("button-user-leave-employee").click();
  await expect(page.getByTestId("card-admin-pto")).toContainText("Morgan Field");
  await expect(page.getByTestId("card-admin-pto")).not.toContainText("Avery Reed");
});
