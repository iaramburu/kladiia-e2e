import { env } from "../src/config/env.ts";
import { withUser } from "../src/data/test-data.ts";
import { expect, test } from "../src/fixtures/test.ts";
import { accessToken, apiStatus, enterPassword, openSignIn, signIn } from "../src/pages/sign-in.ts";

test.describe("sign-in and sign-out @auth", () => {
  test("a customer signs in with password and e-mail code", async ({ page }) => {
    await withUser("app", ["customer"], async (email) => {
      await signIn(page, "app", email);
      expect(await apiStatus(page, "/api/v1/me", await accessToken(page))).toBe(200);
    });
  });

  test("a wrong password is refused and gives no session", async ({ page }) => {
    await withUser("app", ["customer"], async (email) => {
      await openSignIn(page, "app");
      await enterPassword(page, email, "not-the-password-at-all");
      await expect(page.locator('[aria-invalid="true"]').first()).toBeVisible();
      await expect(page.locator("#kc-form-login")).toBeVisible();
      expect(new URL(page.url()).pathname).toContain("/realms/kladiia/");
    });
  });

  test("who is not a customer is told so on the sign-in page of the app", async ({ page }) => {
    await withUser("app", [], async (email) => {
      await openSignIn(page, "app");
      await enterPassword(page, email, env.secret);
      await expect(page.getByText("You do not have permission to access this environment.")).toBeVisible();
      await expect(page.locator("#kc-form-login")).toBeVisible();
      expect(await accessToken(page)).toBeNull();
    });
  });

  for (const [site, path] of [["app", "/account"], ["app", "/boards"], ["admin", "/audit"], ["admin", "/iam/users"]] as const) {
    test(`without a session, ${site}${path} leads to the sign-in page`, async ({ page }) => {
      await page.goto(env.urls[site] + path);
      await expect(page.locator("#kc-form-login")).toBeVisible();
    });
  }

  test("without a token the API answers 401", async ({ page }) => {
    // a plain document of the origin of the app, which the API accepts and which does not start any sign-in
    await page.goto(`${env.urls.app}/realms/kladiia/.well-known/openid-configuration`);
    for (const path of ["/api/v1/me", "/api/v1/collections", "/api/v1/admin/users"]) {
      expect(await apiStatus(page, path, null), path).toBe(401);
    }
  });

  test("signing out ends the session of the site", async ({ page }) => {
    await withUser("admin", ["admin_super"], async (email) => {
      await signIn(page, "admin", email);
      await page.getByRole("button", { name: "Sign out" }).click();
      await expect(page.locator("#kc-form-login")).toBeVisible();
      await page.goto(`${env.urls.admin}/audit`);
      await expect(page.locator("#kc-form-login")).toBeVisible();
    });
  });
});
