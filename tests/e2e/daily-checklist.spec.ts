import { expect, test } from "@playwright/test";
import { MODULES } from "../../shared/modules";

test.use({ serviceWorkers: "block" });

const name =
  "Wireless access point with mounting bracket and power supply for the third floor";
const pickup = "Warehouse — counter next to the loading dock";

test.beforeEach(async ({ page, baseURL }) => {
  const modules = MODULES.map((m) => ({ ...m, level: "manage" }));
  const user = {
    id: "qa",
    name: "Tester",
    email: "tester@example.invalid",
    role: "admin",
    isAdmin: true,
    access: Object.fromEntries(modules.map((m) => [m.key, m.level])),
  };
  const project = {
    id: "qa",
    name: "Oak Lane",
    scopeOfWork: "Media room installation",
    createdAt: "2026-01-01",
    customerName: "Test",
    status: "Active",
    totalItems: 2,
    stats: {},
  };
  const item = {
    id: "ap",
    projectId: project.id,
    location: "Third Floor",
    system: "Network",
    itemName: name,
    qtyRequired: 12,
    qtyOrdered: 1,
    pickupLocation1: null,
    installed: "No",
    lastUpdatedStatus1: "Stock",
  };
  const data: Record<string, unknown> = {
    "/api/auth/state": { user },
    "/api/modules": modules,
    "/api/inbox/count": { open: 0 },
    "/api/notifications": { items: [], unread: 0 },
    "/api/notifications/preferences": { categories: [] },
    "/api/projects/auth/user": user,
    "/api/projects/settings/features": {
      features: { ai_checklist: true, project_documents: true },
    },
    "/api/projects/projects": [project],
    "/api/projects/projects/qa": project,
    "/api/projects/projects/qa/items": [
      item,
      { ...item, id: "ups", itemName: "UniFi UPS 2U" },
    ],
    "/api/projects/projects/qa/comment-counts": {},
    "/api/projects/projects/qa/technician-checklist": {
      checklist: {
        id: "old",
        updatedAt: "2026-01-01",
        revision: 1,
        status: "draft",
        sections: [
          {
            id: "room",
            title: "Media room",
            why: "Verify the theater before handoff",
            tasks: [
              { id: "a", text: "Align the projector", completed: true },
              { id: "b", text: "Test the audio", completed: false },
            ],
          },
        ],
      },
    },
    "/api/projects/dropdown-options": [
      { id: "dock", type: "pickup_location", isActive: true, value: pickup },
    ],
  };
  const days = new Map<string, unknown>();
  await page.route("**/*", (route) => {
    const request = route.request();
    const { origin, pathname } = new URL(request.url());
    if (origin !== new URL(baseURL!).origin) return route.abort();
    if (!pathname.startsWith("/api/")) return route.continue();
    if (pathname === "/api/projects/projects/qa/daily-checklist") {
      if (request.method() === "PUT") {
        const day = request.postDataJSON();
        day.revision++;
        days.set(day.date, day);
        return route.fulfill({ json: day });
      }
      return route.fulfill({
        json: { days: [...days.values()], technicians: ["Alex", "Sam"] },
      });
    }
    return route.fulfill({ json: data[pathname] ?? [] });
  });
});

test("Daily plans keep the original, track work, comments, and separate dates", async ({
  page,
}, info) => {
  const btn = (name: string) => page.getByRole("button", { name, exact: true });
  const id = (key: string) => page.getByTestId(key);
  const open = async () => {
    await page.goto("/jobs/projects/qa");
    await id("button-toggle-technician-checklist").click();
  };
  await open();
  await page.getByLabel("Checklist date").fill("2027-02-04");
  await page.getByRole("button", { name: /Copy to / }).click();
  await expect(
    page.getByRole("checkbox", { name: "Align the projector" }),
  ).toBeChecked();
  await btn("Edit").click();
  await btn("Edit Unassigned").click();
  await page.getByLabel("Technician name").fill("Alex");
  await page
    .getByLabel("Responsibilities")
    .fill("Projector and sound calibration");
  await btn("Save").click();
  await btn("Done editing").click();
  await btn("Technician").click();
  await page.getByLabel("Technician name").fill("Sam");
  await btn("Save").click();
  await btn("Add task for Sam").click();
  await id("daily-text").fill("Label the rack");
  await id("daily-save").click();
  await btn("Day details").click();
  await page
    .getByLabel("Critical details")
    .fill("Confirm screen height before mounting the projector.");
  await btn("Save").click();
  await btn("Notes for Test the audio").click();
  await page.getByLabel("Add a comment").fill("Ready for calibration");
  await btn("CompanyCam").click();
  await page
    .getByLabel("CompanyCam link")
    .fill("https://app.companycam.com/projects/12345");
  await btn("Post").click();
  await expect(
    page.getByRole("link", { name: "View in CompanyCam" }),
  ).toBeVisible();
  await expect(
    page.getByText("Ready for calibration", { exact: true }),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(btn("Notes for Test the audio")).toBeVisible();
  await page.getByRole("checkbox", { name: "Test the audio" }).click();
  await expect(
    page.getByRole("checkbox", { name: "Media room" }),
  ).toBeChecked();
  await btn("Hide completed").click();
  await expect(btn("Notes for Test the audio")).toHaveCount(0);
  await page.getByLabel("Checklist date").fill("2027-02-05");
  await expect(page.getByText("No assignments for this day")).toBeVisible();
  await btn("Previous day").click();
  await expect(
    page.getByRole("checkbox", { name: "Test the audio" }),
  ).toBeChecked();
  await btn("Add task for Sam").click();
  await id("daily-text").fill("Temporary task");
  await id("daily-save").click();
  await btn("Edit").click();
  await btn("Delete Temporary task").click();
  await id("daily-confirm-delete").click();
  await expect(btn("Notes for Temporary task")).toHaveCount(0);
  await open();
  await btn("Notes for Test the audio").click();
  await expect(
    page.getByText("Ready for calibration", { exact: true }),
  ).toBeVisible();
});
