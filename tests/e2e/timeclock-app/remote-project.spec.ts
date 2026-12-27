import { test, expect, type Page } from "@playwright/test";
import { login } from "../login";

const project = { id: "oak", name: "Oak House", address: "12 Oak Street", status: "active" };

async function openClock(page: Page, active = false) {
  await login(page, "admin@e2e.test");
  const writes: Record<string, unknown>[] = [];
  await page.route("**/api/timeclock/**", async route => {
    const path = new URL(route.request().url()).pathname.replace("/api/timeclock", "");
    const activeEntry = {
      id: "entry", userId: "tech", locationType: "remote", projectId: "oak", project,
      clockInTime: new Date().toISOString(), clockOutTime: null, notes: "[installation]",
    };
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON();
      writes.push(body);
      const entry = { ...activeEntry, ...body, id: "next" };
      return route.fulfill({ json: path === "/time-entries/switch" ? { entry, previousEntry: activeEntry } : entry });
    }
    if (path === "/time-entries/active") return route.fulfill({ json: active ? activeEntry : null });
    if (path === "/auth/me") return route.fulfill({ json: { id: "tech", username: "Test", role: "manager" } });
    if (path === "/projects") return route.fulfill({ json: [project, { ...project, id: "archived", status: "archived" }] });
    return route.fulfill({ json: [] });
  });
  await page.goto("/timeclock");
  return writes;
}

async function programming(page: Page, prefix: string) {
  const field = page.getByTestId(prefix + "-work-type");
  await field.click();
  await page.locator("[data-choice-panel]").getByText("Programming", { exact: true }).click();
  await expect(field).toHaveValue("programming");
}

test("remote clock-in keeps the category with the selected job, independently of notes", async ({ page }) => {
  const writes = await openClock(page);
  const id = (name: string) => page.getByTestId(name);
  await expect(id("button-clock-in")).toBeEnabled();
  await id("button-project-trigger").click();
  await expect(id("button-project-archived")).toHaveCount(0);
  await id("input-project-search").press("Escape");
  await expect(id("input-project-search")).toHaveCount(0);
  await id("button-project-trigger").click();
  await id("input-project-search").fill("Oak");
  await id("button-project-oak").click();
  await programming(page, "clock");
  await id("checkbox-add-notes").click();
  await id("input-notes").fill("New scenes");
  await id("button-project-trigger").click();
  await id("button-project-clear").click();
  await expect(id("clock-work-type")).toHaveCount(0);
  await id("button-project-trigger").click();
  await id("button-project-oak").click();
  await expect(id("clock-work-type")).toHaveValue("");
  await programming(page, "clock");
  await id("button-clock-in").click();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0]).toMatchObject({ locationType: "remote", projectId: "oak", notes: "[programming] New scenes" });
  expect(writes[0].address).not.toBe(project.address);
});

test("a change of task can start a new block on the same remote project", async ({ page }) => {
  const writes = await openClock(page, true);
  await expect(page.getByTestId("banner-clocked-in")).toContainText(project.name);
  await expect(page.getByTestId("banner-clocked-in")).not.toContainText(project.address);
  await page.getByTestId("button-switch-remote-project").click();
  await page.getByTestId("switch-project-oak").click();
  await expect(page.getByTestId("button-confirm-switch")).toBeDisabled();
  await programming(page, "switch");
  await page.getByTestId("button-confirm-switch").click();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0]).toMatchObject({ locationType: "remote", projectId: "oak", notes: "[programming]", currentEntryId: "entry" });
  expect(writes[0].address).toBeUndefined();
});

test("new remote time requests can include an optional project and work type", async ({ page }) => {
  const writes = await openClock(page);
  for (const [prefix, menu, submit] of [
    ["request", "late-clock-in", "button-submit-request"],
    ["manual", "record-day", "button-manual-submit"],
  ]) {
    await page.getByTestId("button-time-change-menu").click();
    await page.getByTestId("menu-item-" + menu).click();
    await page.getByTestId("button-" + prefix + "-project-trigger").click();
    await page.getByTestId("button-" + prefix + "-project-oak").click();
    await programming(page, prefix);
    await page.getByTestId(submit).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect.poll(() => writes.length).toBe(prefix === "request" ? 1 : 2);
    expect(writes.at(-1)).toMatchObject({ locationType: "remote", projectId: "oak", notes: "[programming]" });
    expect(writes.at(-1)?.address).not.toBe(project.address);
  }
});
