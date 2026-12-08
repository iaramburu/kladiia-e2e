import type { Page } from "@playwright/test";
import { call, must, openAdmin } from "../src/data/api.ts";
import { dump, sql } from "../src/data/database.ts";
import { buy } from "../src/data/purchases.ts";
import { expect, test } from "../src/fixtures/test.ts";

// The money and its traces: what is charged is the price of the catalog, a payment that fails leaves nothing but its trace, and the books outlive the person.

const accountOf = async (page: Page) => (await must<{ id: string }>(page, "GET", "/api/v1/me")).id;
const sales = (id: string) => Number(sql(`select (select count(*) from account.billing_credit_ledger where user_id = '${id}') + (select count(*) from account.billing_export_purchases where user_id = '${id}')`));

interface Trail { totalElements: number; content: { actor: string; beforeState: string | null; afterState: string | null; origin: string | null }[] }

test.describe("the money and its books @plans", () => {
  test("a price sent by the client is not the one that is charged", async ({ newCustomer }) => {
    const { page } = await newCustomer();
    const id = await accountOf(page);
    const price = (await must(page, "GET", "/api/v1/me")).entitlements.exportPrices.find((one: { item: string }) => one.item === "DXF").priceCents as number;

    await buy(page, { kind: "EXPORT", item: "DXF" }, { priceCents: 1 });

    const charged = sql(`select price_cents from account.billing_export_purchases where user_id = '${id}'`);
    // the extra field is ignored and the price is the catalog's
    expect(charged).toBe(String(price));
  });

  test("what was sold stays in the books, with no person, after the account is erased", async ({ newCustomer }) => {
    const person = await newCustomer();
    const id = await accountOf(person.page);
    await buy(person.page, { kind: "CREDIT_PACK", pack: "SMALL" });
    await buy(person.page, { kind: "EXPORT", item: "PDF" });
    const rows = (table: string, column: string, values: string[]) => sql(`select ${column} from account.${table} where id::text in ('${values.join("','")}') order by 1`);
    const idsOf = (table: string) => sql(`select id from account.${table} where user_id = '${id}'`).split("\n");
    const ledger = idsOf("billing_credit_ledger");
    const purchases = idsOf("billing_export_purchases");
    const money = () => [rows("billing_credit_ledger", "price_cents", ledger), rows("billing_export_purchases", "price_cents", purchases)];
    const before = money();

    await must(person.page, "POST", "/api/v1/me/erasure", { confirmEmail: person.email });

    await expect.poll(() => sales(id)).toBe(0);
    expect(money()).toEqual(before);
    expect(rows("billing_credit_ledger", "coalesce(actor, '') || coalesce(reason, '')", ledger)).toBe("");
  });
});

test.describe("what the audit keeps @privacy", () => {
  test("a compensation says who gave it, from where, and the balance before and after", async ({ newCustomer, pageAs }) => {
    const person = await newCustomer();
    const id = await accountOf(person.page);
    const admin = await openAdmin(await pageAs("superAdmin"));

    await must(admin, "POST", `/api/v1/admin/users/${id}/credits`, { credits: 5, reason: "e2e audit" });

    const [entry] = (await must<Trail>(admin, "GET", `/api/v1/admin/audit?entityType=USER_CREDITS&entityId=${id}`)).content;
    expect(entry!.actor).not.toBe("SYSTEM");
    expect(entry!.origin).toMatch(/ip=.+; ua=.+; req=[0-9a-f-]{36}/);
    expect(entry!.beforeState).toBeTruthy();
    expect(entry!.afterState).toContain("e2e audit");
    expect(entry!.afterState).not.toBe(entry!.beforeState);
  });

  test("reading the lists of the back office leaves no entry", async ({ pageAs }) => {
    const admin = await openAdmin(await pageAs("superAdmin"));
    await must(admin, "GET", "/api/v1/admin/audit");
    const last = () => sql("select coalesce(max(id::text::bigint), 0) from audit.audit_log");
    const before = last();

    for (const path of ["audit", "plans", "suppliers", "analytics"]) await must(admin, "GET", `/api/v1/admin/${path}`);

    expect(last()).toBe(before);
  });
});
