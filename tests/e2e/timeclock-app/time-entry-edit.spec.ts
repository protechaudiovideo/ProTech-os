// Ported from the Replit app's own Playwright test (time-entry-edit.spec.ts). The app's API is answered by the test (as in the
// app's version); ProTech OS serves the page at /timeclock and the app's API under /api/timeclock, so routes and
// paths gain that prefix and the test signs in to ProTech OS first. Desktop project only (the tests set their
// own phone or desktop sizes).
import { signInForAppTest } from "./sign-in";
import { test, expect, type Locator, type Page, type Route } from "@playwright/test";

test.beforeEach(signInForAppTest);

const base = `/timeclock`;
const entryId = "edit-regression-entry";
const longName = "Technician " + "Long-Unbroken-Technician-Name".repeat(9);
const longProject = "Project " + "ExtremelyLongUnbrokenProjectName".repeat(9);
const longAddress = "123 " + "ExtremelyLongUnbrokenStreetName".repeat(9) + ", Example City";

type Entry = {
  id: string;
  userId: string;
  user: typeof technician;
  locationType: string;
  projectId: string | null;
  project: typeof project | null;
  address: string;
  clockInTime: string;
  clockOutTime: string;
  breakMinutes: number;
  notes: string | null;
};

const technician = { id: "edit-tech", username: "Technician", displayName: longName, role: "technician", driveTimeAllowance: 45, isActive: true };
const project = { id: "edit-project", name: longProject, clientName: longProject, address: longAddress, status: "active" };
const otherProject = { id: "other-project", name: "Oak Avenue Job", clientName: "Oak Client", address: "456 Oak Avenue, Example City", status: "active" };

async function mockReports(page: Page, long = false, existingAddress?: string) {
  const tech = { ...technician, displayName: long ? longName : "Test Technician" };
  const job = { ...project, name: long ? longProject : "Elm Street Repair", clientName: long ? longProject : "Example Client", address: long ? longAddress : "123 Elm Street, Example City" };
  let entry: Entry | null = null;
  let initialized = false;
  const writes: { method: string; path: string; body: Record<string, unknown> }[] = [];
  let nextSaveFails = false;
  let nextDeleteFails = false;
  let holdSave: Promise<void> | undefined;

  await page.route("**/api/timeclock/**", async (route: Route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace(/^\/api\/timeclock\//, "/api/");
    const method = route.request().method();
    if (path === "/api/admin/time-entries" && !initialized) {
      initialized = true;
      const start = new Date(url.searchParams.get("weekStart")!);
      start.setDate(start.getDate() + 1);
      start.setHours(9, 0, 0, 0);
      const end = new Date(start);
      end.setHours(17);
      entry = {
        id: entryId, userId: tech.id, user: tech, locationType: "on-site",
        projectId: job.id, project: job, address: existingAddress ?? job.address,
        clockInTime: start.toISOString(), clockOutTime: end.toISOString(),
        breakMinutes: 30, notes: "Original notes",
      };
    }
    if (method === "PUT" || method === "DELETE" || method === "POST" || method === "PATCH") {
      const body = route.request().postDataJSON() || {};
      writes.push({ method, path, body });
      if (method === "PUT" && path === `/api/admin/time-entries/${entryId}`) {
        if (holdSave) await holdSave;
        if (nextSaveFails) {
          nextSaveFails = false;
          await route.fulfill({ status: 500, body: "Save denied" });
          return;
        }
        entry = { ...entry!, ...body };
      } else if (method === "DELETE" && path === `/api/time-entries/${entryId}`) {
        if (nextDeleteFails) {
          nextDeleteFails = false;
          await route.fulfill({ status: 500, body: "Delete denied" });
          return;
        }
        entry = null;
      } else {
        throw new Error(`Unexpected write: ${method} ${path}`);
      }
      await route.fulfill({ json: { id: entryId, ...body } });
      return;
    }
    let data: unknown = [];
    if (path === "/api/auth/me") data = { id: "test-admin", username: "Test Admin", role: "admin" };
    if (path === "/api/time-entries/active") data = null;
    if (path === "/api/time-adjustment/users" || path === "/api/admin/users") data = [tech];
    if (path === "/api/projects") data = [job, otherProject];
    if (path === "/api/admin/time-entries") data = entry ? [entry] : [];
    await route.fulfill({ json: data });
  });
  return {
    writes,
    failSave: () => { nextSaveFails = true; },
    failDelete: () => { nextDeleteFails = true; },
    holdSave: (promise: Promise<void>) => { holdSave = promise; },
  };
}

async function openReports(page: Page) {
  await page.goto(`${base}/admin/reports`);
  await page.getByTestId("report-all-workers").click();
}

async function openEdit(page: Page, desktop = false) {
  // The single fixture entry can move to a new day after a correction.
  const day = page.getByTestId(/^button-toggle-day-/);
  if (await day.getAttribute("aria-expanded") === "false") await day.click();
  const trigger = page.getByTestId(`button-edit-entry-${desktop ? "" : "mobile-"}${entryId}`);
  await expect(trigger).toBeVisible();
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "Edit Time Entry" });
  await expect(dialog).toBeVisible();
  return dialog;
}

async function insideHorizontally(inner: Locator, outer: Locator, tolerance = 2) {
  const innerBox = await inner.boundingBox();
  const outerBox = await outer.boundingBox();
  expect(innerBox, "visible descendant has a bounding box").not.toBeNull();
  expect(outerBox, "dialog has a bounding box").not.toBeNull();
  expect(innerBox!.x).toBeGreaterThanOrEqual(outerBox!.x - tolerance);
  expect(innerBox!.x + innerBox!.width).toBeLessThanOrEqual(outerBox!.x + outerBox!.width + tolerance);
}

for (const width of [320, 375, 393, 430, 1280]) {
  test(`edit dialog and descendants fit ${width}px viewport with long project, address and technician`, async ({ page }) => {
    const desktop = width >= 768;
    await page.setViewportSize({ width, height: 844 });
    await mockReports(page, true);
    await openReports(page);
    const dialog = await openEdit(page, desktop);
    await expect(dialog).toHaveCSS("opacity", "1");
    await dialog.evaluate(el => Promise.all(el.getAnimations().map(animation => animation.finished)));
    const dialogBox = await dialog.boundingBox();
    // ProTech OS (D-51): Clock In and Clock Out are two rows, each a date and a time side by side.
    const clockIn = await page.getByTestId("input-edit-clock-in-date").boundingBox();
    const clockInTime = await page.getByTestId("input-edit-clock-in-time").boundingBox();
    const clockOut = await page.getByTestId("input-edit-clock-out-date").boundingBox();
    const clockOutTime = await page.getByTestId("input-edit-clock-out-time").boundingBox();
    expect(Math.abs(clockIn!.y - clockInTime!.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(clockOut!.y - clockOutTime!.y)).toBeLessThanOrEqual(1);
    expect(clockInTime!.x).toBeGreaterThanOrEqual(clockIn!.x + clockIn!.width);
    expect(clockOutTime!.x).toBeGreaterThanOrEqual(clockOut!.x + clockOut!.width);
    expect(clockOut!.y).toBeGreaterThanOrEqual(clockIn!.y + clockIn!.height);
    expect(Math.abs(clockOut!.x - clockIn!.x)).toBeLessThanOrEqual(1);
    expect(dialogBox!.x).toBeGreaterThanOrEqual(-1);
    expect(dialogBox!.x + dialogBox!.width).toBeLessThanOrEqual(width + 1);
    for (const id of ["input-edit-clock-in-date", "input-edit-clock-in-time", "input-edit-clock-out-date", "input-edit-clock-out-time", "select-edit-location", "input-edit-break-minutes", "input-edit-notes", "button-edit-save", "button-edit-delete"]) {
      await insideHorizontally(page.getByTestId(id), dialog);
    }
    await insideHorizontally(page.getByTestId("button-edit-project-selected"), dialog);
    await insideHorizontally(dialog.getByText(longName, { exact: true }), dialog);
    await insideHorizontally(page.getByTestId("input-edit-project-search"), dialog);
  });
}

test("393px screenshots show edit and topmost clickable delete confirmation", async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 844 });
  await mockReports(page);
  await openReports(page);
  const banner = page.getByRole("button", { name: "Close banner", exact: true });
  try {
    await banner.waitFor({ state: "visible", timeout: 1500 });
    await banner.click();
    await expect(banner).toBeHidden();
  } catch {
    // Local development without a preview banner.
  }
  await openEdit(page);
  await expect(page.getByRole("dialog", { name: "Edit Time Entry" })).toHaveCSS("opacity", "1");
  await page.evaluate(() => (document.activeElement as HTMLElement)?.blur());
  await page.setViewportSize({ width: 393, height: 1100 });
  await page.screenshot({ path: "test-results/entry-edit-mobile.png", animations: "disabled" });
  await page.setViewportSize({ width: 393, height: 844 });
  await page.getByTestId("button-edit-delete").click();
  const confirm = page.getByRole("alertdialog");
  await expect(confirm).toBeVisible();
  await expect(confirm).toHaveCSS("opacity", "1");
  await page.screenshot({ path: "test-results/delete-confirm-mobile.png", animations: "disabled" });
  await insideHorizontally(page.getByTestId("button-delete-confirm"), confirm);
  // Playwright's real pointer click (without force) checks whether the alert dialog is above the edit overlay.
  await page.getByTestId("button-delete-cancel").click();
  await expect(confirm).toHaveCount(0);
  await expect(page.getByRole("dialog", { name: "Edit Time Entry" })).toBeVisible();
});

test("cancel discards unsaved fields, successful save persists and reopens with saved values", async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 844 });
  const api = await mockReports(page);
  await openReports(page);
  await openEdit(page);
  await page.getByTestId("input-edit-notes").fill("Do not save");
  await page.getByTestId("input-edit-break-minutes").fill("15");
  await page.getByTestId("button-edit-cancel").click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(api.writes).toHaveLength(0);
  await openEdit(page);
  await expect(page.getByTestId("input-edit-notes")).toHaveValue("Original notes");
  await expect(page.getByTestId("input-edit-break-minutes")).toHaveValue("30");
  await page.getByTestId("input-edit-clock-in-date").fill("2026-03-16");
  await page.getByTestId("input-edit-clock-in-time").fill("09:15");
  await page.getByTestId("input-edit-break-minutes").fill("25");
  await page.getByTestId("input-edit-notes").fill("Approved correction");
  await page.getByTestId("button-edit-save").click();
  await expect(page.getByRole("dialog", { name: "Edit Time Entry" })).toHaveCount(0);
  expect(api.writes).toHaveLength(1);
  expect(api.writes[0]).toMatchObject({
    method: "PUT", path: `/api/admin/time-entries/${entryId}`,
    body: { breakMinutes: 25, notes: "Approved correction", clockInTime: expect.any(String) },
  });
  await expect(page.getByTestId(/^button-toggle-day-/)).toContainText("Mar 16");
  await openEdit(page);
  await expect(page.getByTestId("input-edit-notes")).toHaveValue("Approved correction");
  await expect(page.getByTestId("input-edit-break-minutes")).toHaveValue("25");
  await expect(page.getByTestId("input-edit-clock-in-date")).toHaveValue("2026-03-16");
  await expect(page.getByTestId("input-edit-clock-in-time")).toHaveValue("09:15");
});

test("location dropdown retains all choices and project address follows project changes only", async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 844 });
  const originalAddress = "Original recorded site address";
  const api = await mockReports(page, false, originalAddress);
  await openReports(page);
  await openEdit(page);
  await expect(page.getByTestId("input-edit-address")).toHaveCount(0);
  const location = page.getByTestId("select-edit-location");
  await location.click();
  for (const name of ["Warehouse", "Remote", "On-Site", "Service Call", "Consultation", "Drive Time"]) {
    await expect(page.getByRole("option", { name, exact: true })).toBeVisible();
  }
  await page.getByRole("option", { name: "Service Call" }).click();
  await page.getByTestId("button-edit-save").click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(api.writes.at(-1)?.body).toMatchObject({ address: originalAddress, projectId: project.id, locationType: "service-call" });

  await openEdit(page);
  await page.getByTestId(`button-edit-project-${otherProject.id}`).click();
  await page.getByTestId("button-edit-save").click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(api.writes.at(-1)?.body).toMatchObject({ address: otherProject.address, projectId: otherProject.id });

  await openEdit(page);
  await location.click();
  await page.getByRole("option", { name: "Remote" }).click();
  await page.getByTestId("button-edit-save").click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(api.writes.at(-1)?.body).toMatchObject({ address: null, projectId: null, locationType: "remote" });

  // Assigning remote time to a job cannot place the worker at the customer’s address.
  await openEdit(page);
  await page.getByTestId(`button-edit-project-${otherProject.id}`).click();
  await page.getByTestId("button-edit-save").click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(api.writes.at(-1)?.body).toMatchObject({ address: null, projectId: otherProject.id, locationType: "remote" });
});

test("clearing clock-out date saves an open entry", async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 844 });
  const api = await mockReports(page);
  await openReports(page);
  await openEdit(page);
  await page.getByTestId("input-edit-clock-out-date").fill("");
  await expect(page.getByTestId("input-edit-clock-out-time")).toHaveValue("");
  await page.getByTestId("button-edit-save").click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(api.writes.at(-1)?.body).toMatchObject({ clockOutTime: null });
});

test("save failure displays inline alert and retry succeeds without losing input", async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 844 });
  const api = await mockReports(page);
  api.failSave();
  await openReports(page);
  const dialog = await openEdit(page);
  await page.getByTestId("input-edit-notes").fill("Retry this update");
  await page.getByTestId("button-edit-save").click();
  await expect(dialog.getByRole("alert")).toContainText("Save denied");
  await expect(page.getByTestId("input-edit-notes")).toHaveValue("Retry this update");
  await page.getByTestId("button-edit-save").click();
  await expect(dialog).toHaveCount(0);
  expect(api.writes.filter(w => w.method === "PUT")).toHaveLength(2);
  await openEdit(page);
  await expect(page.getByTestId("input-edit-notes")).toHaveValue("Retry this update");
});

test("delete failure is inline and retry removes the mocked entry", async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 844 });
  const api = await mockReports(page);
  api.failDelete();
  await openReports(page);
  await openEdit(page);
  await page.getByTestId("button-edit-delete").click();
  const confirm = page.getByRole("alertdialog");
  await page.getByTestId("button-delete-confirm").click();
  await expect(confirm.getByRole("alert")).toContainText("Delete denied");
  await expect(confirm).toBeVisible();
  await page.getByTestId("button-delete-confirm").click();
  await expect(confirm).toHaveCount(0);
  await expect(page.getByRole("dialog", { name: "Edit Time Entry" })).toHaveCount(0);
  await expect(page.getByTestId(`card-report-entry-${entryId}`)).toHaveCount(0);
  expect(api.writes.filter(w => w.method === "DELETE")).toHaveLength(2);
});

test("double save while request is pending writes only once", async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 844 });
  const api = await mockReports(page);
  let release!: () => void;
  api.holdSave(new Promise<void>(resolve => { release = resolve; }));
  await openReports(page);
  await openEdit(page);
  await page.getByTestId("button-edit-save").dblclick();
  await expect(page.getByTestId("button-edit-save")).toBeDisabled();
  expect(api.writes.filter(w => w.method === "PUT")).toHaveLength(1);
  release();
  await expect(page.getByRole("dialog", { name: "Edit Time Entry" })).toHaveCount(0);
  expect(api.writes.filter(w => w.method === "PUT")).toHaveLength(1);
});

test("SPA navigation unmounts open editor without leaving pointer events disabled", async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 844 });
  await mockReports(page);
  for (const confirmationOpen of [false, true]) {
  await openReports(page);
  await openEdit(page);
  if (confirmationOpen) {
    await page.getByTestId("button-edit-delete").click();
    await expect(page.getByRole("alertdialog")).toBeVisible();
  }
  await page.evaluate(() => {
    // Wouter subscribes to patched history.pushState; this navigates without reloading the document.
    history.pushState(null, "", "/timeclock");
  });
  await expect(page.getByRole("dialog", { name: "Edit Time Entry" })).toHaveCount(0);
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.body).pointerEvents)).toBe("auto");
  // ProTech OS: the app's theme switch was removed (D-41; the shell owns the theme), so the module menu proves
  // the page still takes clicks.
  await page.getByRole("button", { name: "Timeclock sections" }).click();
  await expect(page.getByTestId("menu-item-settings")).toBeVisible();
  await page.keyboard.press("Escape");
  }
});

test("simulated mobile keyboard visual viewport shrink keeps dialog controls reachable", async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 844 });
  await page.addInitScript(() => {
    const viewport = new EventTarget();
    Object.defineProperty(viewport, "height", { get: () => 380 });
    Object.defineProperty(viewport, "width", { get: () => window.innerWidth });
    Object.defineProperty(viewport, "offsetTop", { get: () => 0 });
    Object.defineProperty(viewport, "offsetLeft", { get: () => 0 });
    Object.defineProperty(window, "visualViewport", { configurable: true, value: viewport });
  });
  await mockReports(page);
  await openReports(page);
  const dialog = await openEdit(page);
  await page.getByTestId("input-edit-notes").focus();
  await page.evaluate(() => window.visualViewport?.dispatchEvent(new Event("resize")));
  await expect(dialog).toHaveCSS("max-height", "356px");
  const bounds = await dialog.boundingBox();
  expect(bounds!.y).toBeGreaterThanOrEqual(0);
  expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(381);
  await insideHorizontally(page.getByTestId("input-edit-notes"), dialog);
  await page.getByTestId("button-edit-cancel").click();
  await expect(dialog).toHaveCount(0);
});