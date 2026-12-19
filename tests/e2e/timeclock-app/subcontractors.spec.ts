// Ported from the Replit app's own Playwright test (subcontractors.spec.ts). The app's API is answered by the test (as in the
// app's version); ProTech OS serves the page at /timeclock and the app's API under /api/timeclock, so routes and
// paths gain that prefix and the test signs in to ProTech OS first. Desktop project only (the tests set their
// own phone or desktop sizes).
import { signInForAppTest } from "./sign-in";
import { test, expect, type Page } from "@playwright/test";

test.beforeEach(signInForAppTest);

async function mockWorkers(page: Page, includeArchived = false) {
  const admin = { id: "admin", role: "admin", username: "admin", displayName: "Office Admin", employmentType: "employee", isActive: true };
  const employee = { id: "employee", role: "technician", username: "morgan", displayName: "Morgan Field", email: "morgan@example.test", employmentType: "employee", isActive: true };
  const subcontractor = { id: "sub", role: null, username: null, password: null, email: null, displayName: "Riley Audio", vendorCompany: "Signal Install", employmentType: "subcontractor", loginEnabled: false, hourlyRate: 47.25, endDate: null, isActive: true };
  const workers = [admin, employee, subcontractor];
  if (includeArchived) workers.push({ ...employee, id: "former", displayName: "Former Employee", isActive: false });
  const writes: { method: string; path: string; body: Record<string, unknown> | null }[] = [];
  await page.route("**/api/timeclock/**", async route => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace(/^\/api\/timeclock\//, "/api/");
    const method = request.method();
    let data: unknown = [];
    if (path === "/api/auth/me") data = admin;
    if (path === "/api/admin/users" || path === "/api/time-adjustment/users") data = workers;
    if (path === "/api/time-entries/active") data = null;
    if (path === "/api/admin/time-entries" && includeArchived) {
      const start = new Date(new URL(request.url()).searchParams.get("weekStart")!);
      const project = { id: "job", name: "Oak Residence", address: "120 Oak Street, Grand Rapids, MI" };
      const shifts = [1, 2, 3].map((day, index) => {
        const time = new Date(start);
        time.setUTCDate(time.getUTCDate() + day);
        time.setUTCHours(14, 0, 0, 0);
        const user = workers[index === 0 ? 3 : 1];
        const address = ["44 South Bridge Avenue, Grand Rapids, MI", "127 Oak St", "Warehouse"][index];
        return {
          id: "shift-" + day, userId: user.id, user, locationType: index === 2 ? "warehouse" : "on-site",
          clockInTime: time.toISOString(), clockOutTime: new Date(+time + (4 + index) * 3600000).toISOString(),
          breakMinutes: 0, project: index === 2 ? null : project, projectId: index === 2 ? null : project.id,
          address, latitude: 42.97, longitude: -85.67,
          projectCheck: index === 2 ? undefined : { status: index ? "near" : "outside", distanceMiles: index ? 0.1 : 3.72, detectedAddress: address, address: index ? project.address : address },
        };
      });
      const earlier = new Date(+new Date(shifts[1].clockInTime) - 6 * 60000);
      shifts.push({
        ...shifts[1], id: "previous", projectId: "other",
        project: { id: "other", name: "Hill Residence", address: "13 Hill St, Grand Rapids, MI" },
        address: "42.97000, -85.67000", clockInTime: earlier.toISOString(), clockOutTime: shifts[1].clockInTime,
        projectCheck: { status: "outside", distanceMiles: 3.72, detectedAddress: "", address: "" },
      });
      data = new URL(request.url()).searchParams.has("locations")
        ? Object.fromEntries(shifts.map(({ id, projectCheck }) => [id, projectCheck]))
        : shifts.map(({ projectCheck, ...entry }) => entry);
    }
    if (path === "/api/pto") data = { year: 2026, balances: [], sickBalances: [], requests: [] };
    if (path === "/api/calendar/status") data = { connected: false };
    if (path === "/api/admin/pay-settings") data = {
      today: "2026-12-17",
      employees: [{ userId: employee.id, name: employee.displayName, hourlyRate: null, profiles: [], version: "v1" }],
    };
    if (path === "/api/admin/pay-runs") data = {
      today: "2026-12-17", runs: [],
      ledger: includeArchived ? [{
        id: "old", name: "Former Employee", userId: "former", archived: true, legacy: true,
        start: "2026-11-22", end: "2026-12-05", provider: "wise", status: "unverified",
        regularMinutes: 480, overtimeMinutes: 0, ptoMinutes: 0, sickMinutes: null, grossCents: 20000,
        netCents: null, deductionsCents: null, reference: null, payDate: null, approvedAt: null, note: null,
      }] : [],
    };
    if (method !== "GET") {
      const body = request.postData() ? request.postDataJSON() : null;
      writes.push({ method, path, body });
      if (path === "/api/admin/users" && method === "POST") {
        const created = { ...subcontractor, ...body, id: "created" };
        workers.push(created);
        data = created;
      }
      if (path === "/api/admin/users/sub") {
        if (method === "DELETE") subcontractor.isActive = false;
        if (method === "PATCH") Object.assign(subcontractor, body);
        data = subcontractor;
      }
      if (path === "/api/admin/users/sub/reactivate") subcontractor.isActive = true;
    }
    await route.fulfill({ json: data });
  });
  return writes;
}

test("adds a tracking-only subcontractor without credentials or an employee role", async ({ page }) => {
  const writes = await mockWorkers(page);
  await page.goto("/timeclock/admin/users");
  await page.getByTestId("button-add-subcontractor").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("No sign-in");
  await expect(dialog.getByTestId("input-password")).toHaveCount(0);
  await expect(dialog.getByRole("group", { name: "Optional details" }).getByLabel("End date")).toBeVisible();
  await expect(dialog.locator("input").nth(1)).toHaveAttribute("data-testid", "input-subcontractor-rate");
  await page.getByTestId("input-subcontractor-name").fill("Casey Install");
  await page.getByTestId("input-subcontractor-rate").fill("0");
  await page.getByTestId("button-save-subcontractor").click();
  await expect(dialog).not.toBeVisible();
  expect(writes).toContainEqual({
    method: "POST", path: "/api/admin/users",
    body: { employmentType: "subcontractor", displayName: "Casey Install", email: null, vendorCompany: null, hourlyRate: 0, endDate: null },
  });
});

test("filters, edits, archives and reactivates without granting sign-in", async ({ page }) => {
  const writes = await mockWorkers(page);
  await page.goto("/timeclock/admin/users");
  await expect(page.getByTestId("row-user-sub")).toContainText("Subcontractor");
  await page.getByTestId("select-worker-type").click();
  await page.getByRole("option", { name: "Subcontractors", exact: true }).click();
  await expect(page.getByTestId("row-user-employee")).toHaveCount(0);
  await page.getByTestId("button-edit-user-sub").click();
  await expect(page.getByTestId("input-subcontractor-rate")).toHaveValue("47.25");
  await page.getByTestId("input-subcontractor-vendor").fill("Signal Partners");
  await page.getByTestId("button-save-subcontractor").click();
  await expect(page.getByRole("dialog")).not.toBeVisible();
  const patch = writes.find(w => w.method === "PATCH");
  expect(patch?.body).not.toHaveProperty("role");
  expect(patch?.body).not.toHaveProperty("loginEnabled");
  await page.getByTestId("button-delete-user-sub").click();
  await expect(page.getByRole("alertdialog")).toContainText("time history is preserved");
  await page.getByTestId("button-confirm-delete-user").click();
  await page.getByRole("button", { name: /Show 1 archived/ }).click();
  await page.getByTestId("button-reactivate-user-sub").click();
  await expect(page.getByTestId("row-user-sub")).toContainText("No sign-in");
  expect(writes.some(w => w.path === "/api/admin/users/sub/reactivate" && w.method === "POST")).toBeTruthy();
});

// ProTech OS (D-07): the app's test checked the employee form (username, password, role). Employees now come
// from ProTech OS: Add User explains where, sends nothing, and the edit form has no password field.
test("employee creation points to ProTech OS and never sends a password", async ({ page }) => {
  const writes = await mockWorkers(page);
  await page.goto("/timeclock/admin/users");
  await page.getByTestId("button-add-user").click();
  await expect(page.getByTestId("panel-add-user-protech")).toBeVisible();
  await expect(page.getByTestId("input-password")).toHaveCount(0);
  await expect(page.getByTestId("input-username")).toHaveCount(0);
  expect(writes).toHaveLength(0);
});

test("manual entry labels subcontractors while payroll excludes them", async ({ page }) => {
  await mockWorkers(page);
  await page.goto("/timeclock/admin/reports");
  await page.getByTestId("report-all-workers").click();
  await page.getByTestId("button-admin-add-entry").click();
  await page.getByTestId("select-manual-user").click();
  await expect(page.getByRole("option", { name: /Riley Audio · Subcontractor/ })).toBeVisible();
  await page.goto("/timeclock/admin/paychecks");
  await expect(page.getByTestId("button-add-recipient")).toHaveCount(0);
  await page.getByTestId("link-pay-settings").click();
  await expect(page.getByTestId("pay-worker-employee")).toContainText("Morgan Field");
  await expect(page.getByTestId("card-pay-settings")).not.toContainText("Riley Audio");
});

test("mobile cards safely render nullable usernames and emails", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await mockWorkers(page);
  await page.goto("/timeclock/admin/users");
  const card = page.getByTestId("card-user-sub");
  await expect(card).toBeVisible();
  await expect(card).toContainText("Subcontractor · No sign-in");
  await page.getByTestId("button-edit-user-mobile-sub").click();
  await expect(page.getByRole("dialog")).toContainText("Tracking only");
  await expect(page.getByTestId("input-subcontractor-email")).toHaveValue("");
});

test("archived employees are recoverable without offering new work, leave or payroll actions", async ({ page }) => {
  const writes = await mockWorkers(page, true);
  await page.goto("/timeclock/admin/users");
  await page.getByRole("button", { name: "Show 1 archived" }).click();
  await expect(page.getByTestId("button-reactivate-user-former")).toBeVisible();
  await expect(page.getByTestId("row-user-former").getByRole("button")).toHaveCount(1);
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(page.getByTestId("button-reactivate-user-mobile-former")).toBeVisible();
  await expect(page.getByTestId("card-user-former").getByRole("button")).toHaveCount(1);
  await page.goto("/timeclock/admin/reports");
  await page.getByTestId("report-all-workers").click();
  await page.getByTestId("select-user-filter").click();
  await expect(page.getByRole("option", { name: "Morgan Field" })).toBeVisible();
  await expect(page.getByRole("option", { name: "Former Employee" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.getByTestId("button-admin-add-entry").click();
  await page.getByTestId("select-manual-user").click();
  await expect(page.getByRole("option", { name: "Morgan Field" })).toBeVisible();
  await expect(page.getByRole("option", { name: "Former Employee" })).toHaveCount(0);
  await page.goto("/timeclock/admin/paychecks");
  await expect(page.getByTestId("filter-pay-worker")).not.toContainText("Former Employee");
  await page.getByTestId("tab-ledger").click();
  await expect(page.getByTestId("filter-pay-worker")).not.toContainText("Former Employee");
  await expect(page.getByTestId("link-pay-settings")).toHaveAttribute("href", "/timeclock/settings?section=payroll");
  const old = page.getByTestId("ledger-old");
  await old.getByText("Former Employee").click();
  await expect(old).toContainText("Archived");
  await expect(old.getByText("8h regular")).toBeVisible();
  await expect(old.getByRole("button")).toHaveCount(0);
  await page.getByTestId("link-pay-settings").click();
  await expect(page.getByTestId("edit-pay-employee")).toBeVisible();
  await expect(page.getByTestId("edit-pay-former")).toHaveCount(0);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  expect(writes).toHaveLength(0);
});

test("reports align daily columns and distinguish nearby and distant clock-ins", async ({ page }) => {
  await mockWorkers(page, true);
  await page.setViewportSize({ width: 1440, height: 1050 });
  await page.goto("/timeclock/admin/reports");
  await page.getByTestId("report-all-workers").click();
  const days = page.getByTestId(/^button-toggle-day-/);
  await expect(days).toHaveCount(3);
  for (const day of await days.all()) await day.click();
  const first = page.getByTestId("row-report-entry-shift-1");
  await expect(first).toContainText("Former Employee");
  await expect(page.getByTestId("link-address-shift-1")).toHaveClass(/text-yellow-/);
  await expect(page.getByTestId("link-address-shift-1")).toContainText("44 South Bridge");
  await expect(page.getByTestId("link-address-shift-2")).toContainText("120 Oak Street");
  await expect(page.getByTestId("link-address-shift-2")).toHaveClass(/text-green-/);
  const previous = page.getByTestId("link-address-previous");
  await expect(previous).toHaveText("");
  await previous.click();
  await expect(page.getByRole("dialog")).toContainText("3.72 mi from project");
  await expect(page.getByRole("dialog")).toContainText("Clock-ins 6 min apart");
  await expect(page.getByRole("dialog")).not.toContainText(/42.97|Review/);
  await page.keyboard.press("Escape");
  const columns = (day: number) => page.getByTestId("row-report-entry-shift-" + day)
    .getByRole("cell").evaluateAll(cells => cells.map(cell => Math.round(cell.getBoundingClientRect().x)));
  const positions = await columns(1);
  expect(positions).toHaveLength(6);
  expect(await columns(2)).toEqual(positions);
  expect(await columns(3)).toEqual(positions);
  await page.getByTestId("select-user-filter").click();
  await expect(page.getByRole("option", { name: /Riley Audio/ })).toBeVisible();
  await expect(page.getByRole("option", { name: "Former Employee" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 375, height: 812 });
  await expect(page.getByTestId("link-address-mobile-shift-1")).toHaveClass(/text-yellow-/);
  const pin = page.getByTestId("link-address-mobile-shift-2");
  await expect(pin).toHaveText("");
  await expect(first).not.toContainText(/Review|Grand Rapids/);
  await pin.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("0.10 mi from project");
  await expect(dialog).toContainText("127 Oak St");
  await expect(dialog).toContainText("120 Oak Street");
  await expect(dialog).not.toContainText(/Grand Rapids|42.97|Review/);
  await expect(dialog.getByRole("link")).toHaveAttribute("href", /42.97%2C-85.67/);
});
