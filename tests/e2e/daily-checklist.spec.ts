import { expect, test } from "@playwright/test";
import { MODULES } from "../../shared/modules";

test.use({ serviceWorkers: "block" });

const name =
  "Wireless access point with mounting bracket and power supply for the third floor";
const pickup = "Warehouse — counter next to the loading dock";

const jobId = "614f4952-0672-4f6c-9e98-b9c0177dcb19";
const jobLink = {
  module: "projects",
  recordId: "qa",
  coreProjectId: jobId,
  job: { id: jobId, name: "Oak Lane", number: "J-1", customerName: "Test" },
  canEdit: false,
};
const modules = MODULES.map((m) => ({ ...m, level: "manage" }));
const user = {
  id: "qa",
  name: "Tester",
  email: "tester@example.invalid",
  role: "admin",
  isAdmin: true,
  access: Object.fromEntries(modules.map((m) => [m.key, m.level])),
};

test.beforeEach(async ({ page, baseURL }) => {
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
    "/api/engineering/tests": { tasks: [] },
    "/api/modules": modules,
    "/api/inbox/count": { open: 0 },
    "/api/notifications": { items: [], unread: 0 },
    "/api/notifications/preferences": { categories: [] },
    "/api/projects/auth/user": user,
    "/api/projects/settings/features": {
      features: { ai_checklist: true, project_documents: true },
    },
    "/api/jobs/links/projects/qa": jobLink,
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
  await expect(id("daily-note-photos")).toHaveAttribute("href", `/photos/job-${jobId}`);
  await expect(id("daily-note-photos")).toHaveAttribute("target", "_blank");
  await expect(btn("CompanyCam")).toHaveCount(0);
  await expect(page.getByLabel("Photo library")).toBeAttached();
  const save = page.waitForRequest((request) =>
    request.method() === "PUT" && request.url().endsWith("/qa/daily-checklist"),
  );
  await btn("Post").click();
  expect((await save).postData()).not.toContain('"link":');
  await expect(page.getByRole("link", { name: "Legacy photo reference" })).toHaveCount(0);
  // The draft also contains this text. Escape is intentionally ignored during a save.
  const postedNote = page.getByRole("article").getByText("Ready for calibration", { exact: true });
  await expect(postedNote).toBeVisible();
  await expect(page.getByLabel("Add a comment")).toHaveValue("");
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
  await expect(postedNote).toBeVisible();
});

for (const reason of ["mismatched job", "no linked job", "no Photos access"]) {
  test(`Daily notes preserve legacy references without a Photos shortcut for ${reason}`, async ({ page }) => {
    if (reason === "no Photos access") {
      await page.route("**/api/auth/state", (route) => route.fulfill({
        json: { user: { ...user, access: { ...user.access, photos: "none" } } },
      }));
    } else {
      const link = reason === "no linked job"
        ? { ...jobLink, coreProjectId: null, job: null }
        : { ...jobLink, recordId: "another-project" };
      await page.route("**/api/jobs/links/projects/qa", (route) => route.fulfill({ json: link }));
    }
    const link = "https://app.companycam.com/projects/12345";
    const note = { id: "n", at: "2026-01-01", author: "Alex", text: "See photos", link };
    const task = {
      id: "audio", text: "Test the audio", done: false, steps: [], warning: "",
      comments: [note, { ...note, id: "bad", link: "https://companycam.com.invalid/" }],
    };
    const day = {
      date: "2027-02-04", revision: 1, intent: "", critical: "",
      crew: [{ id: "t", name: "Alex", summary: "", tasks: [task] }],
    };
    await page.route("**/api/projects/projects/qa/daily-checklist", (route) =>
      route.fulfill({ json: { days: [day], technicians: ["Alex"] } }),
    );
    await page.goto("/jobs/projects/qa");
    await expect(page.getByTestId("job-link-projects")).toBeVisible();
    await expect(page.getByTestId("link-project-photos")).toHaveCount(0);
    await page.getByTestId("button-toggle-technician-checklist").click();
    await page.getByRole("button", { name: "Notes for Test the audio" }).click();
    await expect(page.getByRole("link", { name: "Legacy photo reference" })).toHaveAttribute("href", link);
    await expect(page.getByTestId("daily-note-photos")).toHaveCount(0);
  });
}

test("A pending deposit permits planning but locks task completion", async ({page}) => {
  const step = { id: "step", text: "Test audio", done: false, comments: [] };
  const task = { id: "task", text: "Audio", done: false, warning: "", comments: [], steps: [step] };
  const day = {
    date: "2027-04-04", revision: 1, critical: "", intent: "",
    crew: [{id: "a", name: "Alex", summary: "", tasks: [task]}],
  };
  await page.route("**/api/projects/projects/qa/daily-checklist", route =>
    route.fulfill({ json: { days: [day], technicians: ["Alex"], workRelease: "pending_deposit" } }));
  await page.goto("/jobs/projects/qa");
  await page.getByTestId("button-toggle-technician-checklist").click();
  await expect(page.getByText("Draft plan · Deposit pending")).toBeVisible();
  await expect(page.getByRole("button", {name:"Edit", exact:true})).toBeEnabled();
  await expect(page.getByRole("checkbox", {name: "Audio", exact:true})).toBeDisabled();
  await expect(page.getByRole("checkbox", {name: "Test audio", exact:true})).toBeDisabled();
});
