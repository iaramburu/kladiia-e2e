import type { Page } from "@playwright/test";
import { env } from "../src/config/env.ts";
import { call, must, openAdmin } from "../src/data/api.ts";
import { publishTerms } from "../src/data/policies.ts";
import { expect, test } from "../src/fixtures/test.ts";

// Publishing a policy obliges every person of the environment, so this runs after every other test (project "global").

async function acceptOnScreen(page: Page, version: number) {
  const dialog = page.getByRole("dialog", { name: "Please review and accept our policies" });
  await expect(dialog).toContainText(`Version ${version}`);
  const accept = dialog.getByRole("button", { name: "Accept and continue" });
  await expect(accept).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(dialog, "it cannot be closed").toBeVisible();
  await dialog.getByRole("checkbox", { name: /Terms of use/ }).check();
  await accept.click();
  await expect(dialog).toHaveCount(0);
}

test("a published policy must be accepted before going on, and again with each new version @privacy", async ({ newCustomer, pageAs }) => {
  test.setTimeout(180_000);
  const admin = await openAdmin(await pageAs("superAdmin"));
  const first = await publishTerms(admin);
  const person = await newCustomer({ accept: false });

  await test.step("until it is accepted the API answers 428", async () => {
    expect((await call(person.page, "GET", "/api/v1/projects")).status).toBe(428);
    // their own data stays within reach
    expect((await call(person.page, "GET", "/api/v1/me")).status).toBe(200);
  });

  await test.step("accepting on screen opens the way", async () => {
    await acceptOnScreen(person.page, first);
    await expect.poll(async () => (await call(person.page, "GET", "/api/v1/projects")).status).toBe(200);
  });

  const second = await publishTerms(admin);
  expect(second).toBeGreaterThan(first);

  await test.step("a new version is asked again", async () => {
    // an old acceptance does not serve for the new one
    expect((await call(person.page, "POST", "/api/v1/me/policies/acceptances", { policies: [{ type: "TERMS", version: first }] })).status).toBe(409);
    await person.page.goto(env.urls.app);
    // the API remembers for a minute who was up to date
    await expect.poll(async () => (await call(person.page, "GET", "/api/v1/projects")).status, { timeout: 90_000, intervals: [5000] }).toBe(428);
    await acceptOnScreen(person.page, second);
    await expect.poll(async () => (await call(person.page, "GET", "/api/v1/projects")).status).toBe(200);
  });
});
