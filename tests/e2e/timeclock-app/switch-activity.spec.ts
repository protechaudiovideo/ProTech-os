// Ported from the Replit app's own Playwright test (switch-activity.spec.ts). The app's API is answered by the test (as in the
// app's version); ProTech OS serves the page at /timeclock and the app's API under /api/timeclock, so routes and
// paths gain that prefix and the test signs in to ProTech OS first. Desktop project only (the tests set their
// own phone or desktop sizes).
import { signInForAppTest } from "./sign-in";
import { test, expect } from "@playwright/test";

test.beforeEach(signInForAppTest);

const projects = [
  { id: "job-one", name: "First job", clientName: "First Client", address: "123 Main Street", status: "active" },
  { id: "job-two", name: "Second job", clientName: "Second Client", address: "456 Oak Street", status: "active" },
];

test("switching activity keeps the user clocked in and makes notes optional", async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 700 });
  let entry: Record<string, unknown> = {
    id: "drive-entry", userId: "tech", locationType: "drive", projectId: null,
    clockInTime: new Date(Date.now() - 3600000).toISOString(), clockOutTime: null,
    notes: "Original note", breakMinutes: 0, breakStartTime: null,
  };
  const switches: Record<string, unknown>[] = [];
  let failNext = false;
  let clockOutNotes: string | undefined;
  await page.route("**/api/timeclock/**", async route => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api\/timeclock\//, "/api/");
    let data: unknown = [];
    if (path === "/api/auth/me") data = { id: "tech", username: "Technician", role: "employee" };
    if (path === "/api/projects") data = projects;
    if (path === "/api/time-entries/active") data = entry;
    if (path === "/api/time-entries/switch") {
      const body = route.request().postDataJSON();
      switches.push(body);
      if (failNext) {
        failNext = false;
        return route.fulfill({ status: 409, json: { message: "Activity has changed. Please try again." } });
      }
      expect(body.currentEntryId).toBe(entry.id);
      const previousEntry = { ...entry, clockOutTime: new Date().toISOString() };
      entry = { ...body, id: `entry-${switches.length}`, userId: "tech", clockInTime: previousEntry.clockOutTime,
        clockOutTime: null, breakMinutes: 0, breakStartTime: null,
        project: projects.find(project => project.id === body.projectId) || null };
      data = { previousEntry, entry };
    }
    if (path === "/api/time-entries/clock-out") {
      clockOutNotes = route.request().postDataJSON().notes;
      data = { ...entry, clockOutTime: new Date().toISOString() };
      entry = null!;
    }
    await route.fulfill({ json: data });
  });
  await page.goto(`/timeclock/`);
  // (The Replit preview banner the app's test closed here does not exist in ProTech OS.)
  const statusBounds = await page.getByTestId("banner-clocked-in").boundingBox();
  expect(statusBounds!.height).toBeLessThanOrEqual(75);
  const clockOutBounds = await page.getByTestId("button-clock-out").boundingBox();

  // ProTech OS: the shell's own header (56 px) sits above the app's, and the ProTech theme font is a little
  // taller than the app's Open Sans; measured below the shell header, the button still fits the phone screen.
  const shellHeader = (await page.locator("[data-shell-header]").boundingBox())!;
  expect(clockOutBounds!.y + clockOutBounds!.height - (shellHeader.y + shellHeader.height)).toBeLessThanOrEqual(650);
  await page.screenshot({ path: "test-results/compact-clocked-in.png" });
  await expect(page.getByTestId("input-clock-out-notes")).toHaveCount(0);
  await expect(page.getByTestId("button-switch-drive")).toBeDisabled();
  await page.getByTestId("checkbox-clock-out-notes").click();
  await page.getByTestId("input-clock-out-notes").fill("Arrived from driving");
  await page.getByTestId("button-switch-warehouse").click();
  await expect(page.getByTestId("button-switch-warehouse")).toBeDisabled();
  expect(switches[0]).toMatchObject({ currentEntryId: "drive-entry", locationType: "warehouse", previousNotes: "Arrived from driving" });
  await expect(page.getByTestId("input-clock-out-notes")).toHaveCount(0);
  await expect(page.getByTestId("button-clock-out")).toBeVisible();

  await page.getByTestId("button-switch-on-site").click();
  await expect(page.getByTestId("input-switch-project-search")).toBeVisible();
  await page.getByTestId("input-switch-project-search").fill("123 Main");
  await page.getByTestId("switch-project-job-one").click();
  expect(switches).toHaveLength(1);
  await expect(page.getByTestId("button-confirm-switch")).toBeEnabled();
  await page.getByTestId("button-cancel-switch").click();
  expect(switches).toHaveLength(1);
  await expect(page.getByTestId("switch-project-picker")).toHaveCount(0);

  // Project-based transitions require selection; changing projects within On-Site also works.
  for (const [type, projectId] of [["on-site", "job-one"], ["on-site", "job-two"], ["service-call", "job-one"], ["consultation", "job-two"]]) {
    await page.getByTestId(`button-switch-${type}`).click();
    await expect(page.getByTestId("button-confirm-switch")).toBeDisabled();
    await page.getByTestId(`switch-project-${projectId}`).click();
    await page.getByTestId("button-confirm-switch").click();
    await expect(page.getByTestId("switch-project-picker")).toHaveCount(0);
    expect(switches.at(-1)).toMatchObject({ locationType: type, projectId });
  }

  // Failed switches retain current entry and notes for a retry.
  await page.getByTestId("checkbox-clock-out-notes").click();
  await page.getByTestId("input-clock-out-notes").fill("Keep this on failure");
  const before = entry.id;
  failNext = true;
  await page.getByTestId("button-switch-remote").click();
  await expect(page.getByText("Could not switch activity", { exact: true }).first()).toBeVisible();
  expect(entry.id).toBe(before);
  await expect(page.getByTestId("input-clock-out-notes")).toHaveValue("Keep this on failure");
  await page.getByTestId("button-switch-remote").click();
  await expect(page.getByTestId("button-switch-remote")).toBeDisabled();
  await page.getByTestId("button-switch-drive").click();
  await expect(page.getByTestId("button-switch-drive")).toBeDisabled();
  expect(await page.getByTestId("page-timeclock").locator("main").evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
  await page.screenshot({ path: "test-results/switch-activity-mobile.png" });
  await page.getByTestId("checkbox-clock-out-notes").click();
  await page.getByTestId("input-clock-out-notes").fill("Discard me");
  await page.getByTestId("checkbox-clock-out-notes").click();
  await page.getByTestId("checkbox-clock-out-notes").click();
  await expect(page.getByTestId("input-clock-out-notes")).toHaveValue("");
  await page.getByTestId("input-clock-out-notes").fill("Done for the day");
  await page.getByTestId("button-clock-out").click();
  await expect(page.getByTestId("lunch-20")).toHaveAttribute("aria-pressed", "true");
  await page.getByTestId("no-lunch").click();
  await page.getByTestId("save-lunch").click();
  await expect(page.getByTestId("button-clock-in")).toBeVisible();
  expect(clockOutNotes).toBe("Done for the day");
});
test("lunch is optional at clock-out and editable once per workday, with no new punches", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.clock.setFixedTime(new Date("2025-02-06T23:00:00Z"));
  const date = "2025-02-06";
  const entry = { userId: "tech", breakMinutes: 0, breakStartTime: null, locationType: "warehouse" };
  const active = { ...entry, id: "second", clockInTime: "2025-02-06T18:00:00Z", clockOutTime: null };
  let closed = false;
  let lunch: Record<string, unknown> | null = null;
  let attempts = 0;
  await page.route("**/api/timeclock/**", async route => {
    const req = route.request(), path = new URL(req.url()).pathname.split("/timeclock/")[1];
    let data: unknown = [];
    if (path === "auth/me") data = { id: "tech", username: "Technician", role: "technician" };
    if (path === "time-entries/active") data = closed ? null : active;
    if (path === "time-entries/clock-out") {
      expect(req.postDataJSON()).toEqual({ currentEntryId: "second" });
      closed = true;
      data = { ...active, clockOutTime: new Date("2025-02-06T23:00:00Z") };
    }
    if (path === "time-entries") data = [
      { ...entry, id: "first", clockInTime: "2025-02-06T13:00:00Z", clockOutTime: active.clockInTime },
      { ...active, clockOutTime: "2025-02-06T23:00:00Z" },
    ];
    if (path === "paid-lunch") {
      if (req.method() === "PUT") {
        attempts++;
        if (attempts === 1) return route.fulfill({ status: 400, json: { message: "Check time" } });
        const minutes = attempts === 2 ? 17 : 15;
        expect(req.postDataJSON()).toEqual({ date, minutes, start: "12:50", expectedVersion: attempts - 2 });
        lunch = { date, minutes, start: "12:50", version: attempts - 1, workerId: "tech" };
        return route.fulfill({ json: lunch });
      }
      data = lunch ? [lunch] : [];
    }
    await route.fulfill({ json: data });
  });
  await page.goto("/timeclock");
  const open = page.getByTestId("button-clock-out");
  await open.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("save-lunch")).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(open).toBeFocused();
  expect(closed).toBe(false);
  await open.click();
  await page.getByTestId("clock-out-later").click();
  await expect(page.getByTestId("button-clock-in")).toBeVisible();
  await page.goto("/timeclock/timesheet");
  const edit = page.getByTestId("card-timesheet-mobile").getByTestId("edit-lunch-" + date);
  await expect(edit).toHaveText("Add lunch");
  await edit.click();
  await page.getByTestId("lunch-start").fill("12:50");
  await page.getByTestId("lunch-custom").click();
  await page.getByTestId("custom-minutes").fill("17");
  await page.getByTestId("save-lunch").click();
  await expect(page.getByRole("dialog").getByRole("alert")).toBeVisible();
  await expect(page.getByTestId("custom-minutes")).toHaveValue("17");
  await page.getByTestId("save-lunch").click();
  await expect(edit).toHaveText("Lunch · 17m");
  await edit.click();
  await expect(page.getByTestId("lunch-start")).toHaveValue("12:50");
  await page.getByTestId("lunch-15").click();
  await page.getByTestId("save-lunch").click();
  await expect(edit).toHaveText("Lunch · 15m");
  await expect(page.locator('[data-testid^="mobile-entry-"]')).toHaveCount(2);
  await expect(page.getByTestId("card-timesheet-mobile")).toContainText("10hrs");
  expect(attempts).toBe(3);
});

for (const lunch of [false, true]) {
  test("work type stays with the closing activity and survives a retry " + (lunch ? "with lunch" : "without lunch"), async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await page.clock.setFixedTime(new Date("2025-02-06T23:00:00Z"));
    const source = { userId: "tech", clockOutTime: null, breakStartTime: null, breakMinutes: 0 };
    let active = { ...source, id: "site", locationType: "on-site", clockInTime: "2025-02-06T13:00:00Z",
      notes: lunch ? "[Project Management] Original" : "Original" };
    const switches: unknown[] = [];
    let closed = false;
    let clockOut;
    await page.route("**/api/timeclock/**", async route => {
      const request = route.request(), path = new URL(request.url()).pathname.split("/timeclock/")[1];
      let data: unknown = [];
      if (path === "auth/me") data = { id: "tech", username: "Technician", role: "technician" };
      if (path === "time-entries/active") data = closed ? null : active;
      if (path === "time-entries/switch") {
        switches.push(request.postDataJSON());
        if (switches.length === 1) return route.fulfill({ status: 409, json: { message: "Retry" } });
        const previousEntry = active;
        active = { ...source, id: "remote", locationType: "remote", notes: "", clockInTime: "2025-02-06T18:00:00Z" };
        data = { previousEntry, entry: active };
      }
      if (path === "time-entries/clock-out") {
        clockOut = request.postDataJSON();
        closed = true;
        data = { ...active, clockOutTime: new Date().toISOString() };
      }
      await route.fulfill({ json: data });
    });
    await page.goto("/timeclock");
    const picker = page.getByRole("combobox", { name: "Work type (optional)" });
    await expect(picker).toHaveText(lunch ? "Project mgmt." : "Work type");
    await expect(page.getByTestId("input-clock-out-notes")).toHaveCount(0);
    await picker.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("option", { name: "Installation" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(picker).toBeFocused();
    await picker.click();
    await page.getByRole("option", { name: "Installation" }).click();
    const switchToRemote = page.getByTestId("button-switch-remote");
    await switchToRemote.click();
    await expect(page.getByText("Could not switch activity", { exact: true }).first()).toBeVisible();
    await expect(picker).toHaveText("Installation");
    await switchToRemote.click();
    await expect(switchToRemote).toBeDisabled();
    await expect(picker).toHaveText("Work type");
    expect(switches).toHaveLength(2);
    for (const body of switches) {
      expect(body).toMatchObject({ currentEntryId: "site", locationType: "remote",
        workTypeChange: { expected: lunch ? "pm" : null, selected: "installation" } });
      expect(body).not.toHaveProperty("notes");
      expect(body).not.toHaveProperty("previousNotes");
    }
    await picker.click();
    await page.getByRole("option", { name: "Training" }).click();
    await picker.click();
    await page.getByRole("option", { name: "No work type" }).click();
    await expect(picker).toHaveText("Work type");
    await picker.click();
    await page.getByRole("option", { name: "Programming" }).click();
    if (lunch) {
      await page.getByTestId("checkbox-clock-out-notes").click();
      await page.getByTestId("input-clock-out-notes").fill("Retested all zones");
    }
    await page.getByTestId("button-clock-out").click();
    if (lunch) await page.getByTestId("lunch-start").fill("12:10");
    await page.getByTestId(lunch ? "save-lunch" : "clock-out-later").click();
    await expect(page.getByTestId("button-clock-in")).toBeVisible();
    expect(clockOut).toEqual({ currentEntryId: "remote", workTypeChange: { expected: null, selected: "programming" },
      ...(lunch ? { notes: "Retested all zones", paidLunch: { date: "2025-02-06", start: "12:10", minutes: 20, expectedVersion: 0 } } : {}),
    });
  });
}
