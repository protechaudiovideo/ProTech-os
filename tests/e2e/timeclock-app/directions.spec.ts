import { expect, test } from "@playwright/test";
import { getPayrollDateKey } from "../../../shared/timeclock/payroll-period";
import { login } from "../login";

test("crew and clock-in directions follow the project without recording a shift or receipt", async ({ page, context }) => {
  await login(page, "tech@e2e.test");
  const today = getPayrollDateKey(new Date());
  const projects = [
    { id: "first", name: "Taylor", address: "12 Oak St\nUnit #2, Pittsburgh, PA", status: "active" },
    { id: "second", name: "Taylor", address: "34 Pine St", status: "active" },
    { id: "closed", name: "Closed", address: "10 Elm St", status: "archived" },
    { id: "unresolved", name: "Unresolved", address: "11 Elm St", status: "active", selectable: false },
    { id: "blank", name: "Missing", address: " ", status: "active" },
  ];
  const stops = projects.map((p, i) => ({ id: p.id, projectId: p.id, projectName: p.name, workerId: "tech",
    date: today, arrival: "1" + i + ":00", status: "scheduled", revision: 1, canAcknowledge: true }));
  stops.push({ ...stops[0], id: "cancelled", status: "cancelled" });
  await page.route("**/api/timeclock/dispatch?mine=true", r => r.fulfill({ json: { today, stops } }));
  await page.route("**/api/timeclock/projects", r => r.fulfill({ json: projects }));
  await page.route("**/api/timeclock/time-entries/active", r => r.fulfill({ json: null }));
  const writes: string[] = [];
  page.on("request", req => {
    if (req.method() !== "GET" && req.url().includes("/api/timeclock/")) writes.push(req.url());
  });
  const first = "https://www.google.com/maps/dir/?api=1&destination=12%20Oak%20St%2C%20Unit%20%232%2C%20Pittsburgh%2C%20PA&travelmode=driving&dir_action=navigate";
  const opened: string[] = [];
  await context.route("https://www.google.com/maps/**", r => {
    opened.push(r.request().url());
    return r.fulfill({ body: "Local directions fixture" });
  });
  const links = page.getByTestId("today-stops").getByRole("link", { name: /Directions to/ });
  for (const route of ["/", "/my-day", "/timeclock"]) {
    await page.goto(route);
    await expect(links).toHaveCount(1);
    await expect(links.first()).toHaveAttribute("href", first);
  }
  const popup = page.waitForEvent("popup");
  await links.first().click();
  await (await popup).close();
  expect(opened).toEqual([first]);
  await page.getByText("4 more stops today").click();
  await expect(links).toHaveCount(2);
  await expect(links.nth(1)).toHaveAttribute("href", /destination=34%20Pine%20St&/);
  await page.getByTestId("other-start").click();
  await page.getByTestId("button-location-on-site").click();
  await page.getByTestId("button-project-second").click();
  const selected = page.getByTestId("button-project-selected").getByRole("link");
  await expect(selected).toHaveAttribute("href", /destination=34%20Pine%20St&/);
  await page.getByTestId("button-project-change").click();
  await page.getByTestId("button-project-first").click();
  await expect(selected).toHaveAttribute("href", first);
  await context.setOffline(true);
  try {
    await expect(page.getByTestId("crew-offline")).toBeVisible();
    await expect(links).toHaveCount(0);
  } finally {
    await context.setOffline(false);
  }
  expect(writes).toEqual([]);
});
