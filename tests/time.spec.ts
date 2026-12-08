import { call, must, openAdmin } from "../src/data/api.ts";
import { setDaysAhead, withDaysAhead } from "../src/data/clock.ts";
import { sql } from "../src/data/database.ts";
import { unique } from "../src/data/test-data.ts";
import { expect, test } from "../src/fixtures/test.ts";

// The backend of the environment has its clock moved by a file (src/data/clock.ts) and purges every few seconds, so that what depends on time is tested without waiting.

const PAID = { outcome: "SUCCESS" };
const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWmMIQAAAABJRU5ErkJggg==";

test.afterEach(() => setDaysAhead(0));

test.describe("what depends on time @time", () => {
  test("the credits of the month start again with the next month", async ({ newCustomer }) => {
    const { page } = await newCustomer();
    await must(page, "POST", "/api/v1/billing/subscription", { plan: "PRO", billingPeriod: "MONTHLY", payment: PAID });
    const id = (await must(page, "GET", "/api/v1/me")).id as string;
    sql(`insert into account.ai_usage (user_id, input_tokens, output_tokens, credits, action) values ('${id}', 1000, 1000, 7, 'CREATE')`);

    const before = (await must(page, "GET", "/api/v1/me")).credits;
    expect(before.usedThisMonth).toBe(7);

    await withDaysAhead(40, async () => {
      const after = (await must(page, "GET", "/api/v1/me")).credits;
      expect(after.usedThisMonth).toBe(0);
      expect(new Date(after.renewsAt).getTime()).toBeGreaterThan(new Date(before.renewsAt).getTime());
    });
    expect((await must(page, "GET", "/api/v1/me")).credits.usedThisMonth).toBe(7);
  });

  test("a maintenance that is scheduled starts and ends by itself", async ({ pageAs, newCustomer }) => {
    const admin = await openAdmin(await pageAs("superAdmin"));
    const person = await newCustomer();
    const at = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
    try {
      await must(admin, "PUT", "/api/v1/admin/maintenance", { startsAt: at(2), endsAt: at(3), messages: { en: "Scheduled by e2e" } });
      expect((await call(person.page, "GET", "/api/v1/projects")).status).toBe(200); // not yet

      await withDaysAhead(2.5, async () => {
        await expect.poll(async () => (await call(person.page, "GET", "/api/v1/projects")).status, { timeout: 30_000 }).toBe(503);
      });
      await withDaysAhead(4, async () => {
        await expect.poll(async () => (await call(person.page, "GET", "/api/v1/projects")).status, { timeout: 30_000 }).toBe(200);
      });
    } finally {
      await call(admin, "DELETE", "/api/v1/admin/maintenance");
    }
  });

  test("the records of use older than the retention are purged, and the recent ones are not", async ({ newCustomer }) => {
    const { page } = await newCustomer();
    const id = (await must(page, "GET", "/api/v1/me")).id as string;
    for (const days of [1, 401]) {
      sql(`insert into account.ai_usage (user_id, input_tokens, output_tokens, credits, action, created_at) values ('${id}', 1, 1, 1, 'CREATE', now() - interval '${days} days')`);
      sql(`insert into design.project_design_runs (user_id, source, created_at) values ('${id}', 'AI', now() - interval '${days} days')`);
    }
    const rows = () => [sql(`select count(*) from account.ai_usage where user_id = '${id}'`), sql(`select count(*) from design.project_design_runs where user_id = '${id}'`)];
    expect(rows()).toEqual(["2", "2"]);

    await expect.poll(rows, { timeout: 40_000 }).toEqual(["1", "1"]); // only the one of a day ago is left
  });

  test("an image that no collection uses is purged after 30 days, and one that a collection uses is not", async ({ newCustomer }) => {
    const { page } = await newCustomer();
    const used = (await must(page, "POST", "/api/v1/textures", undefined, { type: "image/png", base64: PIXEL })).url as string;
    const lost = (await must(page, "POST", "/api/v1/textures", undefined, { type: "image/png", base64: PIXEL })).url as string;
    const recent = (await must(page, "POST", "/api/v1/textures", undefined, { type: "image/png", base64: PIXEL })).url as string;
    await must(page, "POST", "/api/v1/collections", {
      name: unique("tex"), material: "MDF", hasGrain: false, textureUrl: used,
      formats: [{ thicknessMm: 18, sheetWidthMm: 2440, sheetHeightMm: 1220, kerfMm: 3, costPerSheet: 40, quantity: 1, remnant: false }],
    });
    for (const url of [used, lost]) sql(`update stock.stock_textures set created_at = now() - interval '31 days' where id::text = '${url.split("/").pop()}'`);

    await expect.poll(async () => (await call(page, "GET", lost)).status, { timeout: 40_000 }).toBe(404);
    expect((await call(page, "GET", used)).status).toBe(200);
    expect((await call(page, "GET", recent)).status).toBe(200);
  });
});
