import { expect, test, type Page } from "@playwright/test";
import { env } from "../config/env.ts";
import { messagesOf, signInCode } from "../data/mailbox.ts";
import { totpCode, totpSecret } from "../data/totp.ts";

/** The sign-in page of Keycloak, published through each site's own address. */
export async function openSignIn(page: Page, site: "app" | "admin"): Promise<void> {
  await test.step(`open the ${site} and reach the sign-in page`, async () => {
    await page.goto(env.urls[site]);
    await expect(page.locator("#kc-form-login")).toBeVisible();
  });
}

export async function enterPassword(page: Page, email: string, password: string): Promise<void> {
  await test.step("send the e-mail and the password", async () => {
    await page.locator('input[name="username"]').fill(email);
    await page.locator('input[name="password"]').fill(password);
    await page.locator('#kc-form-login [type="submit"]').click();
  });
}

/** The token the site keeps for the person, or null when there is no session. */
export async function accessToken(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const key = Object.keys(localStorage).find((name) => name.startsWith("oidc.user:"));
    return key ? (JSON.parse(localStorage.getItem(key) as string).access_token as string) : null;
  }).catch(() => null); // the page was navigating
}

/** The whole sign-in, with its second factor: the authenticator app in the back office, the code by e-mail in the app. */
/** `ahead` (ms) asks for a later code of the authenticator: Keycloak does not take the same one twice, and a sign-in right after another needs the next. */
export async function signIn(page: Page, site: "app" | "admin", email: string, ahead = 0): Promise<void> {
  await openSignIn(page, site);
  const before = await messagesOf(email);
  await enterPassword(page, email, env.secret);
  if (site === "admin") {
    await test.step("enter the code of the authenticator app", async () => {
      await page.locator('#kc-otp-login-form input[name="otp"]').fill(totpCode(totpSecret(email), Date.now() + ahead));
      await page.locator('#kc-otp-login-form [type="submit"]').click();
    });
  } else {
    await test.step("enter the code of the e-mail", async () => {
      await page.locator('#kc-email-otp-form input[name="code"]').fill(await signInCode(email, before));
      await page.locator("#kc-email-otp-form #kc-login").click();
    });
  }
  await test.step("come back to the site, signed in", async () => {
    await page.waitForURL((url) => url.origin === env.urls[site] && !url.pathname.startsWith("/auth/") && !url.pathname.startsWith("/realms/"));
    await expect.poll(() => accessToken(page)).not.toBeNull();
  });
}

/** Calls the API from the page, as the site does, with or without the token of the person. */
export async function apiStatus(page: Page, path: string, token: string | null, method = "GET"): Promise<number> {
  return page.evaluate(async ({ url, bearer, verb }) => (await fetch(url, { method: verb, headers: bearer ? { authorization: `Bearer ${bearer}` } : {} })).status,
    { url: env.urls.api + path, bearer: token, verb: method });
}
