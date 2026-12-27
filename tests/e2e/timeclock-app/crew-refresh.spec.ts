import { test, expect } from "@playwright/test";
import { getPayrollDateKey } from "../../../shared/timeclock/payroll-period";
import { login } from "../login";

test("an open crew screen picks up a remote correction without clocking in, even with no new unread messages", async ({ page }) => {
  await login(page, "tech@e2e.test");
  const today = getPayrollDateKey(new Date());
  let revision = 1;
  let feedReads = 0;
  let planReads = 0;
  const writes: string[] = [];
  await page.route("**/api/notifications", route => {
    feedReads++;
    return route.fulfill({ json: { items: [], unread: 0, crewSignal: "my-plan-" + revision } });
  });
  await page.route("**/api/timeclock/dispatch?mine=true", route => {
    planReads++;
    return route.fulfill({ json: { today, canPlan: false, stops: [
      { id: "first", date: today, projectName: "Taylor", revision, arrival: revision === 1 ? "09:00" : "10:30", status: "scheduled" },
    ] } });
  });
  page.on("request", r => {
    if (r.method() !== "GET" && r.url().includes("/api/timeclock/")) writes.push(r.url());
  });
  // Exercise the bell's existing foreground refresh without adding a schedule timer.
  // The route handler starts before the browser has received the bell's
  // response. Advancing its clock while that query is in flight can fold
  // two polls into one. Also avoid a rollover at Eastern midnight.
  await page.clock.install({ time: new Date(today + "T16:00:00Z") });
  const feedComplete = () => page.waitForResponse("**/api/notifications").then(response => response.finished());
  await Promise.all([feedComplete(), page.goto("/timeclock")]);
  const plan = page.getByTestId("today-stops");
  await expect(plan).toContainText("9:00 AM");
  await expect.poll(() => feedReads).toBeGreaterThan(0);
  const firstReads = planReads;
  const initial = feedReads;
  await Promise.all([feedComplete(), page.clock.fastForward(61_000)]);
  await expect.poll(() => feedReads).toBeGreaterThan(initial);
  expect(planReads).toBe(firstReads);
  revision++;
  await Promise.all([feedComplete(), page.clock.fastForward(61_000)]);
  await expect(plan).toContainText("10:30 AM");
  await expect(plan).toContainText("Updated");
  expect(planReads).toBe(firstReads + 1);
  expect(writes).toEqual([]);
});

test("a shift hint survives a stale first plan and retries failed checks without polling unchanged plans", async ({ page }) => {
  await login(page, "tech@e2e.test");
  const today = getPayrollDateKey(new Date());
  await page.clock.install({ time: new Date(today + "T16:00:00Z") });
  let revision = 1;
  let reads = 0;
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const shift = "**/api/timeclock/time-entries/active";
  const plan = page.getByTestId("today-stops");
  await page.route(shift, route => route.fulfill({
    body: "null", contentType: "application/json", headers: { "X-Crew-Signal": "plan-" + revision },
  }));
  await page.route("**/api/timeclock/dispatch?mine=true", async route => {
    const version = revision;
    const read = ++reads;
    if (read === 1) await held;
    if (read === 3) return route.fulfill({ status: 503, json: { error: "Try again" } });
    return route.fulfill({ json: { today, canPlan: false, stops: [
      { id: "first", date: today, projectName: "Taylor", revision: version,
        arrival: version === 1 ? "09:00" : "10:30", status: version === 3 ? "cancelled" : "scheduled" },
    ] } });
  });
  const tick = () => Promise.all([
    page.waitForResponse(shift).then(response => response.finished()), page.clock.fastForward(10_500),
  ]);

  try {
    await page.goto("/timeclock");
    await expect.poll(() => reads).toBe(1);
    revision = 2;
    await tick();
  } finally { release(); }
  await expect(plan).toContainText("10:30 AM");
  expect(reads).toBe(2);
  await tick();
  revision = 3;
  await tick();
  await expect(plan).toContainText("Refresh failed");
  expect(reads).toBe(3);
  await tick();
  await expect(plan).toContainText("Cancelled · Taylor");
  await expect(plan).not.toContainText("Refresh failed");
  expect(reads).toBe(4);
  await expect(page.getByRole("button", { name: "Start Drive" })).toBeEnabled();
});

for (const denied of [401, 403]) test(`shift ${denied} removes personal stops and receipts until access returns`, async ({ page }) => {
  await login(page, "tech@e2e.test");
  const today = getPayrollDateKey(new Date());
  await page.clock.install({ time: new Date(today + "T16:00:00Z") });
  const shift = "**/api/timeclock/time-entries/active";
  const plan = page.getByTestId("today-stops");
  const receipt = page.getByTestId("acknowledge-stop");
  let status = 200;
  let reads = 0;
  let writes = 0;
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  page.on("request", r => { if (r.url().endsWith("/dispatch/acknowledge")) writes++; });
  await page.route(shift, route => route.fulfill(status === 200
    ? { body: "null", contentType: "application/json", headers: { "X-Crew-Signal": "same" } }
    : { status, json: { error: "Unavailable" } }));
  await page.route("**/api/timeclock/dispatch?mine=true", async route => {
    const read = ++reads;
    if (read === 2) await held;
    return route.fulfill({ json: { today, canPlan: false, stops: [
      { id: "first", date: today, projectName: read === 3 ? "Current" : "Previous",
        revision: read, arrival: "09:00", status: "scheduled", canAcknowledge: true },
    ] } });
  });
  const tick = () => Promise.all([
    page.waitForResponse(shift).then(response => response.finished()), page.clock.fastForward(10_500),
  ]);
  await page.goto("/timeclock");
  await expect(plan).toContainText("Previous");
  await expect(receipt).toBeVisible();
  try {
    await page.evaluate(() => window.dispatchEvent(new Event("protech:crew-refresh")));
    await expect.poll(() => reads).toBe(2);
    status = denied;
    await tick();
    await expect(plan).toHaveCount(0);
    await expect(receipt).toHaveCount(0);
    await tick();
    await page.evaluate(() => window.dispatchEvent(new Event("protech:crew-refresh")));
    await expect(plan).toHaveCount(0);
    expect(reads).toBe(2);
    status = 200;
    await tick();
    await expect(plan).toContainText("Current");
  } finally { release(); }
  await tick();
  await expect(plan).toContainText("Current");
  await expect(plan).not.toContainText("Previous");
  expect(reads).toBe(3);
  expect(writes).toBe(0);
});
