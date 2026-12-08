import type { Page } from "@playwright/test";
import { call } from "../src/data/api.ts";
import { env } from "../src/config/env.ts";
import { expect, test } from "../src/fixtures/test.ts";
import { accessToken } from "../src/pages/sign-in.ts";

// What an attacker would try from outside: a token that was touched, what is only for the inside, and a page of another site.

const statusOf = (page: Page, url: string, bearer?: string) =>
  page.evaluate(async ({ url, bearer }) => (await fetch(url, { headers: bearer ? { authorization: `Bearer ${bearer}` } : {} })).status, { url, bearer });

const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");

test.describe("what is shut to the outside @auth", () => {
  test("a token that was touched is refused, whatever it claims", async ({ newCustomer }) => {
    const { page } = await newCustomer();
    await expect.poll(() => accessToken(page)).not.toBeNull();
    const [header, payload, signature] = (await accessToken(page))!.split(".") as [string, string, string];
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    const me = `${env.urls.api}/api/v1/me`;
    expect(await statusOf(page, me, `${header}.${payload}.${signature}`), "the real one is accepted").toBe(200);

    const forged = encode({ ...claims, roles: ["admin:iam:users:read"], azp: "kladiia-admin" });
    expect(await statusOf(page, me, `${header}.${forged}.${signature}`), "other claims, same signature").toBe(401);
    expect(await statusOf(page, me, `${encode({ alg: "none", typ: "JWT" })}.${forged}.`), "no signature").toBe(401);
  });

  test("the calls between the macros are not published", async ({ page }) => {
    // opened as a page: the name only resolves in the browser, and the answer of the edge has no CORS headers for a fetch to read. The API would answer 401 here.
    const response = await page.goto(`${env.urls.api}/internal/account/v1/policy-gate/has-pending`);
    expect(response!.status()).toBe(404);
  });

  test("the sites publish the sign-in of Kladiia and nothing else of the identity provider", async ({ page }) => {
    for (const site of [env.urls.app, env.urls.admin]) {
      await page.goto(site);
      await page.waitForLoadState("networkidle");
      await page.goto(`${site}/realms/kladiia/.well-known/openid-configuration`);
      expect((await page.goto(`${site}/realms/master/.well-known/openid-configuration`))!.status(), site).toBe(404);
      expect((await page.goto(`${site}/realms/kladiia/clients-registrations/default`))!.status(), site).toBe(404);
    }
  });

  test("a page of another site cannot read the API from a browser", async ({ page }) => {
    await page.route("https://evil.test/**", (route) => route.fulfill({ contentType: "text/html", body: "<!doctype html><title>other</title>" }));
    await page.goto("https://evil.test/");
    const read = await page.evaluate(async (url) => {
      try {
        return (await fetch(url)).status;
      } catch {
        return "blocked";
      }
    }, `${env.urls.api}/api/v1/plans`);
    expect(read).toBe("blocked");
  });
});

test.describe("what is used too much or twice @auth", () => {
  test("the requests of a minute are limited for each person, with a clean refusal", async ({ newCustomer }) => {
    const { page } = await newCustomer(); // FREE: 30 a minute
    const other = await newCustomer();

    const answers = await Promise.all(Array.from({ length: 45 }, () => call(page, "GET", "/api/v1/projects")));

    const limited = answers.filter((answer) => answer.status === 429);
    expect(limited.length).toBeGreaterThan(0);
    expect(limited[0]!.body.type).toContain("rate-limit-exceeded");
    expect(answers.filter((answer) => answer.status >= 500).length).toBe(0);
    expect((await call(other.page, "GET", "/api/v1/projects")).status).toBe(200);
  });

  test("a refresh token works once", async ({ newCustomer }) => {
    const { page } = await newCustomer();
    const statuses = await page.evaluate(async () => {
      const key = Object.keys(localStorage).find((name) => name.startsWith("oidc.user:"))!;
      const [authority, client] = [key.slice("oidc.user:".length, key.lastIndexOf(":")), key.slice(key.lastIndexOf(":") + 1)];
      const { refresh_token } = JSON.parse(localStorage.getItem(key)!);
      const renew = async () => (await fetch(`${authority.replace(/\/$/, "")}/protocol/openid-connect/token`, {
        method: "POST",
        body: new URLSearchParams({ grant_type: "refresh_token", client_id: client, refresh_token }),
      })).status;
      return [await renew(), await renew()];
    });
    expect(statuses).toEqual([200, 400]);
  });
});
