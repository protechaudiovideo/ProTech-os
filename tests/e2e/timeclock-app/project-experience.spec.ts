// Ported from the Replit app's own Playwright test (project-experience.spec.ts). The app's API is answered by the test (as in the
// app's version); ProTech OS serves the page at /timeclock and the app's API under /api/timeclock, so routes and
// paths gain that prefix and the test signs in to ProTech OS first. Desktop project only (the tests set their
// own phone or desktop sizes).
import { signInForAppTest } from "./sign-in";
import { test, expect, type Page } from "@playwright/test";

test.beforeEach(signInForAppTest);

const projects = [
  { id: "test-job-a", name: "Legacy job title", clientName: "Acme Client", address: "123 Main Street, Pittsburgh, PA", status: "active" },
  { id: "test-job-b", name: "Other job", clientName: "Beta Client", address: "456 Oak Street, Pittsburgh, PA", status: "active" },
];

test.beforeEach(async ({ page }) => {
  // All API requests are mocked: these tests never create projects or time entries.
  await page.route("**/api/timeclock/**", async route => {
    const path = new URL(route.request().url()).pathname.replace(/^\/api\/timeclock\//, "/api/");
    let data: unknown = [];
    if (path === "/api/auth/me") data = { id: "test-admin", role: "admin", username: "test-admin", firstName: "Test", lastName: "Admin", email: "test@example.invalid" };
    if (path.includes("projects")) data = projects;
    if (path === "/api/time-entries/active") data = null;
    if (path === "/api/geocode/autocomplete") data = [{ formattedAddress: "123 Main Street, Pittsburgh, PA", displayName: "123 Main Street, Pittsburgh, PA", placeId: "test-place", latitude: 0, longitude: 0 }];
    await route.fulfill({ json: data });
  });
});

test("home selection collapses and allows changing or cancelling", async ({ page }) => {
  await page.goto(`/timeclock/`);
  await page.getByTestId("button-location-on-site").click();
  await page.getByTestId("input-project-search").fill("123 Main");
  const job = page.getByTestId("button-project-test-job-a");
  await expect(job).toContainText("Acme Client");
  await expect(job).toContainText("123 Main Street");
  await job.click();
  const selected = page.getByTestId("button-project-selected");
  await expect(selected).toContainText("Acme Client");
  await expect(selected).toContainText("123 Main Street");
  await expect(page.getByTestId("input-project-search")).toHaveCount(0);
  await expect(job).toHaveCount(0);
  await page.getByTestId("button-project-change").click();
  await expect(page.getByTestId("input-project-search")).toHaveValue("");
  await expect(job).toHaveAttribute("aria-pressed", "true");
  await job.click();
  await expect(page.getByTestId("input-project-search")).toHaveCount(0);
  await page.getByTestId("button-project-change").click();
  await page.getByTestId("button-project-test-job-b").click();
  await expect(selected).toContainText("Beta Client");
  await expect(selected).toContainText("456 Oak Street");
  await expect(page.getByTestId("input-project-search")).toHaveCount(0);
  await page.getByTestId("button-project-change").click();
  await page.getByTestId("input-project-search").fill("wrong");
  await page.getByTestId("button-project-change").click();
  await expect(selected).toContainText("Beta Client");
  await expect(page.getByTestId("input-project-search")).toHaveCount(0);
});

async function mockTechnician(page: Page) {
  await page.setViewportSize({ width: 393, height: 844 });
  await page.route("**/api/timeclock/auth/me", route => route.fulfill({
    json: { id: "test-tech", role: "technician", username: "test-tech", firstName: "Test", lastName: "Tech" },
  }));
  await page.route("**/api/timeclock/settings/require-project", route => route.fulfill({ json: { requireProject: true } }));
  await page.route("**/api/timeclock/projects", route => route.fulfill({ json: [
    ...projects,
    { ...projects[0], id: "duplicate", selectable: false, selectionIssue: "Duplicate" },
    { ...projects[1], id: "archived", status: "archived" },
  ] }));
}

test("technician must choose an eligible client and site instead of creating a job", async ({ page }) => {
  await mockTechnician(page);
  const writes: string[] = [];
  page.on("request", request => {
    if (request.method() === "POST" && request.url().includes("/api/timeclock/")) writes.push(request.url());
  });
  await page.goto("/timeclock/");
  await page.getByTestId("other-start").click();
  await page.getByTestId("button-location-on-site").click();
  const search = page.getByTestId("input-project-search");
  const job = page.getByTestId("button-project-test-job-a");
  await expect(job).toBeVisible();
  await expect(page.getByTestId("button-project-duplicate")).toHaveCount(0);
  await expect(page.getByTestId("button-project-archived")).toHaveCount(0);
  await search.fill("unknown client");
  await search.press("Enter");
  await expect(page.getByText(/No matching jobs/)).toBeVisible();
  await expect(page.getByTestId("button-add-new-project")).toHaveCount(0);
  await expect(page.getByTestId("button-clock-in")).toBeDisabled();
  expect(writes).toEqual([]);

  await search.fill("acme");
  await expect(job).toContainText("123 Main Street");
  await expect(page.getByTestId("button-project-test-job-b")).toHaveCount(0);
  await search.fill("456 oak");
  await expect(job).toHaveCount(0);
  await page.getByTestId("button-project-test-job-b").click();
  const clockIn = page.waitForRequest("**/api/timeclock/time-entries/clock-in");
  await page.getByTestId("button-clock-in").click();
  expect((await clockIn).postDataJSON()).toMatchObject({ projectId: "test-job-b", locationType: "on-site" });
});

test("technician time changes cannot create a project or override the site address", async ({ page }) => {
  await mockTechnician(page);
  await page.goto("/timeclock/");
  for (const [menu, prefix] of [["late-clock-in", "request"], ["record-day", "manual"]]) {
    await page.getByTestId("button-time-change-menu").click();
    await page.getByTestId(`menu-item-${menu}`).click();
    await page.getByTestId(`button-${prefix}-location-on-site`).click();
    await expect(page.getByTestId(`button-${prefix}-project-test-job-a`)).toBeVisible();
    await expect(page.getByTestId(`button-${prefix}-project-duplicate`)).toHaveCount(0);
    await expect(page.getByTestId(`input-${prefix}-address`)).toHaveCount(0);
    await page.getByTestId(`input-${prefix}-project-search`).fill("unknown client");
    await expect(page.getByText(/No matching jobs/)).toBeVisible();
    await expect(page.getByTestId(/add-new-project/)).toHaveCount(0);
    await page.getByRole("dialog").getByRole("button", { name: "Close", exact: true }).click();
  }
});

test("technician switches only to eligible jobs and cannot override a clock-out address", async ({ page }) => {
  await mockTechnician(page);
  await page.route("**/api/timeclock/time-entries/active", route => route.fulfill({ json: {
    id: "active-test-entry", userId: "test-tech", locationType: "warehouse",
    clockInTime: new Date(Date.now() - 3600000).toISOString(), clockOutTime: null, breakMinutes: 0,
  } }));
  await page.goto("/timeclock/");
  await page.getByTestId("button-switch-on-site").click();
  await expect(page.getByTestId("switch-project-test-job-a")).toBeVisible();
  await expect(page.getByTestId("switch-project-duplicate")).toHaveCount(0);
  await page.getByTestId("button-time-change-menu").click();
  await page.getByTestId("menu-item-adjust-clock-out").click();
  await expect(page.getByTestId("button-submit-clock-out-request")).toBeVisible();
  await expect(page.getByTestId("input-clock-out-request-address")).toHaveCount(0);
});

test("admin new project address suggestions populate the field", async ({ page }) => {
  await page.goto(`/timeclock/admin/projects`);
  await page.getByTestId("button-add-project").click();
  await page.getByTestId("input-project-address").fill("123 Main");
  await page.getByTestId("suggestion-address-0").click();
  await expect(page.getByTestId("input-project-address")).toHaveValue("123 Main Street, Pittsburgh, PA");
  await expect(page.getByTestId("address-suggestions")).toHaveCount(0);
});

test("compact clock-in fits a phone viewport with optional notes", async ({ page }) => {
  // Conservative available height allowing for phone browser chrome.
  await page.setViewportSize({ width: 393, height: 700 });
  await page.goto(`/timeclock/`);
  const previewBannerClose = page.getByRole("button", { name: "Close banner", exact: true });
  if (await previewBannerClose.isVisible()) await previewBannerClose.click();
  // The app's own test predates its "PTO / Sick" link (button-location-leave), shown below the six types.
  const locations = page.locator('[data-testid^="button-location-"]:not([data-testid="button-location-leave"])');
  await expect(locations).toHaveText(["Drive Time", "Warehouse", "On-Site", "Service Call", "Remote", "Consultation"]);
  const first = await locations.nth(0).boundingBox();
  const second = await locations.nth(1).boundingBox();
  const third = await locations.nth(2).boundingBox();
  expect(first!.y).toBe(second!.y);
  expect(third!.y).toBeGreaterThan(first!.y);
  for (const location of await locations.all()) {
    const button = await location.evaluate(el => ({
      height: el.getBoundingClientRect().height,
      border: parseFloat(getComputedStyle(el).borderTopWidth),
      // The shared focus ring extends by a pixel. Measure the actual label and icon.
      fits: Array.from(el.children).every(child => {
        const bounds = el.getBoundingClientRect();
        const item = child.getBoundingClientRect();
        return item.left >= bounds.left && item.right <= bounds.right && child.scrollWidth <= child.clientWidth + 1;
      }),
    }));
    expect(button.height).toBeGreaterThanOrEqual(44);
    expect(button.border).toBeGreaterThan(0);
    expect(button.fits).toBe(true);
  }
  await expect(page.getByTestId("input-notes")).toHaveCount(0);
  const assertClockInVisible = async () => {
    const bounds = await page.getByTestId("button-clock-in").boundingBox();
    expect(bounds!.y).toBeGreaterThan(0);
    const viewportHeight = page.viewportSize()!.height;
    const card = (await page.getByTestId("card-clock-in").boundingBox())!;
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(viewportHeight);
    expect(card.y + card.height).toBeLessThanOrEqual(viewportHeight);
    expect(await page.locator("[data-shell-main]").evaluate(el => el.scrollTop)).toBe(0);
    expect(await page.getByTestId("page-timeclock").locator("main").evaluate(el => el.scrollTop)).toBe(0);
  };
  await assertClockInVisible();
  await page.getByTestId("button-location-on-site").click();
  await expect(page.getByTestId("button-location-on-site")).toHaveAttribute("aria-pressed", "true");
  await page.getByTestId("button-project-test-job-a").click();
  await expect(page.getByTestId("button-clock-in")).toBeEnabled();
  await assertClockInVisible();
  // On a short phone the footer may scroll, but Clock In must still fit above the bottom edge.
  await page.setViewportSize({ width: 320, height: 568 });
  await expect(page.getByTestId("button-project-change")).toHaveAccessibleName("Change project");
  await expect.poll(async () => {
    const clockIn = (await page.getByTestId("button-clock-in").boundingBox())!;
    const viewportHeight = page.viewportSize()!.height;
    return viewportHeight - (clockIn.y + clockIn.height);
  }).toBeGreaterThanOrEqual(0);
  await page.setViewportSize({ width: 393, height: 700 });
  await page.getByTestId("checkbox-add-notes").click();
  await page.getByTestId("input-notes").fill("Optional shift details");
  await page.getByTestId("checkbox-add-notes").click();
  await expect(page.getByTestId("input-notes")).toHaveCount(0);
  await assertClockInVisible();
  await page.getByTestId("checkbox-add-notes").click();
  await expect(page.getByTestId("input-notes")).toHaveValue("");
});

test("mobile dialog stays within the keyboard-reduced viewport", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/timeclock/admin/projects`);
  await page.getByTestId("button-add-project").click();
  await page.getByTestId("input-project-address").focus();
  // Emulate visualViewport shrinking without changing the layout viewport.
  await page.evaluate(() => {
    Object.defineProperty(window.visualViewport!, "height", { configurable: true, value: 380 });
    window.visualViewport!.dispatchEvent(new Event("resize"));
  });
  const dialog = page.getByRole("dialog");
  await expect(dialog).toHaveCSS("max-height", "356px");
  const bounds = await dialog.boundingBox();
  expect(bounds!.y).toBeGreaterThanOrEqual(0);
  expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(380);
});

test("address provider errors are visible instead of an empty list", async ({ page }) => {
  await page.route("**/api/timeclock/geocode/autocomplete?**", route => route.fulfill({
    status: 503, json: { message: "Address search is not configured." },
  }));
  await page.goto(`/timeclock/admin/projects`);
  await page.getByTestId("button-add-project").click();
  await page.getByTestId("input-project-address").fill("123 Main");
  await expect(page.getByRole("alert")).toContainText("Address search is not configured.");
});

test("reports fit mobile widths with long job names and selected filters", async ({ page }) => {
  const longProject = { ...projects[0], name: "LongProjectName".repeat(12), clientName: "Long Client Name ".repeat(12) };
  const user = { id: "test-admin", username: "LongTechnicianName".repeat(10), role: "admin", driveTimeAllowance: 45 };
  await page.route("**/api/timeclock/projects", route => route.fulfill({ json: [longProject] }));
  await page.route("**/api/timeclock/time-adjustment/users", route => route.fulfill({ json: [user] }));
  await page.route("**/api/timeclock/admin/time-entries?**", async route => {
    const date = new Date(new URL(route.request().url()).searchParams.get("weekStart")!);
    date.setHours(9);
    const end = new Date(date);
    end.setHours(17);
    await route.fulfill({ json: [{
      id: "test-long-entry", userId: user.id, user, projectId: longProject.id, project: longProject,
      locationType: "on-site", clockInTime: date.toISOString(), clockOutTime: end.toISOString(),
      address: "123 VeryLongStreetName".repeat(10), breakMinutes: 0,
    }] });
  });
  for (const width of [320, 393, 430, 768]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto(`/timeclock/admin/reports`);
    await page.getByTestId("report-all-workers").click();
    await expect(page.getByTestId("section-week-0")).toBeVisible();
    await page.getByTestId("select-project-filter").click();
    await page.getByTestId("select-project-filter-test-job-a").click();
    await expect(page.getByTestId("select-project-filter")).toContainText("Long Client Name");
    await page.getByTestId(/^button-toggle-day-/).click();
    await expect(page.getByTestId(`${width < 768 ? "card" : "row"}-report-entry-test-long-entry`)).toBeVisible();
    const overflow = await page.evaluate(() => ({
      document: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      main: document.querySelector("main")!.scrollWidth - document.querySelector("main")!.clientWidth,
      reports: document.querySelector('[data-testid="reports-page"]')!.scrollWidth - document.querySelector('[data-testid="reports-page"]')!.clientWidth,
    }));
    expect(overflow, `horizontal overflow at ${width}px`).toEqual({ document: 0, main: 0, reports: 0 });
    if (width === 393) {
      expect((await page.getByTestId("report-summary").boundingBox())!.height).toBeLessThan(300);
      expect((await page.getByTestId("week-summary-0").boundingBox())!.height).toBeLessThan(140);
      await expect(page.getByTestId("select-project-filter-search")).toBeHidden();
      await page.getByTestId("report-summary").scrollIntoViewIfNeeded();
      await page.screenshot({ path: "test-results/reports-mobile.png", fullPage: true });
    }
  }
});

test("leaving a time-change dialog releases page interaction", async ({ page }) => {
  test.setTimeout(60000);
  await page.setViewportSize({ width: 393, height: 700 });
  const completed = {
    id: "completed-test-entry", userId: "test-admin", locationType: "warehouse",
    clockInTime: new Date(Date.now() - 86400000).toISOString(),
    clockOutTime: new Date(Date.now() - 57600000).toISOString(), breakMinutes: 0,
  };
  await page.route(/\/api\/timeclock\/time-entries(?:[/?].*)?$/, route => route.fulfill({ json: [completed] }));
  for (const active of [false, true]) {
    await page.route("**/api/timeclock/time-entries/active", route => route.fulfill({
      json: active ? { ...completed, id: "active-test-entry", clockOutTime: null } : null,
    }));
  for (const item of [active ? "menu-item-adjust-clock-in" : "menu-item-late-clock-in", "menu-item-adjust-clock-out", "menu-item-record-day"]) {
    await page.goto(`/timeclock/`);
    await page.getByTestId("button-time-change-menu").click();
    await page.getByTestId(item).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.getByRole("dialog").getByRole("button", { name: "Close", exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.body).pointerEvents)).toBe("auto");
    await page.getByTestId("button-time-change-menu").click();
    await page.getByTestId(item).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    // Browser navigation may unmount a dialog without invoking its close button.
    await page.evaluate(() => {
      history.pushState(null, "", "/timeclock/admin/reports");
      dispatchEvent(new PopStateEvent("popstate"));
    });
    await page.getByTestId("report-all-workers").click();
    await expect(page.getByTestId("reports-page")).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect.poll(() => page.evaluate(() => getComputedStyle(document.body).pointerEvents)).toBe("auto");
    await page.getByTestId("button-date-picker").click();
    await expect(page.getByTestId("button-date-picker")).toHaveAttribute("aria-expanded", "true");
  }
  }
});

test("admin adjustment dialogs fit mobile and show selectable address suggestions", async ({ page }) => {
  test.setTimeout(60000);
  await page.route("**/api/timeclock/time-entries/active", route => route.fulfill({ json: {
    id: "active-test-entry", userId: "test-admin", locationType: "warehouse",
    clockInTime: new Date(Date.now() - 3600000).toISOString(), clockOutTime: null, breakMinutes: 0,
  } }));
  // Opt-in integration check uses real Places searches, never data-changing calls.
  if (process.env.TEST_LIVE_PLACES) {
    await page.route("**/api/timeclock/geocode/autocomplete?**", route => route.continue());
  }
  for (const width of [320, 393, 430]) {
    await page.setViewportSize({ width, height: 700 });
    for (const [menu, input] of [
      ["menu-item-adjust-clock-in", "input-request-address"],
      ["menu-item-adjust-clock-out", "input-clock-out-request-address"],
    ]) {
      await page.goto(`/timeclock/`);
      await page.getByTestId("button-time-change-menu").click();
      await page.getByTestId(menu).click();
      const dialog = page.getByRole("dialog");
      await expect(dialog).toBeVisible();
      const address = page.getByTestId(input);
      await address.fill("600 Grant Street");
      const suggestion = page.getByTestId("suggestion-address-0");
      await expect(suggestion).toBeVisible();
      const text = await suggestion.innerText();
      await suggestion.click();
      await expect(address).toHaveValue(text.trim());
      await dialog.getByRole("heading").click();
      await address.focus();
      await expect(suggestion).toBeVisible();
      // WebKit includes the decorative glass shadow in scrollWidth even
      // when overflow is visible. Check the form and actual scroll range.
      expect(await dialog.evaluate(el => {
        const bounds = el.getBoundingClientRect();
        el.scrollLeft = 1000;
        const clipped = Array.from(el.querySelectorAll("form, input, button, select, textarea, [role=option]"))
          .filter(control => {
            const box = control.getBoundingClientRect();
            return box.width && (box.left < bounds.left - 1 || box.right > bounds.right + 1);
          });
        return [el.scrollLeft, clipped.length];
      })).toEqual([0, 0]);
      const bounds = await dialog.boundingBox();
      expect(bounds!.x).toBeGreaterThanOrEqual(0);
      expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
      await suggestion.click();
      if (width === 393) await page.screenshot({ path: `test-results/${input}-mobile.png` });
      await dialog.getByRole("button", { name: "Close", exact: true }).click();
    }
  }
});
