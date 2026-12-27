import { expect, test } from "@playwright/test";
import { getPayrollDateKey } from "../../../shared/timeclock/payroll-period";
import { login } from "../login";

test("an offline second stop stays open when the slower Today cards arrive", async ({ page, context }) => {
  await login(page, "tech@e2e.test");
  const today = getPayrollDateKey(new Date());
  let release!: () => void;
  const delayedCards = new Promise<void>(done => { release = done; });
  await page.route("**/api/timeclock/dispatch?mine=true", route => route.fulfill({ json: {
    today, canPlan: false, stops: [
      { id: "a", date: today, projectName: "Taylor", arrival: "09:00", revision: 1, status: "scheduled" },
      { id: "b", date: today, projectName: "Smith", arrival: "14:00", revision: 1, status: "scheduled" },
    ],
  } }));
  await page.route("**/api/today", async route => {
    await delayedCards;
    await route.fulfill({ json: {
      date: today, greeting: "Good morning, Terry", role: "technician",
      cards: [
        { id: "clock", title: "Not clocked in", action: { href: "/timeclock", label: "Clock in" }, items: [] },
        { id: "jobs-today", title: "Project schedule", action: { href: "/my-day", label: "Open My Day" }, empty: "No project visits on the calendar.", items: [] },
      ],
    } });
  });
  await page.goto("/");
  const plan = page.getByTestId("today-stops");
  const second = plan.getByText("Smith");
  try {
    await expect(plan).toContainText("Taylor");
    await context.setOffline(true);
    await expect(plan.getByTestId("crew-offline")).toBeVisible();
    await plan.getByText(/1 more/).click();
    await expect(second).toBeVisible();
    release();
    await expect(page.getByTestId("card-today-clock").getByTestId("today-stops")).toBeVisible();
    await expect(second).toBeVisible();
    await plan.getByText(/1 more/).click();
    await expect(second).toBeHidden();
    await plan.getByText(/1 more/).click();
    await expect(second).toBeVisible();
    await expect(plan.getByRole("link")).toHaveCount(0);
  } finally {
    release();
    await context.setOffline(false);
  }
  await expect(plan.getByTestId("crew-offline")).toHaveCount(0);
  await expect(plan.getByRole("link")).toBeVisible();
});
