import { call } from "../src/data/api.ts";
import { env } from "../src/config/env.ts";
import { changeRealm } from "../src/data/keycloak.ts";
import { expect, test } from "../src/fixtures/test.ts";
import { accessToken } from "../src/pages/sign-in.ts";

// It shortens the lifetimes of the sessions of the whole environment for a minute and a half: it runs with the global tests, after the rest.

test.describe("the session of a person in time @time", () => {
  test("the site renews the token while the session lives, and signs the person out when the session ends", async ({ newCustomer }) => {
    test.setTimeout(240_000);
    const restore = await changeRealm({ accessTokenLifespan: 20, ssoSessionMaxLifespan: 80 });
    try {
      const { page } = await newCustomer();
      const first = await accessToken(page);
      expect(first).not.toBeNull();

      await test.step("after the token would have expired the site is still signed in, with another token", async () => {
        await expect.poll(() => accessToken(page), { timeout: 60_000 }).not.toBe(first);
        expect((await call(page, "GET", "/api/v1/me")).status).toBe(200);
      });

      await test.step("when the session reaches its end the person is signed out", async () => {
        await expect.poll(async () => (await accessToken(page)) === null || page.url().includes("/realms/"), { timeout: 120_000 }).toBe(true);
        await page.goto(`${env.urls.app}/account`);
        await expect(page.locator("#kc-form-login")).toBeVisible({ timeout: 30_000 });
      });
    } finally {
      await restore();
    }
  });

  test("a session that is left idle for longer than its limit ends, even if the person comes back", async ({ newCustomer }) => {
    test.setTimeout(240_000);
    const restore = await changeRealm({ accessTokenLifespan: 20, ssoSessionIdleTimeout: 45 });
    try {
      const { page } = await newCustomer();
      const first = await accessToken(page);
      expect(first).not.toBeNull();
      // nothing reaches Keycloak for longer than the idle limit: the site cannot renew
      await page.route("**/protocol/openid-connect/token", (route) => route.abort());
      await page.waitForTimeout(60_000);
      await page.unroute("**/protocol/openid-connect/token");

      await expect.poll(async () => (await accessToken(page)) === null || page.url().includes("/realms/"), { timeout: 90_000 }).toBe(true);
      await page.goto(`${env.urls.app}/account`);
      await expect(page.locator("#kc-form-login")).toBeVisible({ timeout: 30_000 });
    } finally {
      await restore();
    }
  });
});
