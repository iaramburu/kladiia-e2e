import { env } from "../src/config/env.ts";
import { ACCOUNTS, SECTIONS, type AccountName } from "../src/config/roles.ts";
import { expect, test } from "../src/fixtures/test.ts";
import { accessToken, apiStatus } from "../src/pages/sign-in.ts";

const BACK_OFFICE = (Object.keys(ACCOUNTS) as AccountName[]).filter((name) => ACCOUNTS[name].site === "admin");

test.describe("permissions of the back office @rbac", () => {
  for (const account of BACK_OFFICE) {
    for (const section of SECTIONS) {
      const allowed = section.allowed.includes(account);
      test(`${account} ${allowed ? "can" : "cannot"} open ${section.path}`, async ({ pageAs }) => {
        const page = await pageAs(account);
        await page.goto(env.urls.admin + section.path);
        const forbidden = page.getByRole("alert").filter({ hasText: "403" });
        await test.step("the screen", async () => {
          await expect.poll(() => accessToken(page)).not.toBeNull();
          if (allowed) {
            await expect(page.locator("#main")).toBeVisible();
            await expect(forbidden).toHaveCount(0);
          } else {
            await expect(forbidden).toBeVisible();
            // nor is it offered in the menu
            await expect(page.locator(`a[href="${section.path}"]`)).toHaveCount(0);
          }
        });
        await test.step("the API, whatever the screen shows", async () => {
          expect(await apiStatus(page, section.api, await accessToken(page))).toBe(allowed ? 200 : 403);
        });
      });
    }
  }
});

test.describe("the two sites never mix @rbac", () => {
  test("a customer of the app cannot use the API of the back office", async ({ pageAs }) => {
    const page = await pageAs("customer");
    await page.goto(env.urls.app);
    await expect.poll(() => accessToken(page)).not.toBeNull();
    for (const section of SECTIONS) {
      expect(await apiStatus(page, section.api, await accessToken(page)), section.api).toBe(403);
    }
  });

  test("an action that is not allowed is refused by the API", async ({ pageAs }) => {
    const page = await pageAs("auditor");
    await page.goto(env.urls.admin);
    await expect.poll(() => accessToken(page)).not.toBeNull();
    expect(await apiStatus(page, "/api/v1/admin/maintenance", await accessToken(page), "DELETE")).toBe(403);
  });
});
