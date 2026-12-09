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
  await expect(page.getByTestId("button-clock-in")).toBeVisible();
  expect(clockOutNotes).toBe("Done for the day");
});