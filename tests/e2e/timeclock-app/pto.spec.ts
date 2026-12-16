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
  const year = Number(new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", year: "numeric" }).format(new Date()));
  const balance = { userId: "employee", displayName: "Morgan Field", allowedMinutes: 2400, approvedMinutes: 480, pendingMinutes: 240, remainingMinutes: 1680 };
  const sick = { ...balance, allowedMinutes: 1920, approvedMinutes: 120, pendingMinutes: 0, remainingMinutes: 1800 };
  const employees = [
    { id: "employee", role: "technician", username: "morgan", displayName: "Morgan Field", isActive: true, employmentType: "employee" },
    { id: "other", role: "technician", username: "avery", displayName: "Avery Reed", isActive: true, employmentType: "employee" },
    { id: "vendor", role: null, username: null, displayName: "Cedar Contracting", isActive: true, employmentType: "subcontractor" },
    { id: "archived", role: "technician", username: "riley", displayName: "Riley Webb", isActive: false, employmentType: "employee" },
  ];
  const requests: Array<Record<string, unknown>> = [
    { id: "pending-request", userId: "employee", leaveType: "pto", date: `${year}-10-03`, minutes: 240, notes: "Family appointment", status: "pending", reviewNote: null, createdAt: `${year}-09-01T12:00:00Z` },
    { id: "sick-record", userId: "employee", leaveType: "sick", date: `${year}-10-02`, minutes: 120, notes: "Recorded sick leave", status: "approved", reviewNote: null, sourceEventId: "event-1", createdAt: `${year}-09-01T12:00:00Z` },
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
      data = { year: Number(url.searchParams.get("year")), balances: [balance], sickBalances: [sick], requests };
    }
    if (path === "/api/leave/requests" && request.method() === "POST") {
      const body = request.postDataJSON();
      writes.push({ method: "POST", body });
      if (failSickPost) {
        failSickPost = false;
        return route.fulfill({ status: 400, json: { message: "Not enough sick leave remaining." } });
      }
      const target = body.leaveType === "sick" ? sick : balance;
      target.pendingMinutes += body.hours * 60;
      target.remainingMinutes -= body.hours * 60;
      const record = { id: `new-${body.leaveType}-request`, ...body, userId: "employee", minutes: body.hours * 60, status: "pending", reviewNote: null, createdAt: `${year}-09-01T12:00:00Z` };
      requests.push(record);
      return route.fulfill({ status: 201, json: record });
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
        balance.pendingMinutes = 0; balance.remainingMinutes += 240;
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
  test(`${role} sees balances and read-only history inside the popup, never a home card`, async ({ page }) => {
    const { year, writes } = await mockLeave(page, role);
    await page.goto("/timeclock/", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("card-pto")).toHaveCount(0);
    await page.getByTestId("button-location-leave").click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).not.toContainText("hrs");
    await expect(dialog).toContainText("3.5 days");
    await expect(dialog).toContainText("3.75 days");
    await expect(dialog).toContainText("Sick leave");
    await expect(dialog).toContainText("1 day = 8 paid hours");
    await expect(dialog.getByTestId("pto-request-sick-record")).toContainText("0.25 days");
    await expect(dialog.getByTestId("pto-request-pending-request")).toContainText("0.5 days");
    await expect(dialog.getByRole("button", { name: /record|approve|set allowance/i })).toHaveCount(0);
    await expect(dialog.getByTestId("button-submit-leave")).toHaveCount(role === "technician" ? 1 : 0);
    if (role === "manager") await expect(dialog.locator("input,textarea")).toHaveCount(0);
    const overflow = await dialog.evaluate(el => {
      const box = el.getBoundingClientRect();
      return box.left < 0 || box.right > innerWidth || el.scrollWidth > el.clientWidth + 1;
    });
    expect(overflow).toBeFalsy();
    const loaded = page.waitForRequest(request => new URL(request.url()).searchParams.get("year") === String(year - 1));
    await page.getByTestId("select-pto-year").selectOption(String(year - 1));
    await loaded;
    expect(writes).toEqual([]);
  });
}

for (const leaveType of ["pto", "sick"]) {
for (const days of [1, 0.5]) {
test(`technician requests ${days} ${leaveType} day without clocking in or editing balances`, async ({ page }) => {
  const { year, writes, workWrites } = await mockLeave(page, "technician");
  await page.goto("/timeclock");
  await page.getByTestId("button-location-warehouse").click();
  await page.getByTestId("button-location-leave").click();
  const dialog = page.getByRole("dialog", { name: "PTO / Sick", exact: true });
  await expect(dialog).toContainText("Pending requests reserve");
  await expect(dialog).toContainText("paid only once approved");
  await page.getByTestId("select-request-leave-type").selectOption(leaveType);
  await expect(dialog.getByLabel("Days", { exact: true })).toHaveValue("");
  await expect(page.getByTestId("input-request-leave-days")).toHaveAttribute("step", "0.25");
  await expect(page.getByTestId("input-request-leave-days")).toHaveAttribute("min", "0.25");
  await expect(page.getByTestId("input-request-leave-days")).toHaveAttribute("max", "1");
  await expect(dialog).toContainText("Submit a separate request for each date.");
  await expect(dialog).toContainText("0.5 day = 4 paid hours");
  await page.getByTestId("input-request-leave-date").fill(`${year}-10-04`);
  await page.getByTestId("input-request-leave-days").fill(String(days));
  await page.getByTestId("input-request-leave-notes").fill("Medical appointment");
  await page.getByTestId("button-submit-leave").click();
  await expect(dialog.getByRole("status")).toContainText("Awaiting admin approval");
  expect(writes).toEqual([{ method: "POST", body: { leaveType, date: `${year}-10-04`, hours: days * 8, notes: "Medical appointment" } }]);
  expect(workWrites).toEqual([]);
  await expect(dialog).toContainText(`${(leaveType === "sick" ? 3.75 : 3.5) - days} days`);
  await expect(page.getByTestId(`pto-request-new-${leaveType}-request`)).toContainText(leaveType === "sick" ? "Sick leave" : "PTO");
  await expect(page.getByTestId(`pto-request-new-${leaveType}-request`)).toContainText(`${days} days`);
  await expect(page.getByTestId(`pto-request-new-${leaveType}-request`)).toContainText("pending");
  await expect(dialog.getByRole("button", { name: /approve|set allowance/i })).toHaveCount(0);
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await expect(page.getByTestId("button-location-warehouse")).toHaveAttribute("aria-pressed", "true");
  await page.getByTestId("button-clock-in").click();
  await expect.poll(() => workWrites.length).toBe(1);
  expect(workWrites[0].path).toBe("/api/time-entries/clock-in");
  expect(workWrites[0].body.locationType).toBe("warehouse");
});
}
}

test("sick request errors preserve date, days and notes for retry", async ({ page }) => {
  const { year, writes } = await mockLeave(page, "technician", { failSickPost: true });
  await page.goto("/timeclock");
  await page.getByTestId("button-location-leave").click();
  await page.getByTestId("select-request-leave-type").selectOption("sick");
  await page.getByTestId("input-request-leave-date").fill(`${year}-10-04`);
  await page.getByTestId("input-request-leave-days").fill("0.75");
  await page.getByTestId("input-request-leave-notes").fill("Follow-up appointment");
  await page.getByTestId("button-submit-leave").click();
  const dialog = page.getByRole("dialog", { name: "PTO / Sick", exact: true });
  await expect(dialog.getByRole("alert")).toHaveText("Not enough sick leave remaining.");
  await expect(page.getByTestId("input-request-leave-date")).toHaveValue(`${year}-10-04`);
  await expect(page.getByTestId("input-request-leave-days")).toHaveValue("0.75");
  await expect(page.getByTestId("input-request-leave-notes")).toHaveValue("Follow-up appointment");
  await page.getByTestId("button-submit-leave").click();
  await expect(dialog.getByRole("status")).toContainText("Awaiting admin approval");
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual(writes[0]);
  expect(writes[1].body.hours).toBe(6);
});

test("sick requests reject missing, non-quarter and out-of-range days before sending", async ({ page }) => {
  const { writes } = await mockLeave(page, "technician");
  await page.goto("/timeclock");
  await page.getByTestId("button-location-leave").click();
  await page.getByTestId("select-request-leave-type").selectOption("sick");
  for (const days of ["", "-0.25", "0", "0.1", "0.3", "1.25", "24"]) {
    await page.getByTestId("input-request-leave-days").fill(days);
    await page.getByTestId("button-submit-leave").click();
    await expect(page.getByRole("dialog", { name: "PTO / Sick", exact: true })).toBeVisible();
  }
  expect(writes).toEqual([]);
  await page.getByTestId("input-request-leave-days").fill("0.25");
  await page.getByTestId("button-submit-leave").click();
  await expect(page.getByRole("status")).toContainText("Awaiting admin approval");
  expect(writes[0].body.hours).toBe(2);
  expect(writes[0].body).not.toHaveProperty("notes");
});

test("subcontractors never see sick day requests even with a technician role", async ({ page }) => {
  const { writes } = await mockLeave(page, "technician", { employmentType: "subcontractor" });
  await page.goto("/timeclock");
  await expect(page.getByTestId("card-pto")).toHaveCount(0);
  await page.getByTestId("button-location-leave").click();
  await expect(page.getByTestId("button-submit-leave")).toHaveCount(0);
  await expect(page.getByRole("dialog").locator("input,textarea")).toHaveCount(0);
  expect(writes).toEqual([]);
});

test("leave stays available during an active shift without switching activity", async ({ page }) => {
  const { workWrites, writes } = await mockLeave(page, "technician", { activeShift: true });
  await page.goto("/timeclock");
  await expect(page.getByTestId("card-clock-out")).toBeVisible();
  await expect(page.getByTestId("card-pto")).toHaveCount(0);
  await page.getByTestId("button-location-leave").click();
  await expect(page.getByRole("dialog")).toContainText("3.75 days");
  await expect(page.getByTestId("button-submit-leave")).toBeVisible();
  await page.getByTestId("select-request-leave-type").selectOption("sick");
  await page.getByTestId("input-request-leave-days").fill("0.25");
  await page.getByTestId("button-submit-leave").click();
  await expect(page.getByRole("status")).toContainText("Awaiting admin approval");
  expect(writes[0].body.leaveType).toBe("sick");
  expect(workWrites).toEqual([]);
});

test("balance errors can retry without presenting zero days", async ({ page }) => {
  const mock = await mockLeave(page, "technician", { failGet: true });
  await page.goto("/timeclock");
  await page.getByTestId("button-location-leave").click();
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText("temporarily unavailable", { timeout: 30000 });
  await expect(page.getByRole("dialog").locator("dl")).toHaveCount(0);
  mock.allowGet();
  await page.getByRole("button", { name: "Retry leave history" }).click();
  await expect(page.getByRole("dialog")).toContainText("3.5 days");
});

test("legacy fractional balances and history retain minute precision in days", async ({ page }) => {
  await mockLeave(page, "technician", { fractionalHistory: true });
  await page.goto("/timeclock");
  await page.getByTestId("button-location-leave").click();
  const dialog = page.getByRole("dialog");
  const balances = dialog.locator("dl").first();
  await expect(balances).toContainText("5 days");
  await expect(balances).toContainText("0.03125 days");
  await expect(balances).toContainText("0.00208 days");
  await expect(balances).toContainText("4.96667 days");
  await expect(dialog.getByTestId("pto-request-fractional-record")).toContainText("0.03125 days");
  await expect(dialog.getByTestId("pto-request-minute-record")).toContainText("0.00208 days");
  await expect(dialog).not.toContainText("hrs");
});

test("mobile sample leave popup shows a one-day entry using mocked API only", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { writes } = await mockLeave(page, "technician");
  await page.goto("/timeclock");
  await page.getByTestId("button-location-leave").click();
  await page.getByTestId("input-request-leave-days").fill("1");
  await expect(page.getByRole("dialog").locator("dl").first()).toContainText("3.5 days");
  await expect(page.getByTestId("input-request-leave-days")).toBeVisible();
  await page.getByTestId("input-request-leave-days").blur();
  await page.getByRole("dialog").evaluate(element => { element.scrollTop = 0; });
  await page.screenshot({ path: "test-results/technician-preview/leave-days.png" });
  expect(writes).toEqual([]);
});

test("admin sets separate allowances and reviews legacy pending requests", async ({ page }) => {
  const { year, writes } = await mockLeave(page, "admin");
  await page.goto("/timeclock/settings", { waitUntil: "domcontentloaded" });
  await page.getByTestId("button-pto-allowance-employee").click();
  await page.getByTestId("input-pto-allowance").fill("48.25");
  await page.getByTestId("button-save-pto-allowance").click();
  await expect(page.getByRole("dialog")).not.toBeVisible();
  expect(writes).toContainEqual({ method: "PUT", body: { userId: "employee", year, hours: 48.25, leaveType: "pto" } });
  await page.getByTestId("button-sick-allowance-employee").click();
  await page.getByTestId("input-pto-allowance").fill("37.5");
  await page.getByTestId("button-save-pto-allowance").click();
  await expect(page.getByRole("dialog")).not.toBeVisible();
  expect(writes).toContainEqual({ method: "PUT", body: { userId: "employee", year, hours: 37.5, leaveType: "sick" } });
  await expect(page.getByTestId("card-admin-pto")).not.toContainText("Cedar Contracting");
  await expect(page.getByTestId("button-record-leave-archived")).toBeDisabled();
  await expect(page.getByTestId("button-pto-allowance-archived")).toBeEnabled();
  await page.getByTestId("button-reject-pto-pending-request").click();
  await page.getByTestId("input-pto-review-note").fill("Please choose another date");
  await page.getByTestId("button-confirm-pto-review").click();
  await expect(page.getByRole("dialog")).not.toBeVisible();
  expect(writes).toContainEqual({ method: "PATCH", body: { status: "rejected", reviewNote: "Please choose another date" } });
  await page.getByRole("button", { name: "History & corrections" }).click();
  await expect(page.getByTestId("admin-pto-request-pending-request")).toContainText("Please choose another date");
});

test("scoped employee leave records explicit sick hours; failed save preserves inputs", async ({ page }) => {
  const { year, writes } = await mockLeave(page, "admin");
  await page.goto("/timeclock/admin/users");
  await expect(page.getByTestId("button-user-leave-mobile-vendor")).toHaveCount(0);
  await page.getByTestId("button-user-leave-mobile-employee").click();
  const management = page.getByTestId("card-admin-pto");
  await expect(management).toContainText("Morgan Field");
  await expect(management).toContainText("28 hrs");
  await expect(management).toContainText("30 hrs");
  await expect(management).not.toContainText("Avery Reed");
  await management.getByTestId("button-record-leave-employee").click();
  await expect(page.getByTestId("input-leave-hours")).toHaveValue("");
  await expect(page.getByTestId("input-leave-hours")).toHaveAttribute("max", "24");
  await expect(page.getByTestId("input-leave-hours")).toHaveAttribute("step", "0.25");
  await page.getByTestId("select-leave-type").selectOption("sick");
  await page.getByTestId("input-leave-date").fill(`${year}-10-04`);
  await page.getByTestId("input-leave-hours").fill("2.25");
  await page.getByTestId("input-leave-notes").fill("Medical appointment");
  await page.getByTestId("button-save-leave").click();
  const recordDialog = page.getByRole("dialog", { name: "Record paid leave", exact: true });
  await expect(recordDialog.getByRole("alert")).toHaveText("This date is already covered by a paid paycheck.");
  await expect(page.getByTestId("input-leave-hours")).toHaveValue("2.25");
  await expect(page.getByTestId("input-leave-notes")).toHaveValue("Medical appointment");
  expect(writes).toContainEqual({ method: "POST", body: { userId: "employee", leaveType: "sick", date: `${year}-10-04`, hours: 2.25, notes: "Medical appointment" } });
  await page.getByTestId("button-save-leave").click();
  await expect(recordDialog).not.toBeVisible();
  await expect(page.getByTestId("admin-pto-request-new-record")).toContainText("2.25 hrs");
});

test("admin cancels an approved sick record with confirmation and balance refresh", async ({ page }) => {
  const { writes } = await mockLeave(page, "admin");
  await page.goto("/timeclock/settings");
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
  await page.goto("/timeclock/settings");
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
    await page.goto("/timeclock/settings");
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
