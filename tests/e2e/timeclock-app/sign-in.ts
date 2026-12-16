// For the Timeclock app's own Playwright tests (ported into ProTech OS): sign in to ProTech OS as the admin, so
// the shell and the /timeclock route load; the tests then answer the app's API themselves. Desktop only.
import { expect, type Page, type TestInfo } from "@playwright/test";
import { PASSWORD } from "../users";

export async function signInForAppTest({ page }: { page: Page }, info: TestInfo) {
  info.skip(info.project.name !== "desktop", "The app's tests set their own phone and desktop sizes.");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/login");
  await page.getByTestId("input-email").fill("admin@e2e.test");
  await page.getByTestId("input-password").fill(PASSWORD);
  await page.getByTestId("button-sign-in").click();
  await expect(page.getByTestId("grid-modules")).toBeVisible();
}
