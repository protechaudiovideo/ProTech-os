// Ported from the Replit app's own Playwright test (projects-mobile-delete.spec.ts). The app's API is answered by the test (as in the
// app's version); ProTech OS serves the page at /timeclock and the app's API under /api/timeclock, so routes and
// paths gain that prefix and the test signs in to ProTech OS first. Desktop project only (the tests set their
// own phone or desktop sizes).
import { signInForAppTest } from "./sign-in";
import { expect, test, type Page, type Route } from "@playwright/test";

test.beforeEach(signInForAppTest);

const longProject = {
  id: "project-long",
  name: "Legacy project",
  clientName: `Client${"UnbrokenName".repeat(20)}`,
  address: `123 ${"VeryLongUnbrokenStreet".repeat(18)}, Pittsburgh, PA`,
  status: "active",
};

const archivedProject = {
  id: "project-archived",
  name: "Archived project",
  clientName: "Archived Client",
  address: "456 Oak Street, Pittsburgh, PA",
  status: "archived",
};

async function mockApi(page: Page, projects = [longProject, archivedProject]) {
  let currentProjects = [...projects];
  await page.route("**/api/timeclock/**", async (route: Route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace(/^\/api\/timeclock\//, "/api/");

    if (path === "/api/auth/me") {
      return route.fulfill({
        json: {
          id: "test-admin",
          role: "admin",
          username: "test-admin",
          firstName: "Test",
          lastName: "Admin",
          email: "admin@example.invalid",
        },
      });
    }
    if (path === "/api/projects" && request.method() === "GET") {
      return route.fulfill({ json: currentProjects });
    }
    if (path.startsWith("/api/projects/") && path.endsWith("/time-entries")) {
      return route.fulfill({ json: { project: longProject, entries: [] } });
    }
    if (path.startsWith("/api/projects/") && request.method() === "DELETE") {
      currentProjects = currentProjects.filter(project => project.id !== path.split("/").at(-1));
      return route.fulfill({ status: 204, body: "" });
    }
    if (path === "/api/time-entries/active") return route.fulfill({ json: null });
    return route.fulfill({ json: [] });
  });
}

const projectsUrl = () => `/timeclock/admin/projects`;

test("projects and long content never overflow supported widths", async ({ page }) => {
  await mockApi(page);

  for (const width of [320, 393, 430, 768]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto(projectsUrl());
    await expect(page.getByTestId("projects-page")).toBeVisible();
    const projectContainer = width < 768
      ? page.getByTestId(`card-project-${longProject.id}`)
      : page.getByTestId(`row-project-${longProject.id}`);
    await expect(projectContainer).toContainText(longProject.clientName);

    const overflow = await page.evaluate(() => ({
      document: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      main: document.querySelector("main")!.scrollWidth - document.querySelector("main")!.clientWidth,
      page: document.querySelector('[data-testid="projects-page"]')!.scrollWidth
        - document.querySelector('[data-testid="projects-page"]')!.clientWidth,
    }));
    expect(overflow, `horizontal overflow at ${width}px`).toEqual({ document: 0, main: 0, page: 0 });
    if (width === 393) await page.screenshot({ path: "test-results/projects-mobile.png", fullPage: true });
  }
});

test("delete confirmation explains history protection and can be cancelled", async ({ page }) => {
  await mockApi(page);
  await page.setViewportSize({ width: 393, height: 844 });
  await page.goto(projectsUrl());

  await page.getByTestId(`project-actions-${longProject.id}`).click();
  await page.getByTestId(`button-delete-mobile-${longProject.id}`).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog).toContainText("Projects linked to time entries or requests cannot be deleted");
  await expect(dialog).toContainText("Archive the project instead to preserve its history");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId(`card-project-${longProject.id}`)).toBeVisible();
});

test("successful delete closes confirmation and removes project", async ({ page }) => {
  await mockApi(page);
  await page.setViewportSize({ width: 430, height: 844 });
  await page.goto(projectsUrl());

  await page.getByTestId(`project-actions-${archivedProject.id}`).click();
  await page.getByTestId(`button-delete-mobile-${archivedProject.id}`).click();
  await page.getByTestId("button-confirm-delete-project").click();
  await expect(page.getByRole("alertdialog")).toHaveCount(0);
  await expect(page.getByTestId(`card-project-${archivedProject.id}`)).toHaveCount(0);
  await expect(page.getByTestId(`card-project-${longProject.id}`)).toBeVisible();
});

test("409 delete error remains visible in the controlled confirmation", async ({ page }) => {
  await mockApi(page);
  await page.route(`**/api/timeclock/projects/${longProject.id}`, route => route.fulfill({
    status: 409,
    json: { message: "This project has linked time entries. Archive it to preserve history." },
  }));
  await page.setViewportSize({ width: 320, height: 844 });
  await page.goto(projectsUrl());

  await page.getByTestId(`project-actions-${longProject.id}`).click();
  await page.getByTestId(`button-delete-mobile-${longProject.id}`).click();
  await page.getByTestId("button-confirm-delete-project").click();
  await expect(page.getByRole("alertdialog")).toBeVisible();
  await expect(page.getByTestId("delete-project-error")).toContainText("409");
  await expect(page.getByTestId("delete-project-error")).toContainText("Archive it to preserve history");
  await expect(page.getByTestId(`card-project-${longProject.id}`)).toBeAttached();
});

test("hours dialog uses mobile cards without horizontal overflow", async ({ page }) => {
  await mockApi(page);
  await page.route(`**/api/timeclock/projects/${longProject.id}/time-entries`, route => route.fulfill({
    json: {
      project: longProject,
      entries: [{
        id: "entry-long",
        userId: "tech-long",
        projectId: longProject.id,
        locationType: "on-site",
        clockInTime: "2025-01-01T14:00:00.000Z",
        clockOutTime: "2025-01-01T22:00:00.000Z",
        breakMinutes: 30,
        user: {
          id: "tech-long",
          firstName: "Technician",
          lastName: "Long",
          displayName: `Technician${"UnbrokenName".repeat(15)}`,
        },
      }],
    },
  }));
  await page.setViewportSize({ width: 320, height: 700 });
  await page.goto(projectsUrl());
  await page.getByTestId(`button-hours-mobile-${longProject.id}`).click();

  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId("card-entry-entry-long")).toBeVisible();
  await expect(page.getByTestId("card-tech-TechnicianUnbrokenNameUnbrokenNameUnbrokenNameUnbrokenNameUnbrokenNameUnbrokenNameUnbrokenNameUnbrokenNameUnbrokenNameUnbrokenNameUnbrokenNameUnbrokenNameUnbrokenNameUnbrokenNameUnbrokenName")).toBeVisible();
  const overflow = await page.evaluate(() =>
    document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBe(0);
});