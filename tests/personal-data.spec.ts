import type { Page } from "@playwright/test";
import { env } from "../src/config/env.ts";
import { emailOf } from "../src/config/roles.ts";
import { acceptPolicies, call, must, openAdmin } from "../src/data/api.ts";
import { createContent } from "../src/data/content.ts";
import { createUser } from "../src/data/keycloak.ts";
import { expect, test } from "../src/fixtures/test.ts";
import { accessToken, apiStatus, enterPassword, openSignIn, signIn } from "../src/pages/sign-in.ts";

const found = async (admin: Page, email: string) => (await must<{ content: { id: string; email: string }[] }>(admin, "GET", `/api/v1/admin/users?q=${encodeURIComponent(email)}`)).content;

const audited = async (admin: Page, action: string, entityId: string) =>
  (await must<{ totalElements: number }>(admin, "GET", `/api/v1/admin/audit?action=${action}&entityId=${entityId}`)).totalElements;

/** The account is created again with the same e-mail: whatever was erased must not come back with it. */
async function expectNothingLeft(page: Page, email: string) {
  await createUser(email, ["customer"], "app");
  await page.context().clearCookies();
  await page.goto(`${env.urls.app}/realms/kladiia/.well-known/openid-configuration`);
  await page.evaluate(() => localStorage.clear());
  await signIn(page, "app", email);
  await acceptPolicies(page);
  expect(await must(page, "GET", "/api/v1/projects")).toEqual([]);
  expect(await must(page, "GET", "/api/v1/collections")).toEqual([]);
}

test.describe("the rights of a person over their data @privacy", () => {
  test("the copy of the data holds what is theirs and nothing of others", async ({ newCustomer }) => {
    const person = await newCustomer();
    const other = await newCustomer();
    const mine = await createContent(person.page);
    const theirs = await createContent(other.page);

    await person.page.goto(`${env.urls.app}/account`);
    const download = person.page.waitForEvent("download");
    await person.page.getByRole("button", { name: "Download my data" }).click();
    const stream = await (await download).createReadStream();
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(chunk as Buffer);
    const copy = Buffer.concat(chunks).toString("utf8");

    for (const value of [person.email, mine.projectName, mine.collectionName]) expect(copy).toContain(value);
    for (const value of [other.email, theirs.projectName, theirs.collectionName, theirs.projectId]) expect(copy).not.toContain(value);
  });

  test("deleting one's own account removes it and its content", async ({ newCustomer, pageAs }) => {
    const person = await newCustomer();
    await createContent(person.page);
    const id = (await must<{ id: string }>(person.page, "GET", "/api/v1/me")).id;

    await test.step("a confirmation that is not the e-mail of the account deletes nothing", async () => {
      expect((await call(person.page, "POST", "/api/v1/me/erasure", { confirmEmail: "somebody@else.test" })).status).toBeGreaterThanOrEqual(400);
      await person.page.goto(`${env.urls.app}/account`);
      await person.page.getByRole("button", { name: "Delete my account" }).click();
      const dialog = person.page.getByRole("dialog");
      await dialog.getByRole("textbox").fill("somebody@else.test");
      await expect(dialog.getByRole("button", { name: /delete/i }).last()).toBeDisabled();
      expect((await must<unknown[]>(person.page, "GET", "/api/v1/projects")).length).toBe(1);
    });

    await test.step("with the e-mail the account is deleted and the session ends", async () => {
      const dialog = person.page.getByRole("dialog");
      await dialog.getByRole("textbox").fill(person.email);
      await dialog.getByRole("button", { name: /delete/i }).last().click();
      await expect(person.page.locator("#kc-form-login")).toBeVisible({ timeout: 30_000 });
    });

    await test.step("the person cannot sign in any more", async () => {
      await openSignIn(person.page, "app");
      await enterPassword(person.page, person.email, env.secret);
      await expect(person.page.locator('[aria-invalid="true"]').first()).toBeVisible();
    });

    await test.step("the back office no longer has them, and the erasure is in the audit", async () => {
      const admin = await openAdmin(await pageAs("superAdmin"));
      expect(await found(admin, person.email)).toEqual([]);
      expect(await audited(admin, "DELETE", id)).toBeGreaterThan(0);
    });

    await test.step("nothing comes back with a new account of the same e-mail", async () => {
      await expectNothingLeft(person.page, person.email);
    });
  });

  test("an administrator deletes the account of a customer who asks", async ({ newCustomer, pageAs }) => {
    const person = await newCustomer();
    await createContent(person.page);
    const id = (await must<{ id: string }>(person.page, "GET", "/api/v1/me")).id;
    const admin = await openAdmin(await pageAs("superAdmin"));
    const path = `/api/v1/admin/users/${id}/erasure`;

    await test.step("only whoever may delete, and with the right confirmation", async () => {
      for (const account of ["support", "auditor"] as const) {
        expect((await call(await openAdmin(await pageAs(account)), "POST", path, { confirmEmail: person.email })).status, account).toBe(403);
      }
      expect((await call(admin, "POST", path, { confirmEmail: "somebody@else.test" })).status).toBeGreaterThanOrEqual(400);
      expect(await found(admin, person.email)).toHaveLength(1);
    });

    await test.step("the erasure", async () => {
      await must(admin, "POST", path, { confirmEmail: person.email });
      await expect.poll(() => found(admin, person.email)).toEqual([]);
      expect(await audited(admin, "DELETE", id)).toBeGreaterThan(0);
    });

    await expectNothingLeft(person.page, person.email);
  });

  test("an account of the team cannot be erased this way", async ({ pageAs }) => {
    const admin = await openAdmin(await pageAs("superAdmin"));
    const email = emailOf("auditor");
    await openAdmin(await pageAs("auditor"));
    const [staff] = await found(admin, email);
    expect(staff, "the auditor has an account").toBeDefined();
    expect((await call(admin, "POST", `/api/v1/admin/users/${staff!.id}/erasure`, { confirmEmail: email })).status).toBeGreaterThanOrEqual(400);
    expect(await found(admin, email)).toHaveLength(1);
  });
});

test.describe("what is left written @privacy", () => {
  test("opening the file of a person and a refused access are audited", async ({ newCustomer, pageAs }) => {
    const person = await newCustomer();
    const id = (await must<{ id: string }>(person.page, "GET", "/api/v1/me")).id;
    const admin = await openAdmin(await pageAs("superAdmin"));

    await must(admin, "GET", `/api/v1/admin/users/${id}`);
    expect(await audited(admin, "VIEW", id)).toBeGreaterThan(0);

    const support = await openAdmin(await pageAs("support"));
    expect((await call(support, "GET", "/api/v1/admin/backups")).status).toBe(403);
    await expect.poll(async () => (await must<{ totalElements: number }>(admin, "GET", `/api/v1/admin/audit?action=ACCESS_DENIED&q=${encodeURIComponent(emailOf("support"))}`)).totalElements)
      .toBeGreaterThan(0);
  });
});

test.describe("a session that outlives its account @privacy", () => {
  test("the token of an erased account neither reads anything nor makes the account again", async ({ newCustomer, pageAs }) => {
    const person = await newCustomer();
    await createContent(person.page);
    const id = (await must<{ id: string }>(person.page, "GET", "/api/v1/me")).id;
    const token = await accessToken(person.page);
    const admin = await openAdmin(await pageAs("superAdmin"));
    await must(admin, "POST", `/api/v1/admin/users/${id}/erasure`, { confirmEmail: person.email });
    await expect.poll(() => found(admin, person.email), { timeout: 30_000 }).toEqual([]);

    expect([401, 403]).toContain(await apiStatus(person.page, "/api/v1/me", token));
    expect(await found(admin, person.email)).toEqual([]);
  });
});
