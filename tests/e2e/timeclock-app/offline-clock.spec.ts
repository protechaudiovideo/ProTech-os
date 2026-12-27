import { expect, test } from "@playwright/test";
import { login } from "../login";

test.use({ timezoneId: "America/New_York", reducedMotion: "reduce" });

test("offline clock actions stay unsent when the connection returns and require a fresh tap", async ({ page, context }) => {
  await login(page, "tech@e2e.test");
  await page.clock.setFixedTime(new Date("2026-12-23T22:00:00Z"));
  const punches: Array<{ path: string; body: Record<string, unknown> }> = [];
  const active = {
    id: "drive-test", userId: "tech", clockInTime: "2026-12-23T14:00:00Z", clockOutTime: null,
    locationType: "drive", projectId: null, breakMinutes: 0, breakStartTime: null as string | null,
  };
  const breakStart = "2026-12-23T21:55:00.000Z";
  let shift: typeof active | null = null;
  let releaseRead!: () => void;
  const slowRead = new Promise<void>(resolve => { releaseRead = resolve; });
  let savedLunch = { workerId: "tech", date: "2026-12-23", start: "08:30", minutes: 20, version: 2, lunchNeedsReview: true };
  await page.route("**/api/timeclock/**", async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname.slice("/api/timeclock/".length);
    if (request.method() !== "GET") punches.push({ path, body: request.postDataJSON() });
    let json: unknown = [];
    if (path === "auth/me") json = { id: "tech", role: "technician", employmentType: "employee" };
    if (path === "time-entries/active") {
      if (punches.length === 1 && shift) await slowRead;
      json = shift;
    }
    if (path === "time-entries") json = [{ ...active, clockOutTime: "2026-12-23T21:50:00Z" }];
    if (path === "settings/require-project") json = { requireProject: true };
    if (path === "dispatch") json = { today: "2026-12-23", stops: [], canPlan: false };
    if (path === "time-entries/clock-in") json = shift = active;
    if (path === "time-entries/start-break") json = shift = { ...active, breakStartTime: breakStart };
    if (path === "time-entries/end-break") json = shift = active;
    if (path === "time-entries/switch") {
      shift = { ...active, id: "next", locationType: "warehouse" };
      json = { entry: shift };
    }
    if (path === "time-entries/clock-out") shift = null;
    if (path === "paid-lunch" && page.url().includes("/timesheet")) {
      if (request.method() === "PUT") {
        savedLunch = { ...savedLunch, start: request.postDataJSON().start, version: 3, lunchNeedsReview: false };
      }
      json = request.method() === "GET" ? [savedLunch] : savedLunch;
    }
    if (path === "reminder-actions/drive-clock-out") json = { title: "Clocked Out", message: "Drive ended." };
    return route.fulfill({ json });
  });

  const testId = (name: string) => page.getByTestId(name);
  const retry = async (button: string, action: string, body: Record<string, unknown>) => {
    const count = punches.length;
    const target = testId(button);
    await expect(target).toBeEnabled();
    await context.setOffline(true);
    await page.waitForFunction(() => !navigator.onLine);
    await target.click();
    const error = page.getByRole("alert").filter({ hasText: "Nothing sent" });
    await expect(error).toContainText("check your timesheet");
    await expect(target).toBeEnabled();
    if (action === "switch") await expect(testId("button-switch-drive")).toHaveAttribute("aria-pressed", "true");
    if (button === "save-lunch") await expect(testId("lunch-start")).toHaveValue("12:30");
    const editedLunch = action === "paid-lunch";
    const freshRead = page.waitForResponse(r => r.request().method() === "GET" &&
      r.url().includes(editedLunch ? "/api/timeclock/paid-lunch?" : "/api/timeclock/dispatch?"));
    await context.setOffline(false);
    await freshRead;
    await expect(error).toBeVisible();
    expect(punches).toHaveLength(count);
    await target.click();
    await expect(error).toBeHidden();
    await expect.poll(() => punches.length).toBe(count + 1);
    expect(punches[count]).toMatchObject({ path: editedLunch ? action : "time-entries/" + action, body });
  };

  await page.goto("/timeclock");
  try {
    await retry("button-clock-in", "clock-in", { locationType: "drive" });
    await expect(testId("banner-clocked-in")).toBeVisible();
    await expect(testId("button-clock-in")).toHaveCount(0);
  } finally {
    releaseRead();
  }
  await retry("button-break-toggle", "start-break", { currentEntryId: active.id });
  await expect(testId("button-break-toggle")).toHaveText("Resume Work");
  await retry("button-break-toggle", "end-break", { currentEntryId: active.id, expectedBreakStartTime: breakStart });
  await expect(testId("button-break-toggle")).toHaveText("Unpaid break");
  await retry("button-switch-warehouse", "switch", { currentEntryId: active.id, locationType: "warehouse" });
  await expect(testId("button-switch-warehouse")).toBeDisabled();
  await testId("button-clock-out").click();
  await testId("lunch-start").fill("12:30");
  const lunch = { start: "12:30", minutes: 20, date: "2026-12-23" };
  await retry("save-lunch", "clock-out", { currentEntryId: "next", paidLunch: lunch });
  await expect(testId("button-clock-in")).toBeVisible();

  shift = active;
  await page.reload();
  await testId("button-clock-out").click();
  await retry("clock-out-later", "clock-out", { currentEntryId: active.id });
  expect(punches.at(-1)?.body).not.toHaveProperty("paidLunch");
  await expect(testId("button-clock-in")).toBeVisible();

  await page.goto("/timeclock/timesheet");
  const lunchButton = testId("edit-lunch-2026-12-23").filter({ visible: true });
  await expect(lunchButton).toHaveText("Check lunch");
  await expect(lunchButton).toHaveAccessibleName(/Check lunch.*8:30 AM/);
  await lunchButton.click();
  await expect(page.getByRole("dialog")).toContainText("Lunch is already paid");
  await expect(testId("lunch-start")).toHaveValue("08:30");
  await testId("lunch-start").fill("12:30");
  await retry("save-lunch", "paid-lunch", { ...lunch, expectedVersion: 2 });
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(lunchButton).toHaveText("Lunch · 20m");
  await expect(lunchButton).toHaveAccessibleName(/Edit Paid lunch.*12:30 PM/);
  expect(punches).toHaveLength(7);

  await page.goto("/timeclock/reminder?kind=drive&userId=tech&clockOut=test-drive-token");
  const drive = testId("button-reminder-drive-clock-out");
  await expect(drive).toBeEnabled();
  await context.setOffline(true);
  await page.waitForFunction(() => !navigator.onLine);
  await drive.click();
  await expect(testId("text-reminder-result")).toContainText("Nothing sent");
  await context.setOffline(false);
  await page.waitForFunction(() => navigator.onLine);
  await expect(drive).toBeEnabled();
  expect(punches).toHaveLength(7);
  await drive.click();
  await expect(testId("text-reminder-result")).toHaveText("Drive ended.");
  expect(punches.slice(7)).toEqual([{ path: "reminder-actions/drive-clock-out", body: { userId: "tech", token: "test-drive-token" } }]);
});

test("a pending clock-out locks the shift even after closing the dialog and reconciles a lost response", async ({ page }) => {
  await login(page, "tech@e2e.test");
  const shift = { id: "drive", userId: "tech", clockInTime: new Date(Date.now() - 3600000).toISOString(),
    clockOutTime: null, locationType: "drive", breakMinutes: 0, breakStartTime: null };
  let release!: () => void;
  const hold = new Promise<void>(resolve => { release = resolve; });
  let ended = false;
  let attempts = 0;
  await page.route("**/api/timeclock/**", async route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith("/clock-out")) {
      attempts++;
      await hold;
      ended = true;
      return route.abort("connectionreset");
    }
    if (path.endsWith("/auth/me")) return route.fulfill({ json: { id: "tech", role: "technician" } });
    if (path.endsWith("/time-entries/active")) return route.fulfill({ json: ended ? null : shift });
    if (path.endsWith("/dispatch")) return route.fulfill({ json: { stops: [], canPlan: false } });
    return route.fulfill({ json: [] });
  });
  await page.goto("/timeclock");
  await page.getByTestId("button-clock-out").click();
  await page.getByTestId("no-lunch").click();
  await page.getByTestId("save-lunch").click();
  try {
    await expect.poll(() => attempts).toBe(1);
    await expect(page.getByTestId("save-lunch")).toBeDisabled();
    await expect(page.getByTestId("clock-out-later")).toBeDisabled();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    for (const button of ["button-break-toggle", "button-switch-warehouse", "button-clock-out"]) {
      await expect(page.getByTestId(button)).toBeDisabled();
    }
  } finally {
    release();
  }
  await expect(page.getByTestId("button-clock-in")).toBeEnabled();
  expect(attempts).toBe(1);
});
