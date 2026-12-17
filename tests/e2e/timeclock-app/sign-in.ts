// For the Timeclock app's own Playwright tests (ported into ProTech OS): sign in to ProTech OS as the admin, so
// the shell and the /timeclock route load; the tests then answer the app's API themselves. Desktop only.
import type { Page, TestInfo } from "@playwright/test";
import { login } from "../login";

export async function signInForAppTest({ page }: { page: Page }, info: TestInfo) {
  info.skip(info.project.name !== "desktop", "The app's tests set their own phone and desktop sizes.");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await login(page, "admin@e2e.test");
}
