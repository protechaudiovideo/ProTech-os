// Ported from the Replit app's own Playwright test (manager-remote-only.spec.ts). The app's API is answered by the test (as in the
// app's version); ProTech OS serves the page at /timeclock and the app's API under /api/timeclock, so routes and
// paths gain that prefix and the test signs in to ProTech OS first. Desktop project only (the tests set their
// own phone or desktop sizes).
import { signInForAppTest } from "./sign-in";
import { test, expect, type Page } from "@playwright/test";

test.beforeEach(signInForAppTest);

const base = `/timeclock`;
const locationTypes = ["drive", "warehouse", "on-site", "service-call", "remote", "consultation"];

async function mockDashboard(page: Page, role: string, active = false) {
  const writes: { path: string; body: Record<string, unknown> }[] = [];
  await page.route("**/api/timeclock/**", async route => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api\/timeclock\//, "/api/");
    let data: unknown = [];
    if (path === "/api/auth/me") data = { id: "test-user", username: "Test User", role };
    if (path === "/api/projects") data = [];
    if (path === "/api/time-entries/active") data = active ? {
      id: "active-entry", userId: "test-user", locationType: "remote", projectId: null,
      clockInTime: new Date(Date.now() - 3600000).toISOString(), clockOutTime: null,
      breakMinutes: 0, breakStartTime: null,
    } : null;
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON();
      writes.push({ path, body });
      data = { id: "saved-entry", ...body };
    }
    await route.fulfill({ json: data });
  });
  await page.goto(`${base}/`);
  return writes;
}

async function expectLocations(page: Page, prefix: string, remoteOnly: boolean) {
  for (const type of locationTypes) {
    const option = page.getByTestId(`${prefix}-${type}`);
    await expect(option).toHaveCount(remoteOnly && type !== "remote" ? 0 : 1);
  }
}

test("manager clocks in remote by default and self time requests stay remote", async ({ page }) => {
  const writes = await mockDashboard(page, "manager");
  await expectLocations(page, "button-location", true);
  await expect(page.getByTestId("button-location-remote")).toHaveAttribute("aria-pressed", "true");
  await page.getByTestId("button-clock-in").click();
  await expect.poll(() => writes.filter(w => w.path === "/api/time-entries/clock-in").length).toBe(1);
  expect(writes.at(-1)?.body).toMatchObject({ locationType: "remote" });
  expect(writes.at(-1)?.body.projectId).toBeUndefined();

  await page.getByTestId("button-time-change-menu").click();
  await page.getByTestId("menu-item-late-clock-in").click();
  await expectLocations(page, "button-request-location", true);
  await page.getByTestId("button-submit-request").click();
  await expect.poll(() => writes.filter(w => w.path === "/api/clock-in-requests").length).toBe(1);
  expect(writes.at(-1)?.body).toMatchObject({ locationType: "remote", projectId: null });
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await page.getByTestId("button-time-change-menu").click();
  await page.getByTestId("menu-item-record-day").click();
  await expectLocations(page, "button-manual-location", true);
  await expect(page.getByTestId("input-manual-project-search")).toHaveCount(0);
  await page.getByTestId("button-manual-submit").click();
  await expect.poll(() => writes.filter(w => w.path === "/api/clock-in-requests").length).toBe(2);
  expect(writes.at(-1)?.body).toMatchObject({ locationType: "remote", projectId: null });
});

test("manager active shift offers only remote activity and remote self requests", async ({ page }) => {
  const writes = await mockDashboard(page, "manager", true);
  await expectLocations(page, "button-switch", true);
  await expect(page.getByTestId("button-switch-remote")).toBeDisabled();
  await page.getByTestId("button-time-change-menu").click();
  await page.getByTestId("menu-item-adjust-clock-in").click();
  await expectLocations(page, "button-request-location", true);
  await page.getByTestId("button-submit-request").click();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0].body).toMatchObject({ locationType: "remote", projectId: null, timeEntryId: "active-entry" });
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByTestId("button-time-change-menu").click();
  await page.getByTestId("menu-item-record-day").click();
  await expectLocations(page, "button-manual-location", true);
  await page.getByTestId("button-manual-submit").click();
  await expect.poll(() => writes.length).toBe(2);
  expect(writes[1].body).toMatchObject({ locationType: "remote", projectId: null });
});

test("project_manager retains all location choices for clock-in, activity and requests", async ({ page }) => {
  await mockDashboard(page, "project_manager");
  await expect(page.getByTestId("button-clock-in")).toHaveAccessibleName("Start Drive");
  await page.getByTestId("other-start").click();
  await expectLocations(page, "button-location", false);
  await page.getByTestId("button-location-on-site").click();
  await expect(page.getByTestId("button-clock-in")).toBeDisabled();
  await page.getByTestId("button-time-change-menu").click();
  await page.getByTestId("menu-item-late-clock-in").click();
  await expectLocations(page, "button-request-location", false);
  await expect(page.getByTestId("button-submit-request")).toBeDisabled();
  await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
  await page.getByTestId("button-time-change-menu").click();
  await page.getByTestId("menu-item-record-day").click();
  await expectLocations(page, "button-manual-location", false);
  await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();

  // The same mocked role with an active entry also retains every switch option.
  await page.route("**/api/timeclock/time-entries/active", route => route.fulfill({ json: {
    id: "active-entry", userId: "test-user", locationType: "remote", projectId: null,
    clockInTime: new Date(Date.now() - 3600000).toISOString(), clockOutTime: null,
    breakMinutes: 0, breakStartTime: null,
  } }));
  await page.reload();
  await expectLocations(page, "button-switch", false);
});