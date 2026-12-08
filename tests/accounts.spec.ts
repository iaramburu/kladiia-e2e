import { call, must, openAdmin } from "../src/data/api.ts";
import { env } from "../src/config/env.ts";
import { deleteUser } from "../src/data/keycloak.ts";
import { linkIn, messagesOf, newMessage, signInCode } from "../src/data/mailbox.ts";
import { totpCodeFromBase32 } from "../src/data/totp.ts";
import { unique } from "../src/data/test-data.ts";
import { expect, test } from "../src/fixtures/test.ts";
import { accessToken, apiStatus, enterPassword, openSignIn } from "../src/pages/sign-in.ts";

test.describe("sign-up and passwords @accounts", () => {
  test("a person signs up, verifies the e-mail, chooses a password and gets into the app", async ({ page }) => {
    const email = `${unique("signup")}@e2e.test`;
    try {
      await openSignIn(page, "app");
      const before = await messagesOf(email);
      await page.getByRole("link", { name: "Create account" }).click();
      await page.waitForURL(/registration/);
      await page.locator("#email").fill(email);
      await page.locator("#firstName").fill("Ana");
      await page.locator("#lastName").fill("Prueba");
      await page.locator('input[type="submit"], button[type="submit"]').first().click();
      await expect(page.locator("#kc-page-title")).toContainText(/verification/i);

      await page.goto(linkIn(await newMessage(email, before), "action-token"));
      await page.locator("#password-new").fill(env.secret);
      await page.locator("#password-confirm").fill(env.secret);
      await page.locator("[name=login]").click();

      await expect(page.getByText("Multi-factor authentication")).toBeVisible();
      await page.locator("button[name=operation]").first().click();
      await expect(page).toHaveURL(`${env.urls.app}/`);
      await expect.poll(() => accessToken(page)).not.toBeNull();
      const me = await must(page, "GET", "/api/v1/me");
      expect(me.email).toBe(email);
      expect(me.plan).toBe("FREE");
      await must(page, "POST", "/api/v1/me/erasure", { confirmEmail: email });
    } finally {
      await deleteUser(email);
    }
  });

  test("a weak password is refused when choosing it", async ({ page }) => {
    const email = `${unique("weak")}@e2e.test`;
    try {
      await openSignIn(page, "app");
      const before = await messagesOf(email);
      await page.getByRole("link", { name: "Create account" }).click();
      await page.waitForURL(/registration/);
      await page.locator("#email").fill(email);
      await page.locator("#firstName").fill("Ana");
      await page.locator("#lastName").fill("Prueba");
      await page.locator('input[type="submit"], button[type="submit"]').first().click();
      await page.goto(linkIn(await newMessage(email, before), "action-token"));
      await page.locator("#password-new").fill("short1");
      await page.locator("#password-confirm").fill("short1");
      await page.locator("[name=login]").click();
      await expect(page.locator("#password-new")).toBeVisible();
      await expect(page.locator(".pf-m-error, .kc-feedback-text, [class*=alert]").first()).toBeVisible();
    } finally {
      await deleteUser(email);
    }
  });

  test("a forgotten password is recovered through the e-mail", async ({ page, newCustomer }) => {
    const { email } = await newCustomer();
    await openSignIn(page, "app");
    const before = await messagesOf(email);
    await page.getByRole("link", { name: "Forgot your password?" }).click();
    await page.waitForURL(/reset-credentials/);
    await page.locator('input[name="username"]').fill(email);
    await page.locator('input[type="submit"], button[type="submit"]').first().click();

    await page.goto(linkIn(await newMessage(email, before), "action-token"));
    const fresh = `${env.secret}-new`;
    await page.locator("#password-new").fill(fresh);
    await page.locator("#password-confirm").fill(fresh);
    await page.locator("[name=login]").click();
    await page.waitForLoadState("networkidle");

    const other = await page.context().browser()!.newContext({ ignoreHTTPSErrors: true });
    try {
      const again = await other.newPage();
      await openSignIn(again, "app");
      await enterPassword(again, email, env.secret);
      await expect(again.locator("#kc-form-login, .alert-error, [class*=error]").first()).toBeVisible();
      await expect(again).not.toHaveURL(`${env.urls.app}/`);
    } finally {
      await other.close();
    }
  });

  test("the signed in person sees and chooses their second factor", async ({ newCustomer }) => {
    const { page } = await newCustomer();
    const mfa = await must(page, "GET", "/api/v1/me/mfa");
    expect(JSON.stringify(mfa)).toMatch(/email/i);
  });

  test("a password is changed from the account screen with the second factor, and only the new one works", async ({ newCustomer, browser }) => {
    const { page, email } = await newCustomer();
    await page.goto(`${env.urls.app}/account`);
    const fresh = `${env.secret}-new`;
    await page.getByLabel("New password", { exact: true }).fill(fresh);
    await page.getByLabel("Confirm new password").fill(fresh);
    const before = await messagesOf(email);
    const popup = page.waitForEvent("popup");
    await page.getByRole("button", { name: "Change password" }).click();
    const window = await popup;
    await window.locator('input[name="otp"], input[name="code"], input[type="text"]').first().fill(await signInCode(email, before));
    await window.locator('[type="submit"]').first().click();
    await expect(page.getByRole("status")).toContainText(/changed/i, { timeout: 20_000 });

    const other = await browser.newContext({ ignoreHTTPSErrors: true });
    try {
      const again = await other.newPage();
      await openSignIn(again, "app");
      await enterPassword(again, email, env.secret);
      await expect(again.locator("#kc-form-login")).toBeVisible();
      await expect(again).not.toHaveURL(`${env.urls.app}/`);
      await again.locator('input[name="password"]').fill(fresh);
      await again.locator('#kc-form-login [type="submit"]').click();
      await expect(again.getByText(/code/i).first()).toBeVisible();
    } finally {
      await other.close();
    }
  });

  test("a password that is too weak is refused when changing it", async ({ newCustomer }) => {
    const { page } = await newCustomer();
    const answer = await call(page, "POST", "/api/v1/me/password", { newPassword: "short", currentPassword: env.secret });
    expect(answer.status).toBeGreaterThanOrEqual(400);
    expect(answer.status).toBeLessThan(500);
  });
});

test.describe("second factor of the account @accounts", () => {
  test("a customer turns the code by e-mail off and on, and cannot ask for a method that is not there", async ({ newCustomer }) => {
    const { page } = await newCustomer();
    expect((await must(page, "GET", "/api/v1/me/mfa")).email).toBe(true);

    const off = await must(page, "DELETE", "/api/v1/me/mfa/email");
    expect(off.email).toBe(false);
    expect(off.passwordNeedsMfa).toBe(false);
    expect((await must(page, "PUT", "/api/v1/me/mfa/email")).email).toBe(true);

    expect((await call(page, "PUT", "/api/v1/me/mfa/totp")).status).toBe(422); // no authenticator app added yet
    const unknown = await call(page, "PUT", "/api/v1/me/mfa/sms");
    expect(unknown.status).toBe(400);
    expect(unknown.body.type).toContain("validation");
  });

  test("the second factor is removed and added again from the account screen", async ({ newCustomer }) => {
    const { page } = await newCustomer();
    await page.goto(`${env.urls.app}/account`);
    page.once("dialog", (dialog) => dialog.accept()); // "Are you sure?"
    await page.getByRole("button", { name: "Remove" }).click();
    const email = async () => {
      try {
        return ((await call(page, "GET", "/api/v1/me/mfa")).body as { email?: boolean } | null)?.email;
      } catch {
        return undefined; // the page is moving between the site and the sign-in
      }
    };
    await expect.poll(email, { timeout: 20_000 }).toBe(false);
    await expect(page.getByRole("button", { name: "Remove" })).toHaveCount(0); // the screen has caught up: the first "Add" is now the one of the e-mail
    await page.getByRole("button", { name: "Add" }).first().click();
    await expect.poll(email, { timeout: 20_000 }).toBe(true);
  });

  test("an authenticator app is added from the account screen and then counts as a method", async ({ newCustomer }) => {
    const { page } = await newCustomer();
    await page.goto(`${env.urls.app}/account`);
    await page.getByRole("button", { name: "Add" }).first().click(); // the authenticator app: the code by e-mail is already added
    await page.getByRole("link", { name: /Unable to scan/i }).click();
    const shown = (await page.locator("#kc-totp-secret-key").innerText()).trim();
    await page.locator("#totp").fill(totpCodeFromBase32(shown));
    await page.locator("#userLabel").fill("e2e");
    await page.locator("#saveTOTPBtn").click();
    await expect(page).toHaveURL(`${env.urls.app}/account`, { timeout: 30_000 });
    await expect.poll(async () => (await must(page, "GET", "/api/v1/me/mfa")).authenticator, { timeout: 20_000 }).toBe(true);
  });

  test("a security key is added from the account screen and then counts as a method", async ({ newCustomer }) => {
    const { page } = await newCustomer();
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("WebAuthn.enable");
    await cdp.send("WebAuthn.addVirtualAuthenticator", {
      options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
    });
    await page.goto(`${env.urls.app}/account`);
    await page.getByRole("button", { name: "Add" }).nth(1).click(); // the security key: the code by e-mail is already added, the authenticator app is the first one
    await expect(page).toHaveURL(`${env.urls.app}/account`, { timeout: 40_000 });
    await expect.poll(async () => (await must(page, "GET", "/api/v1/me/mfa")).securityKey, { timeout: 20_000 }).toBe(true);
  });

  test("a person of the back office cannot go without a second factor", async ({ pageAs }) => {
    const admin = await openAdmin(await pageAs("superAdmin"));
    const mfa = await must(admin, "GET", "/api/v1/admin/me/mfa");
    expect(mfa.mandatory).toBe(true);
    expect(mfa.authenticator).toBe(true);
    expect((await call(admin, "DELETE", "/api/v1/admin/me/mfa/totp")).status).toBeGreaterThanOrEqual(400);
    expect((await must(admin, "GET", "/api/v1/admin/me/mfa")).authenticator).toBe(true);
  });

  test("a person with no session cannot read or change it", async ({ browser }) => {
    const context = await browser.newContext({ ignoreHTTPSErrors: true });
    try {
      const page = await context.newPage();
      await page.goto(env.urls.web);
      expect(await apiStatus(page, "/api/v1/me/mfa", null)).toBe(401);
      expect(await apiStatus(page, "/api/v1/me/mfa/email", null, "DELETE")).toBe(401);
    } finally {
      await context.close();
    }
  });
});

test.describe("accounts of the team @accounts", () => {
  test("an administrator invites a colleague, who sets a password and an authenticator app and reaches the back office", async ({ pageAs, page }) => {
    const admin = await openAdmin(await pageAs("superAdmin"));
    const email = `${unique("team")}@e2e.test`;
    try {
      const before = await messagesOf(email);
      await must(admin, "POST", "/api/v1/admin/iam/accounts", { email, firstName: "Eva", lastName: "Equipo", roles: ["admin_support"] });
      const link = linkIn(await newMessage(email, before), "action-token");
      expect(link.startsWith(env.urls.admin)).toBe(true);

      await page.goto(link);
      await page.getByRole("link", { name: /Click here to proceed/ }).click();
      await page.locator("#password-new").fill(env.secret);
      await page.locator("#password-confirm").fill(env.secret);
      await page.locator("[name=login]").click();

      await expect(page.getByText("Multi-factor authentication")).toBeVisible();
      await page.locator("button[name=operation]").nth(1).click();
      await page.getByRole("link", { name: /Unable to scan/i }).click();
      const shown = (await page.locator("#kc-totp-secret-key").innerText()).trim();
      await page.locator("#totp").fill(totpCodeFromBase32(shown));
      await page.locator("#userLabel").fill("e2e");
      await page.locator("#saveTOTPBtn").click();

      await expect(page.getByText("Your account has been updated.")).toBeVisible({ timeout: 30_000 });
      await page.getByRole("link", { name: /Back to Application/ }).click();
      // the colleague has set everything up; the site now asks them to sign in, with the password and the code of the app they just added
      await expect(page.locator("#kc-form-login")).toBeVisible({ timeout: 30_000 });
      await enterPassword(page, email, env.secret);
      await page.locator('#kc-otp-login-form input[name="otp"]').fill(totpCodeFromBase32(shown, Date.now() + 30_000)); // the next code: Keycloak does not take the same one twice
      await page.locator('#kc-otp-login-form [type="submit"]').click();
      await expect.poll(() => accessToken(page), { timeout: 30_000 }).not.toBeNull();
      // the site may still be moving between its pages: a call cut by that is asked again
      await expect.poll(async () => (await call(page, "GET", "/api/v1/admin/users").catch(() => ({ status: 0 }))).status, { timeout: 30_000 }).toBe(200);
      await expect.poll(async () => (await call(page, "GET", "/api/v1/admin/iam/roles").catch(() => ({ status: 0 }))).status).toBe(403);
    } finally {
      await deleteUser(email);
    }
  });

  test("whoever cannot manage accounts is refused", async ({ pageAs }) => {
    const support = await openAdmin(await pageAs("support"));
    expect((await call(support, "POST", "/api/v1/admin/iam/accounts", { email: "x@e2e.test", firstName: "X", lastName: "Y", roles: ["admin_support"] })).status).toBe(403);
  });
});

test.describe("what the sites keep in the browser @privacy", () => {
  test("a signed in person has only the cookies of the sign-in service, scoped to it, and no tracker", async ({ newCustomer, pageAs }) => {
    const person = await newCustomer();
    const admin = await openAdmin(await pageAs("superAdmin"));
    for (const page of [person.page, admin]) {
      const cookies = await page.context().cookies();
      for (const cookie of cookies) {
        expect(cookie.domain.endsWith("e2e.test"), `${cookie.name} belongs to ${cookie.domain}`).toBe(true);
        expect(cookie.path.startsWith("/realms/"), `${cookie.name} is scoped to ${cookie.path}`).toBe(true);
        expect(cookie.name).not.toMatch(/^(_ga|_gid|_fbp|_hj|ajs_|amplitude|mp_)/);
      }
      const keys = await page.evaluate(() => [...Object.keys(localStorage), ...Object.keys(sessionStorage)]);
      expect(keys.filter((key) => !/^(oidc\.|kladiia)/i.test(key)), "storage that is not the session or an own setting").toEqual([]);
    }
  });
});
