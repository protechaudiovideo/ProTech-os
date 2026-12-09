// Ported from the Replit app's own Playwright test (quickbooks-removed.spec.ts). The app's API is answered by the test (as in the
// app's version); ProTech OS serves the page at /timeclock and the app's API under /api/timeclock, so routes and
// paths gain that prefix and the test signs in to ProTech OS first. Desktop project only (the tests set their
// own phone or desktop sizes).
import { signInForAppTest } from "./sign-in";
import { test, expect } from "@playwright/test";

test.beforeEach(signInForAppTest);

test("admin menu no longer offers QuickBooks and the old page is unavailable", async ({ page }) => {
  await page.route("**/api/timeclock/**", async route => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api\/timeclock\//, "/api/");
    let data: unknown = [];
    if (path === "/api/auth/me") data = { id: "test-admin", username: "Test Admin", role: "admin" };
    if (path === "/api/time-entries/active") data = null;
    await route.fulfill({ json: data });
  });

  await page.goto(`/timeclock/`);
  const userMenuTrigger = page.getByTestId("button-user-menu");
  await expect(userMenuTrigger).toBeVisible();
  await userMenuTrigger.click();
  await expect(page.getByRole("menuitem", { name: /quickbooks/i })).toHaveCount(0);

  await page.goto(`/timeclock/admin/quickbooks`);
  await expect(page.getByText("404 Page Not Found")).toBeVisible();
});