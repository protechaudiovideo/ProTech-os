import { test, expect, type Page } from "@playwright/test";
import { signInForAppTest } from "./sign-in";
test.beforeEach(signInForAppTest);

async function setup(page: Page) {
  const workers = ["Office Admin", "Mike Field", "Julian West", "Jean Lake", "Alman", "Taylor Hill", "Former"].map((displayName, index) => ({
    id: "worker-" + index, displayName, username: displayName.split(" ")[0], role: index === 0 ? "admin" : "technician",
    isActive: index !== 6, employmentType: index === 4 ? "subcontractor" : "employee",
  }));
  const project = { name:"Lake House", clientName:"Lake House", address:"12 Oak Street", id:"job", status:"active", selectable:true };
  let ids: string[] | null = null;
  const writes: any[] = [];
  await page.route("**/api/timeclock/**", async route => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname.replace("/api/timeclock", "");
    let json: unknown = [];
    if (path === "/auth/me") json = workers[0];
    if (path === "/time-adjustment/users" || path === "/admin/users") json = workers;
    if (path === "/projects") json = [project];
    if (path === "/report-workers") {
      if (request.method() === "PUT") ids = request.postDataJSON().ids;
      json = { ids };
    }
    if (path === "/admin/time-entries") {
      const start = new Date(url.searchParams.get("weekStart")!);
      json = [1,2,3,4].flatMap(day => [1,2,4].map(index => {
        const clock = new Date(start);
        clock.setUTCDate(clock.getUTCDate()+day);
        clock.setUTCHours(14,0);
        return { id: day+"-"+index, user:workers[index], userId: workers[index].id, projectId:project.id, project,
          clockInTime: clock.toISOString(), clockOutTime: new Date(+clock+8*3600000).toISOString(), breakMinutes:0, locationType:"on-site" };
      }));
    }
    if (path === "/admin/invoice-hours/preview") json = [{start:"09:00",projectId:"job",basis:"Mike Field and Julian West",conflict:false}];
    if (path === "/admin/invoice-hours") { writes.push(request.postDataJSON()); json = {count:1}; }
    if (path === "/time-entries/active") json = null;
    if (path === "/calendar/status") json = {connected:false};
    if (path === "/pto") json = {year:2026,balances:[],sickBalances:[],requests:[]};
    await route.fulfill({json});
  });
  return writes;
}

test("reports open on four active favorites, keep days closed, then compare a subset",async({page})=>{
  await page.setViewportSize({width:375,height:812});
  await setup(page);
  await page.goto("/timeclock/admin/reports");
  const dialog=page.getByTestId("report-worker-picker");
  await expect(dialog.getByRole("list",{name:"Favorites"}).getByRole("button")).toHaveCount(4);
  await expect(dialog).not.toContainText("Former");
  await expect(page.getByTestId("select-user-filter")).toHaveCount(0);
  await page.getByTestId("report-worker-worker-4").click();
  const days=page.getByTestId(/^button-toggle-day-/);
  await expect(days).toHaveCount(4);
  await expect(page.getByTestId(/^card-report-entry-/)).toHaveCount(0);
  await days.first().click();
  await expect(page.getByTestId(/^card-report-entry-/)).toHaveCount(1);
  await expect(page.getByTestId("card-report-entry-1-4")).toBeVisible();
  await page.getByTestId("select-user-filter").click();
  await page.getByRole("option",{name:/Choose multiple/}).click();
  await page.getByLabel("Mike Field").check();
  await page.getByRole("button",{name:"Show selected workers"}).click();
  await expect(days.first()).toHaveAttribute("aria-expanded","false");
  await days.first().click();
  await expect(page.getByTestId(/^card-report-entry-/)).toHaveCount(2);
});

test("worker favorites persist through settings and reopening Reports",async({page})=>{
  await setup(page);
  await page.goto("/timeclock/admin/reports");
  await page.getByTestId("link-report-favorites").click();
  const toggle=page.getByTestId("report-favorite-worker-5");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-pressed","true");
  await page.getByTestId("report-favorite-worker-1").click();
  await expect(page.getByTestId("report-favorite-worker-1")).toHaveAttribute("aria-pressed","false");
  await page.goto("/timeclock/admin/reports");
  await expect(page.getByTestId("report-worker-worker-5")).toBeVisible();
  await expect(page.getByTestId("report-worker-worker-1")).toHaveCount(0);
});

test("invoice preview requires explicit confirmation and preserves invoiced minutes after adjusting the start",async({page})=>{
  await page.setViewportSize({width:375,height:812});
  const writes=await setup(page);
  await page.goto("/timeclock/admin/reports");
  await page.getByTestId("report-worker-worker-4").click();
  await page.getByTestId("invoice-open").click();
  await expect(page.getByTestId("invoice-worker")).toHaveValue("worker-4");
  await page.getByTestId("invoice-file").setInputFiles({name:"Invoice-101.csv",mimeType:"text/csv",buffer:Buffer.from("Date,Hours\n2026-12-14,7.5")});
  await expect(page.getByTestId("invoice-start-0")).toHaveValue("09:00");
  const dialog=page.getByRole("dialog");
  await expect(dialog).toContainText("4:30 PM");
  await expect(dialog).toContainText("Julian West");
  expect(await dialog.evaluate(el=>el.scrollWidth>el.clientWidth+1)).toBeFalsy();
  await page.getByTestId("invoice-start-0").fill("08:30");
  await expect(dialog).toContainText("4:00 PM");
  await expect(page.getByTestId("invoice-save")).toBeDisabled();
  expect(writes).toHaveLength(0);
  await dialog.getByRole("checkbox").check();
  await page.getByTestId("invoice-save").click();
  await expect(dialog).toHaveCount(0);
  expect(writes).toEqual([{userId:"worker-4",reference:"Invoice-101",rows:[{date:"2026-12-14",minutes:450,start:"08:30",projectId:"job",source:"adjusted"}]}]);
});
