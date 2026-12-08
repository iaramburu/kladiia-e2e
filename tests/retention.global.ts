import { call, must, openAdmin } from "../src/data/api.ts";
import { withDaysAhead } from "../src/data/clock.ts";
import { KEPT_BY_DESIGN, sql } from "../src/data/database.ts";
import { unique } from "../src/data/test-data.ts";
import { expect, test } from "../src/fixtures/test.ts";

// The clock of the database moves too here (libfaketime), so the purges and the triggers that compare with now() see the years go by. It runs with the global tests,
// after the rest: a purge of years leaves no trail of what the other tests did.

const YEAR = 365;

test.describe("what is kept for years @time", () => {
  test("the audit trail is purged after two years, and what concerns money after six", async ({ pageAs, newCustomer }) => {
    test.setTimeout(240_000);
    const admin = await openAdmin(await pageAs("superAdmin"));
    const person = await newCustomer();
    const id = (await must(person.page, "GET", "/api/v1/me")).id as string;
    const role = unique("ret").replace(/[^a-z0-9]/g, "").slice(-12);
    await must(admin, "POST", "/api/v1/admin/iam/roles", { name: `admin_${role}`, description: "e2e", permissions: ["admin:audit:read"] });
    await call(admin, "DELETE", `/api/v1/admin/iam/roles/admin_${role}`);
    await must(admin, "POST", `/api/v1/admin/users/${id}/credits`, { credits: 3, reason: "e2e retention" });
    const rows = (type: string, entity: string) => Number(sql(`select count(*) from audit.audit_log where entity_type = '${type}' and entity_id = '${entity}'`));
    expect(rows("ROLE", `admin_${role}`)).toBeGreaterThan(0);
    expect(rows("USER_CREDITS", id)).toBeGreaterThan(0);

    await withDaysAhead(3 * YEAR, async () => {
      await expect.poll(() => rows("ROLE", `admin_${role}`), { timeout: 60_000 }).toBe(0);
      expect(rows("USER_CREDITS", id)).toBeGreaterThan(0);
    }, true);
    await withDaysAhead(7 * YEAR, async () => {
      await expect.poll(() => rows("USER_CREDITS", id), { timeout: 60_000 }).toBe(0);
    }, true);
  });

  test("the proof of what an erased account accepted is kept for five years and then deleted, and the database refuses to do it before", async ({ newCustomer }) => {
    test.setTimeout(240_000);
    const person = await newCustomer();
    const id = (await must(person.page, "GET", "/api/v1/me")).id as string;
    const kept = () => Number(sql(`select count(*) from account.policy_acceptances where user_id = '${id}'`));
    expect(kept()).toBeGreaterThan(0);
    await must(person.page, "POST", "/api/v1/me/erasure", { confirmEmail: person.email });
    await expect.poll(kept, { timeout: 60_000 }).toBeGreaterThan(0);
    expect(KEPT_BY_DESIGN).toContain("account.policy_acceptances");
    expect(() => sql(`delete from account.policy_acceptances where user_id = '${id}'`)).toThrow();

    await withDaysAhead(4 * YEAR, async () => {
      await new Promise((done) => setTimeout(done, 12_000));
      expect(kept()).toBeGreaterThan(0);
    }, true);
    await withDaysAhead(6 * YEAR, async () => {
      await expect.poll(kept, { timeout: 60_000 }).toBe(0);
    }, true);
  });
});
