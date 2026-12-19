// Ported from the Replit app's own Playwright test (manual-entry-fit.spec.ts). The app's API is answered by the test (as in the
// app's version); ProTech OS serves the page at /timeclock and the app's API under /api/timeclock, so routes and
// paths gain that prefix and the test signs in to ProTech OS first. Desktop project only (the tests set their
// own phone or desktop sizes).
import { signInForAppTest } from "./sign-in";
import { test, expect } from "@playwright/test";

test.beforeEach(signInForAppTest);

for (const width of [320, 393, 471]) {
  test(`manual entry fields fit within the dialog at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 850 });
    await page.route("**/api/timeclock/**", route => {
      const path = new URL(route.request().url()).pathname.replace(/^\/api\/timeclock\//, "/api/");
      let data: unknown = [];
      if (path === "/api/auth/me") data = { id: "admin", role: "admin", username: "Admin" };
      if (path.endsWith("/users")) data = [{ id: "tech", role: "technician", username: "A very long employee name for mobile layout testing" }];
      if (path === "/api/projects") data = [{ id: "project", name: "Long project name for narrow mobile screens", address: "1416 North Street, Philadelphia, Pennsylvania, USA", isActive: true }];
      if (path === "/api/time-entries/active") data = null;
      return route.fulfill({ json: data });
    });
    await page.goto(`/timeclock/admin/reports`);
    await page.getByTestId("report-all-workers").click();
    await page.getByTestId("button-admin-add-entry").click();
    const dialog = page.getByRole("dialog", { name: "Add Manual Time Entry" });
    await expect(dialog).toBeVisible();
    await page.getByTestId("select-manual-user").click();
    await page.getByRole("option").first().click();
    await page.getByTestId("button-manual-location-warehouse").click();
    await expect(dialog).toHaveCSS("opacity", "1");
    const overflow = await dialog.evaluate(el => {
      const box = el.getBoundingClientRect();
      return {
        outside: box.left < 0 || box.right > innerWidth,
        fields: Array.from(el.querySelectorAll("input, textarea, button, [role=combobox]")).filter(field => {
          const rect = field.getBoundingClientRect();
          return rect.width > 0 && (rect.left < box.left || rect.right > box.right + 1);
        }).map(field => field.getAttribute("data-testid") || field.tagName),
        scroll: el.scrollWidth > el.clientWidth + 1,
      };
    });
    expect(overflow).toEqual({ outside: false, fields: [], scroll: false });
    await page.getByTestId("input-manual-date").fill("2026-10-03");
    await page.getByTestId("input-manual-start").fill("09:00");
    await page.getByTestId("input-manual-end").fill("17:00");
    await expect(page.getByTestId("button-manual-submit")).toBeEnabled();
  });
}