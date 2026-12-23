// Ported from the Replit app's own Playwright test (project-manager.spec.ts). The app's API is answered by the test (as in the
// app's version); ProTech OS serves the page at /timeclock and the app's API under /api/timeclock, so routes and
// paths gain that prefix and the test signs in to ProTech OS first. Desktop project only (the tests set their
// own phone or desktop sizes).
import { signInForAppTest } from "./sign-in";
import { test, expect, type Page } from "@playwright/test";

test.beforeEach(signInForAppTest);

const technician = { id: "test-tech", username: "Test Technician", displayName: "Test Technician", role: "technician", driveTimeAllowance: 45, isActive: true };

async function mockApp(page: Page, role: string) {
  const writes: { path: string; body: Record<string, unknown> }[] = [];
  const requests: string[] = [];
  await page.route("**/api/timeclock/**", async route => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace(/^\/api\/timeclock\//, "/api/");
    requests.push(path);
    let data: unknown = [];
    if (path === "/api/auth/me") data = { id: "test-reviewer", username: "Test Reviewer", role };
    if (path === "/api/time-entries/active") data = null;
    if (path === "/api/admin/users" || path === "/api/time-adjustment/users") data = [technician];
    if (path === "/api/admin/time-entries") {
      const start = new Date(url.searchParams.get("weekStart")!);
      start.setHours(9);
      const end = new Date(start);
      end.setHours(17);
      data = [{
        id: "test-entry", userId: technician.id, user: technician, locationType: "warehouse",
        clockInTime: start.toISOString(), clockOutTime: end.toISOString(), breakMinutes: 30,
      }];
    }
    if (["POST", "PUT", "PATCH", "DELETE"].includes(route.request().method())) {
      const body = route.request().postDataJSON() || {};
      writes.push({ path, body });
      data = { id: path.split("/").at(-1), ...body };
    }
    await route.fulfill({ json: data });
  });
  return { writes, requests };
}

test("project manager can edit technician times but cannot access admin management", async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 844 });
  const { writes, requests } = await mockApp(page, "project_manager");
  await page.goto(`/timeclock/admin/reports`);
  await page.getByTestId("report-all-workers").click();
  await expect(page.getByTestId("reports-page")).toBeVisible();
  await expect(page.getByTestId("button-admin-add-entry")).toHaveCount(0);
  await page.getByTestId("select-user-filter").click();
  await page.getByRole("option", { name: "Test Technician", exact: true }).click();
  await page.getByTestId(/^button-toggle-day-/).click();
  await page.getByTestId("button-edit-entry-mobile-test-entry").click();
  const dialog = page.getByRole("dialog");
  // ProTech OS: edits go to the Timeclock managers' notifications instead of #timeclock-changes (D-16).
  await expect(dialog).toContainText("Saved edits are sent to the Timeclock managers' notifications.");
  await expect(page.getByTestId("button-edit-delete")).toHaveCount(0);
  await page.getByTestId("input-edit-break-minutes").fill("20");
  await page.getByTestId("input-edit-notes").fill("Corrected lunch break");
  await page.getByTestId("button-edit-save").click();
  await expect(dialog).toHaveCount(0);
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({
    path: "/api/admin/time-entries/test-entry",
    body: { breakMinutes: 20, notes: "Corrected lunch break" },
  });
  expect(requests).toContain("/api/time-adjustment/users");
  expect(requests).not.toContain("/api/admin/users");
  for (const path of ["/admin/users", "/admin/paychecks", "/admin/projects", "/admin/requests"]) {
    await page.goto(`/timeclock${path}`);
    await expect(page.getByTestId("button-clock-in")).toBeVisible();
  }
  expect(requests).not.toContain("/api/admin/users");
});

test("technicians do not get reports access", async ({ page }) => {
  const { requests } = await mockApp(page, "technician");
  await page.goto(`/timeclock/admin/reports`);
  await expect(page.getByTestId("button-clock-in")).toBeVisible();
  await expect(page.getByTestId("reports-page")).toHaveCount(0);
  expect(requests).not.toContain("/api/admin/time-entries");
});

test("admin can assign project manager when editing or creating a user", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const { writes } = await mockApp(page, "admin");
  await page.goto(`/timeclock/admin/users`);
  await page.getByTestId("button-edit-user-test-tech").click();
  await page.getByTestId("select-user-role").click();
  await page.getByRole("option", { name: "Project Manager", exact: true }).click();
  await page.getByTestId("button-save-user").click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(writes.at(-1)).toMatchObject({ path: "/api/admin/users/test-tech", body: { role: "project_manager" } });
  // ProTech OS (D-07): new employees are added in ProTech OS; Add User explains that instead of a form.
  await page.getByTestId("button-add-user").click();
  await expect(page.getByTestId("panel-add-user-protech")).toContainText("Settings → People and access → Users");
  await expect(page.getByTestId("select-user-role")).toHaveCount(0);
});