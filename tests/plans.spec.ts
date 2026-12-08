import { call, must, openAdmin } from "../src/data/api.ts";
import { collection, spec } from "../src/data/content.ts";
import { env } from "../src/config/env.ts";
import { expect, test } from "../src/fixtures/test.ts";
import { unique } from "../src/data/test-data.ts";

const PAID = { outcome: "SUCCESS" };
const DECLINED = { outcome: "CARD_ERROR", cardNumber: "4000 0000 0000 0002" };

test.describe("plans, payments and limits @plans", () => {
  test("the plans are public and come from the catalog", async ({ page }) => {
    await page.goto("https://e2e.test");
    const catalog = await page.evaluate(async () => (await (await fetch("https://api.e2e.test/api/v1/plans")).json()) as { plans: { code: string; monthlyPriceCents: number }[] });
    expect(catalog.plans.map((plan) => plan.code)).toEqual(expect.arrayContaining(["FREE", "PRO", "STUDIO", "ENTERPRISE"]));
    expect(catalog.plans.find((plan) => plan.code === "FREE")?.monthlyPriceCents).toBe(0);
    expect(catalog.plans.find((plan) => plan.code === "PRO")?.monthlyPriceCents).toBeGreaterThan(0);
  });

  test("a declined card changes nothing, an accepted one changes the plan", async ({ newCustomer }) => {
    const { page } = await newCustomer();
    const plan = (await must(page, "GET", "/api/v1/me")).plan;
    expect(plan).toBe("FREE");

    const refused = await call(page, "POST", "/api/v1/billing/subscription", { plan: "PRO", billingPeriod: "MONTHLY", payment: DECLINED });
    expect(refused.status).toBe(402);
    expect(refused.body.type).toContain("payment-declined");
    expect((await must(page, "GET", "/api/v1/me")).plan).toBe("FREE");

    const change = await must(page, "POST", "/api/v1/billing/subscription", { plan: "PRO", billingPeriod: "YEARLY", payment: PAID });
    expect(change.plan).toBe("PRO");
    const me = await must(page, "GET", "/api/v1/me");
    expect(me.plan).toBe("PRO");
    expect(me.billingPeriod).toBe("YEARLY");
    expect(me.maxProjects === -1 || me.maxProjects > 3).toBe(true);

    const back = await must(page, "POST", "/api/v1/billing/subscription", { plan: "FREE", billingPeriod: "MONTHLY", payment: PAID });
    expect(back.priceCents).toBe(0);
  });

  test("credits are bought with an accepted card and not with a declined one", async ({ newCustomer }) => {
    const { page } = await newCustomer();
    const refused = await call(page, "POST", "/api/v1/billing/credit-packs", { pack: "SMALL", payment: DECLINED });
    expect(refused.status).toBe(402);
    expect((await must(page, "GET", "/api/v1/me")).credits.extra).toBe(0);

    const bought = await must(page, "POST", "/api/v1/billing/credit-packs", { pack: "SMALL", payment: PAID });
    expect(bought.credits).toBeGreaterThan(0);
    expect((await must(page, "GET", "/api/v1/me")).credits.extra).toBe(bought.credits);
  });

  test("a paid download of another format is used once, on the format that was bought", async ({ newCustomer }) => {
    const { page } = await newCustomer();
    expect((await call(page, "POST", "/api/v1/exports/authorize", { item: "PDF" })).status).toBe(402);

    const credit = await must(page, "POST", "/api/v1/billing/export-credits", { item: "PDF", payment: PAID });
    expect((await call(page, "POST", "/api/v1/exports/authorize", { item: "CSV", creditId: credit.creditId })).status).toBeGreaterThanOrEqual(400);
    expect((await call(page, "POST", "/api/v1/exports/authorize", { item: "PDF", creditId: credit.creditId })).status).toBeLessThan(300);
    expect((await call(page, "POST", "/api/v1/exports/authorize", { item: "PDF", creditId: credit.creditId })).status).toBeGreaterThanOrEqual(400);
  });

  test("the bundle is one payment for every format, and it is used once", async ({ newCustomer }) => {
    const { page } = await newCustomer();
    const credit = await must(page, "POST", "/api/v1/billing/export-credits", { item: "BUNDLE", payment: PAID });
    expect((await call(page, "POST", "/api/v1/exports/authorize", { item: "BUNDLE", creditId: credit.creditId })).status).toBeLessThan(300);
    expect((await call(page, "POST", "/api/v1/exports/authorize", { item: "BUNDLE", creditId: credit.creditId })).status).toBeGreaterThanOrEqual(400);
  });

  test("the plan limits the boards, and the refusal says what is missing", async ({ newCustomer }) => {
    const { page } = await newCustomer();
    const max = (await must(page, "GET", "/api/v1/me")).maxBoards as number;
    for (let i = 0; i < max; i++) await must(page, "POST", "/api/v1/collections", collection(unique(`c${i}`)));
    const refused = await call(page, "POST", "/api/v1/collections", collection(unique("over")));
    expect(refused.status).toBe(402);
    expect(refused.body.type).toContain("board-limit-reached");
  });

  test("a plan that is not the free one lifts the limit of boards", async ({ newCustomer }) => {
    const { page } = await newCustomer();
    await must(page, "POST", "/api/v1/billing/subscription", { plan: "PRO", billingPeriod: "MONTHLY", payment: PAID });
    const max = (await must(page, "GET", "/api/v1/me")).maxBoards as number;
    for (let i = 0; i < 4; i++) await must(page, "POST", "/api/v1/collections", collection(unique(`c${i}`)));
    expect(max === -1 || max > 3).toBe(true);
  });
});

test.describe("payments with the test gateway @plans", () => {
  test("what needs the payment provider is refused, and a notice nobody signed is not heard", async ({ newCustomer }) => {
    const { page } = await newCustomer();
    for (const [method, path, body] of [
      ["POST", "/api/v1/billing/checkout", { kind: "PLAN", plan: "PRO", billingPeriod: "MONTHLY" }],
      ["DELETE", "/api/v1/billing/subscription", undefined],
      ["POST", "/api/v1/billing/payment-method", undefined],
    ] as const) {
      const answer = await call(page, method, path, body);
      expect(answer.status, `${method} ${path}`).toBe(409);
      expect(answer.body.type).toContain("payments-disabled");
    }
    expect((await call(page, "POST", "/api/v1/billing/paddle/webhook", { event_type: "transaction.completed" })).status).toBe(401);
  });

  test("a declined card buys no download either", async ({ newCustomer }) => {
    const { page } = await newCustomer();
    const refused = await call(page, "POST", "/api/v1/billing/export-credits", { item: "PDF", payment: DECLINED });
    expect(refused.status).toBe(402);
    expect(refused.body.type).toContain("payment-declined");
    expect((await call(page, "POST", "/api/v1/exports/authorize", { item: "PDF" })).status).toBe(402);
  });
});

test.describe("what the back office decides about prices @plans", () => {
  test("a price edited there reaches the public catalog and the app, and goes back", async ({ pageAs, newCustomer }) => {
    const admin = await openAdmin(await pageAs("superAdmin"));
    const person = await newCustomer();
    const plans = await must<{ code: string; monthlyPriceCents: number; yearlyPriceCents: number; exportPrices: unknown[]; features: unknown[]; creditPacks: unknown[] }[]>(admin, "GET", "/api/v1/admin/plans");
    const pro = plans.find((plan) => plan.code === "PRO")!;
    const update = (monthlyPriceCents: number) => must(admin, "PUT", "/api/v1/admin/plans/PRO", { monthlyPriceCents, yearlyPriceCents: pro.yearlyPriceCents, exportPrices: pro.exportPrices, features: pro.features, creditPacks: pro.creditPacks });
    const published = async () => (await must<{ plans: { code: string; monthlyPriceCents: number }[] }>(person.page, "GET", "/api/v1/plans")).plans.find((plan) => plan.code === "PRO")?.monthlyPriceCents;
    try {
      await update(pro.monthlyPriceCents + 111);
      await expect.poll(published, { timeout: 30_000 }).toBe(pro.monthlyPriceCents + 111);
    } finally {
      await update(pro.monthlyPriceCents);
    }
    await expect.poll(published, { timeout: 30_000 }).toBe(pro.monthlyPriceCents);
  });

  test("the cost of an action of the AI is edited there and the app is told", async ({ pageAs, newCustomer }) => {
    const admin = await openAdmin(await pageAs("superAdmin"));
    const person = await newCustomer();
    const costOf = async () => (await must<{ actionCosts: { actionType: string; baseCredits: number }[] }>(person.page, "GET", "/api/v1/config")).actionCosts.find((cost) => cost.actionType === "CREATE_FROM_SCRATCH")?.baseCredits;
    const before = (await costOf())!;
    try {
      await must(admin, "PUT", "/api/v1/admin/action-costs/CREATE_FROM_SCRATCH", { baseCredits: before + 2 });
      await expect.poll(costOf, { timeout: 30_000 }).toBe(before + 2);
    } finally {
      await must(admin, "PUT", "/api/v1/admin/action-costs/CREATE_FROM_SCRATCH", { baseCredits: before });
    }
    await expect.poll(costOf, { timeout: 30_000 }).toBe(before);
  });

  test("credits given as a compensation reach the account and are audited", async ({ pageAs, newCustomer }) => {
    const admin = await openAdmin(await pageAs("superAdmin"));
    const person = await newCustomer();
    const id = (await must(person.page, "GET", "/api/v1/me")).id;
    await must(admin, "POST", `/api/v1/admin/users/${id}/credits`, { credits: 7, reason: "e2e compensation" });
    expect((await must(person.page, "GET", "/api/v1/me")).credits.extra).toBe(7);
    const trail = await must(admin, "GET", `/api/v1/admin/audit?entityType=USER_CREDITS&entityId=${id}`);
    expect(trail.totalElements).toBeGreaterThan(0);
  });

  test("the analytics count what was sold", async ({ pageAs, newCustomer }) => {
    const admin = await openAdmin(await pageAs("superAdmin"));
    const person = await newCustomer();
    await must(person.page, "POST", "/api/v1/billing/credit-packs", { pack: "SMALL", payment: PAID });
    const analytics = await must(admin, "GET", "/api/v1/admin/analytics");
    expect(analytics.creditPacksSold30d).toBeGreaterThan(0);
    expect(analytics.creditRevenue30dCents).toBeGreaterThan(0);
  });
});

test.describe("the screens of plans and credits @plans", () => {
  test("the account screen shows the plan and its limits, and credits are bought from it at the price of the catalog", async ({ newCustomer }) => {
    const { page } = await newCustomer();
    const me = await must(page, "GET", "/api/v1/me");
    await page.goto(`${env.urls.app}/account`);
    await expect(page.getByText("My account")).toBeVisible();
    await expect(page.getByText(String(me.maxProjects)).first()).toBeVisible();

    await page.getByRole("button", { name: "Buy credits" }).click();
    const pack = me.entitlements.creditPacks?.[0];
    const small = pack ? `${(pack.priceCents / 100).toFixed(2)}` : "";
    await expect(page.getByRole("button", { name: new RegExp(`Buy for ${small.replace(".", "[.,]")}`) })).toBeVisible();
    await page.getByRole("button", { name: /^Buy for/ }).first().click();
    await expect(page.getByRole("heading", { name: "Payment" })).toBeVisible();
    await page.getByRole("button", { name: /^Pay / }).click();

    await expect.poll(async () => (await must(page, "GET", "/api/v1/me")).credits.extra, { timeout: 20_000 }).toBeGreaterThan(0);
  });

  test("a card error shown on the screen charges nothing", async ({ newCustomer }) => {
    const { page } = await newCustomer();
    await page.goto(`${env.urls.app}/account`);
    await page.getByRole("button", { name: "Buy credits" }).click();
    await page.getByRole("button", { name: /^Buy for/ }).first().click();
    await page.getByLabel("A card error").check();
    await page.getByRole("button", { name: /^Pay / }).click();
    await expect(page.getByRole("heading", { name: "Payment" })).toBeVisible();
    expect((await must(page, "GET", "/api/v1/me")).credits.extra).toBe(0);
  });

  test("the plan is changed from the plan screen with a card, and the screen says so", async ({ newCustomer }) => {
    const { page } = await newCustomer();
    await page.goto(`${env.urls.app}/plan`);
    await expect(page.getByRole("heading", { name: "Choose a plan" })).toBeVisible();
    await page.getByRole("button", { name: "Choose PRO" }).click();
    await expect(page.getByRole("heading", { name: "Payment" })).toBeVisible();
    await page.getByRole("button", { name: /^Pay / }).click();
    await expect.poll(async () => (await must(page, "GET", "/api/v1/me")).plan, { timeout: 20_000 }).toBe("PRO");
    await page.reload();
    await expect(page.getByRole("region", { name: "Where your plan stands" }).getByText("PRO").first()).toBeVisible({ timeout: 20_000 });
  });
});

test.describe("what a plan no longer allows @plans", () => {
  const PRO = { plan: "PRO", billingPeriod: "MONTHLY", payment: PAID };
  const FREE = { plan: "FREE", billingPeriod: "MONTHLY", payment: PAID };

  /** A customer with five projects and five collections, made on PRO and then back on FREE, which includes three of each. */
  const overTheLimit = async (page: Parameters<typeof must>[0]) => {
    await must(page, "POST", "/api/v1/billing/subscription", PRO);
    const projects: { id: string }[] = [];
    const collections: { id: string; name: string }[] = [];
    for (let i = 0; i < 5; i++) {
      const name = unique(`down${i}`);
      projects.push(await must(page, "POST", "/api/v1/projects", { name, spec: spec(name) }));
      collections.push({ name, id: (await must<{ id: string }>(page, "POST", "/api/v1/collections", collection(name))).id });
    }
    await must(page, "POST", "/api/v1/billing/subscription", FREE);
    return { projects, collections };
  };

  test("going down a plan keeps what there is, which can be read and deleted but not added to", async ({ newCustomer }) => {
    const { page } = await newCustomer();
    const { projects, collections } = await overTheLimit(page);

    expect((await must<unknown[]>(page, "GET", "/api/v1/projects")).length).toBe(5);
    expect((await must<unknown[]>(page, "GET", "/api/v1/collections")).length).toBe(5);
    expect((await call(page, "POST", "/api/v1/projects", { name: "more", spec: spec("more") })).status).toBe(402);
    expect((await call(page, "POST", "/api/v1/collections", collection(unique("more")))).status).toBe(402);
    await must(page, "DELETE", `/api/v1/projects/${projects[0]!.id}`);
    await must(page, "DELETE", `/api/v1/collections/${collections[0]!.id}`);
  });

  test("a collection over the limit can still be changed without adding formats", async ({ newCustomer }) => {
    const { page } = await newCustomer();
    const { collections } = await overTheLimit(page);

    await must(page, "PUT", `/api/v1/collections/${collections[0]!.id}`, collection(`${collections[0]!.name}-renamed`));
  });

  test("a plan without offcuts takes none, however they are sent, and saves nothing", async ({ newCustomer }) => {
    const { page } = await newCustomer();
    const plain = collection(unique("plain"));
    const offcuts = { ...plain, name: unique("offcuts"), formats: [{ ...plain.formats[0]!, remnant: true }] };
    const { id } = await must<{ id: string }>(page, "POST", "/api/v1/collections", plain);

    for (const [method, path, body] of [
      ["POST", "/api/v1/collections", offcuts],
      ["PUT", `/api/v1/collections/${id}`, offcuts],
      ["POST", "/api/v1/boards/import", { collections: [offcuts] }],
    ] as const) {
      const answer = await call(page, method, path, body);
      expect(answer.status, `${method} ${path}`).toBe(402);
      expect(answer.body.type).toContain("remnants-require-plan");
    }
    const kept = await must(page, "GET", "/api/v1/collections");
    expect(kept.length).toBe(1);
    expect(JSON.stringify(kept)).not.toContain(offcuts.name);
  });
});
