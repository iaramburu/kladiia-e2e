import { crc32 } from "node:zlib";
import { env } from "../src/config/env.ts";
import { call, must, openAdmin } from "../src/data/api.ts";
import { createContent, uploadTexture } from "../src/data/content.ts";
import { dump, leftBehind, sql, tablesWithRowsOf } from "../src/data/database.ts";
import { expect, test } from "../src/fixtures/test.ts";
import { signIn } from "../src/pages/sign-in.ts";

test.describe("what is left written about a person @privacy", () => {
  test("after the erasure no table keeps their content and nothing names them", async ({ newCustomer }) => {
    const person = await newCustomer();
    await createContent(person.page);
    await uploadTexture(person.page);
    const pack = (await must(person.page, "GET", "/api/v1/me")).entitlements.creditPacks[0].pack;
    await must(person.page, "POST", "/api/v1/billing/credit-packs", { pack, payment: { outcome: "SUCCESS" } });
    const id = (await must<{ id: string }>(person.page, "GET", "/api/v1/me")).id;
    expect(tablesWithRowsOf(id).length, "the check sees the rows while they exist").toBeGreaterThan(0);
    const ledger = Number(sql("select count(*) from account.billing_credit_ledger"));

    await must(person.page, "POST", "/api/v1/me/erasure", { confirmEmail: person.email });

    await test.step("no row of theirs, except what is kept on purpose", async () => {
      await expect.poll(() => leftBehind(id)).toEqual([]);
    });
    await test.step("their e-mail is written nowhere, neither in Kladiia nor in the identity provider", async () => {
      await expect.poll(() => ["kladiia", "keycloak"].filter((database) => dump(database).includes(person.email))).toEqual([]);
    });
    await test.step("the identity provider keeps no record of what people did", async () => {
      expect(sql("select count(*) from event_entity", "keycloak")).toBe("0");
    });
    await test.step("the money stays, with no person", async () => {
      expect(Number(sql("select count(*) from account.billing_credit_ledger"))).toBe(ledger);
    });
  });

  test("the audit trail cannot be rewritten", async () => {
    expect(() => sql("update audit.audit_log set actor_name = 'x'")).toThrow();
    expect(() => sql("delete from audit.audit_log")).toThrow();
  });

  test("the copy of the data leaves its own trace", async ({ newCustomer, pageAs }) => {
    const person = await newCustomer();
    const id = (await must<{ id: string }>(person.page, "GET", "/api/v1/me")).id;
    await must(person.page, "GET", "/api/v1/me/export");
    const admin = await openAdmin(await pageAs("superAdmin"));
    const trail = await must<{ content: { actor: string }[] }>(admin, "GET", `/api/v1/admin/audit?action=VIEW&entityId=${id}`);
    expect(trail.content.map((entry) => entry.actor)).toContain("SYSTEM");
    expect(JSON.stringify(trail)).not.toContain(person.email);
  });

  test("a person of the team cannot erase their own account", async ({ pageAs }) => {
    const admin = await openAdmin(await pageAs("superAdmin"));
    const email = (await must<{ email: string }>(admin, "GET", "/api/v1/me")).email;
    expect((await call(admin, "POST", "/api/v1/me/erasure", { confirmEmail: email })).status).toBeGreaterThanOrEqual(400);
    expect((await call(admin, "GET", "/api/v1/me")).status).toBe(200);
  });

  test("the back office deletes an account from its screen", async ({ newCustomer, pageAs }) => {
    const person = await newCustomer();
    const id = (await must<{ id: string }>(person.page, "GET", "/api/v1/me")).id;
    const admin = await openAdmin(await pageAs("superAdmin"));
    await admin.goto(`${env.urls.admin}/iam/users/${id}`);
    await admin.getByRole("button", { name: "Delete this account" }).click();
    const dialog = admin.getByRole("dialog");
    await expect(dialog.getByRole("button", { name: "Delete for good" })).toBeDisabled();
    await dialog.getByRole("textbox").fill(person.email);
    await dialog.getByRole("button", { name: "Delete for good" }).click();
    await admin.waitForURL(`${env.urls.admin}/iam/users`);
    await expect.poll(() => leftBehind(id)).toEqual([]);
  });

  test("an uploaded image loses its metadata", async ({ newCustomer }) => {
    const person = await newCustomer();
    // a PNG of one pixel with a text chunk, as a camera or an editor would leave
    const pixel = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWmMIQAAAABJRU5ErkJggg==", "base64");
    const data = Buffer.from("tEXtComment\0taken-at-my-home");
    const chunk = Buffer.alloc(data.length + 8);
    chunk.writeUInt32BE(data.length - 4, 0);
    data.copy(chunk, 4);
    chunk.writeUInt32BE(crc32(data), data.length + 4);
    const marked = Buffer.concat([pixel.subarray(0, 33), chunk, pixel.subarray(33)]);

    const { url } = await must<{ url: string }>(person.page, "POST", "/api/v1/textures", undefined, { type: "image/png", base64: marked.toString("base64") });
    const stored = await must<string>(person.page, "GET", url);
    expect(stored).toContain("IHDR");
    expect(stored).not.toContain("taken-at-my-home");
  });

  test("signing out leaves no token behind in the browser", async ({ newCustomer }) => {
    const person = await newCustomer();
    await person.page.goto(env.urls.app);
    await person.page.getByRole("button", { name: "User menu" }).click();
    await person.page.getByRole("menuitem", { name: "Sign out" }).click();
    await expect(person.page.locator("#kc-form-login")).toBeVisible();
    await person.page.goto(`${env.urls.app}/realms/kladiia/.well-known/openid-configuration`);
    const left = await person.page.evaluate(async () => ({
      tokens: Object.keys(localStorage).filter((key) => key.startsWith("oidc.user:")),
      cached: (await Promise.all((await caches.keys()).map(async (name) => (await (await caches.open(name)).keys()).map((request) => request.url)))).flat()
        .filter((url) => url.includes("/api/")),
    }));
    expect(left).toEqual({ tokens: [], cached: [] });
  });

  test("a person sees the devices signed in to their account, and only theirs", async ({ newCustomer, browser }) => {
    const person = await newCustomer();
    await newCustomer(); // somebody else, signed in at the same time
    const second = await browser.newContext();
    await signIn(await second.newPage(), "app", person.email);
    await person.page.goto(`${env.urls.app}/account`);
    const devices = person.page.getByRole("region", { name: "Signed-in devices" });
    await expect(devices.getByRole("listitem")).toHaveCount(2);
    await expect(devices.getByText("This device")).toHaveCount(1);
    await second.close();
  });
});
