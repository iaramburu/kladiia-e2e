import type { Page } from "@playwright/test";
import { env } from "../src/config/env.ts";
import { messagesOf, newMessage } from "../src/data/mailbox.ts";
import { call, must, openAdmin } from "../src/data/api.ts";
import {
  billed, breakNext, BRIDGE, callsOf, cancelInPaddle, CARDS, deliver, moveNextBillInPaddle, notify, operationsOf, paddleApi, paidTransaction, payInWindow, remoteSubscription,
  sandboxReady, transaction, useFake, usePaddle,
} from "../src/data/paddle.ts";
import { expect, test, type Person } from "../src/fixtures/test.ts";

// Payments, subscriptions and changes of plan against the SANDBOX of Paddle. The backend of the whole environment is started again with that provider, so these run
// with the global tests, after the rest, and give it back with the fake gateway. The ones that need a renewal or an approved refund take about 40 minutes: they run
// only with E2E_RENEWALS=1.

type Plan = "FREE" | "PRO" | "STUDIO" | "ENTERPRISE";
type Period = "MONTHLY" | "YEARLY";

interface Catalog {
  plans: { code: Plan; monthlyPriceCents: number; yearlyPriceCents: number }[];
}

/** A customer who pays a subscription made in the sandbox. */
interface Subscriber extends Person {
  id: string;
}

test.skip(!sandboxReady(), "no credentials of a Paddle sandbox (E2E_PADDLE_API_KEY, E2E_PADDLE_CLIENT_TOKEN)");

/** The subscriptions made by the running test: they are cancelled when it ends. */
const made: string[] = [];

test.beforeAll(async () => {
  test.setTimeout(400_000);
  if (sandboxReady()) await usePaddle();
});
test.afterAll(async () => {
  test.setTimeout(400_000);
  if (sandboxReady()) await useFake();
});
test.beforeEach(() => {
  test.setTimeout(240_000);
  if (BRIDGE) test.info().annotations.push({ type: "bridge", description: "the notices are sent by the test, not by Paddle" });
});
test.afterEach(async () => {
  for (const id of made.splice(0)) await cancelInPaddle(id);
});

const SLOW = { intervals: [2000], timeout: 90_000 };
const me = (page: Page) => must(page, "GET", "/api/v1/me");
const subscription = (page: Page) => must(page, "GET", "/api/v1/billing/subscription");
const planOf = async (page: Page) => {
  const found = await me(page);
  return `${found.plan} ${found.billingPeriod}`;
};
const price = async (page: Page, plan: Plan, period: Period) => {
  const found = (await must<Catalog>(page, "GET", "/api/v1/plans")).plans.find((p) => p.code === plan)!;
  return period === "YEARLY" ? found.yearlyPriceCents : found.monthlyPriceCents;
};
const checkout = (page: Page, plan: Plan, billingPeriod: Period = "MONTHLY") => call(page, "POST", "/api/v1/billing/checkout", { kind: "PLAN", plan, billingPeriod });
const quote = (page: Page, plan: Plan, billingPeriod: Period = "MONTHLY") => call(page, "POST", "/api/v1/billing/quote", { plan, billingPeriod });
const gap = (a: string | Date, b: string | Date) => Math.abs(new Date(a).getTime() - new Date(b).getTime());
const yearAfter = (date: string) => {
  const next = new Date(date);
  next.setUTCFullYear(next.getUTCFullYear() + 1);
  return next;
};
/** What a subscription is billed at each period, as Paddle has it. */
const priceInPaddle = async (id: string) => {
  const found = await remoteSubscription(id);
  return { cents: Number(found.items[0].price.unit_price.amount), cycle: found.billing_cycle.interval as "month" | "year" };
};

/** A refusal of the API: its status and its problem. */
function refused(answer: { status: number; body: any }, status: number, problem: string) {
  expect(answer.status, JSON.stringify(answer.body)).toBe(status);
  expect(answer.body.type).toContain(problem);
}

/** Pays, in the real window opened on the page of the payment link, what the checkout prepared. */
async function pay(page: Page, transactionId: string, card = CARDS.ok) {
  await page.goto(`${env.urls.app}/checkout?_ptxn=${transactionId}`);
  await payInWindow(page, card);
  const paid = await paidTransaction(page, transactionId);
  await deliver.paid(transactionId);
  return paid;
}

async function subscriber(newCustomer: () => Promise<Person>, plan: Plan = "PRO", period: Period = "MONTHLY", card = CARDS.ok): Promise<Subscriber> {
  const person = await newCustomer();
  const bought = await checkout(person.page, plan, period);
  expect(bought.status, JSON.stringify(bought.body)).toBeLessThan(300);
  const id = (await pay(person.page, bought.body.transactionId, card)).subscription_id as string;
  made.push(id);
  await expect.poll(() => planOf(person.page), SLOW).toBe(`${plan} ${period}`);
  await expect.poll(async () => (await subscription(person.page)).nextBilledAt ?? null, SLOW).not.toBeNull();
  return { ...person, id };
}

async function order(page: Page, request: object, card = CARDS.ok) {
  const bought = await must(page, "POST", "/api/v1/billing/checkout", request);
  await pay(page, bought.transactionId, card);
  await expect.poll(async () => (await must(page, "GET", `/api/v1/billing/orders/${bought.orderId}`)).status, SLOW).toBe("PAID");
  return bought as { orderId: string; transactionId: string };
}

test.describe("buying through the payment provider @plans", () => {
  test("a first subscription is paid in the window and granted by the notice", async ({ newCustomer }) => {
    const { page } = await newCustomer();
    await page.goto(`${env.urls.app}/plan`);
    await page.getByRole("button", { name: "Choose PRO" }).first().click();
    const dialog = page.getByRole("dialog", { name: "Payment" });
    await expect(dialog.getByLabel("Card number")).toHaveCount(0);
    const prepared = page.waitForResponse((r) => r.url().endsWith("/api/v1/billing/checkout") && r.request().method() === "POST");
    await dialog.getByRole("button", { name: /^Pay / }).click();
    const { transactionId } = (await (await prepared).json()) as { transactionId: string };

    await payInWindow(page);
    const paid = await paidTransaction(page, transactionId);
    made.push(paid.subscription_id);
    await deliver.paid(transactionId);

    await expect.poll(() => planOf(page), SLOW).toBe("PRO YEARLY");
    expect(Number(paid.details.totals.grand_total)).toBe(await price(page, "PRO", "YEARLY"));
    await page.goto(`${env.urls.app}/plan`);
    await expect(page.getByText(/Next payment on/)).toBeVisible();
  });

  test("closing the window without paying changes nothing", async ({ newCustomer }) => {
    const { page } = await newCustomer();
    await page.goto(`${env.urls.app}/plan`);
    await page.getByRole("button", { name: "Choose PRO" }).first().click();
    await page.getByRole("dialog", { name: "Payment" }).getByRole("button", { name: /^Pay / }).click();
    const frame = page.frameLocator('iframe[name="paddle_frame"]');
    await frame.getByTestId("wideOverlayCloseIcon").or(frame.getByRole("button", { name: /close/i })).first().click({ timeout: 60_000 });
    await expect(page.locator('iframe[name="paddle_frame"]')).toBeHidden();
    await expect(page.getByRole("dialog", { name: "Payment" })).toBeVisible();
    expect(await planOf(page)).toBe("FREE MONTHLY");
  });

  test("a card refused in the window grants nothing", async ({ newCustomer }) => {
    const { page } = await newCustomer();
    const bought = (await checkout(page, "PRO")).body;
    await page.goto(`${env.urls.app}/checkout?_ptxn=${bought.transactionId}`);
    await payInWindow(page, CARDS.declined);

    await expect.poll(async () => (await transaction(bought.transactionId)).payments?.[0]?.status, SLOW).toBe("error");

    expect((await must(page, "GET", `/api/v1/billing/orders/${bought.orderId}`)).status).toBe("PENDING");
    expect(await planOf(page)).toBe("FREE MONTHLY");
  });

  test("a card that asks for 3DS is paid after the challenge", async ({ newCustomer }) => {
    const { page } = await newCustomer();
    await order(page, { kind: "CREDIT_PACK", pack: "SMALL", immediateSupplyConsent: true }, CARDS.threeDs);
    expect((await me(page)).credits.extra).toBeGreaterThan(0);
  });

  test("the page of the payment link says so when the window cannot be opened", async ({ newCustomer }) => {
    const { page } = await newCustomer();
    await page.route("https://cdn.paddle.com/paddle/v2/paddle.js", (route) => route.abort());
    await page.goto(`${env.urls.app}/checkout?_ptxn=txn_unknown`);
    await expect(page.getByRole("status")).toContainText("could not be opened");
  });

  test("a provider that fails is a neutral error and grants nothing", async ({ newCustomer }) => {
    const { page } = await newCustomer();
    await breakNext("transaction");
    refused(await checkout(page, "PRO"), 502, "payment-provider-failed");
    expect(await planOf(page)).toBe("FREE MONTHLY");
  });

  test("the test gateway is closed, and what needs a subscription is refused without one", async ({ newCustomer }) => {
    const { page } = await newCustomer();
    const payment = { outcome: "SUCCESS" };
    refused(await call(page, "POST", "/api/v1/billing/subscription", { plan: "PRO", billingPeriod: "MONTHLY", payment }), 409, "payments-disabled");
    refused(await call(page, "POST", "/api/v1/billing/credit-packs", { pack: "SMALL", payment }), 409, "payments-disabled");
    refused(await call(page, "POST", "/api/v1/billing/export-credits", { item: "PDF", payment }), 409, "payments-disabled");
    refused(await call(page, "DELETE", "/api/v1/billing/subscription"), 409, "no-subscription");
    refused(await call(page, "POST", "/api/v1/billing/payment-method"), 409, "no-subscription");
    refused(await quote(page, "FREE"), 409, "plan-unchanged");
    expect((await call(page, "GET", "/api/v1/billing/subscription")).status).toBe(204);
    expect((await call(page, "GET", "/api/v1/billing/orders/00000000-0000-0000-0000-000000000000")).status).toBe(404);
  });

  test("a notice that is not signed by the provider, or is old, grants nothing", async ({ newCustomer }) => {
    const { page } = await newCustomer();
    const bought = await must(page, "POST", "/api/v1/billing/checkout", { kind: "CREDIT_PACK", pack: "SMALL", immediateSupplyConsent: true });
    const forged = { event_type: "transaction.completed", data: { id: bought.transactionId, custom_data: { order_id: bought.orderId } } };

    expect((await notify(forged, { badSignature: true })).status).toBe(401);
    expect((await notify(forged, { ageSeconds: 3600 })).status).toBe(401);
    expect((await me(page)).credits.extra).toBe(0);
  });

  test("a notice that arrives twice grants once", async ({ newCustomer }) => {
    const { page } = await newCustomer();
    const bought = await order(page, { kind: "CREDIT_PACK", pack: "SMALL", immediateSupplyConsent: true });
    const extra = (await me(page)).credits.extra as number;

    await deliver.again("transaction.completed", bought.transactionId);

    expect((await me(page)).credits.extra).toBe(extra);
  });

  test("a refunded pack takes back the credits not spent", async ({ newCustomer }) => {
    const { page } = await newCustomer();
    const bought = await order(page, { kind: "CREDIT_PACK", pack: "SMALL", immediateSupplyConsent: true });
    const total = (await transaction(bought.transactionId)).details.totals.grand_total as string;

    // the notice as Paddle sends it for an approved refund, signed by the test: making the refund in the sandbox is a test of its own
    const answer = await notify({ event_type: "adjustment.updated", data: { action: "refund", status: "approved", transaction_id: bought.transactionId, totals: { total } } });

    expect(answer.status).toBeLessThan(300);
    await expect.poll(async () => (await me(page)).credits.extra, SLOW).toBe(0);
    expect((await must(page, "GET", `/api/v1/billing/orders/${bought.orderId}`)).status).toBe("REFUNDED");
  });

  test("a paid download is used once, on what was bought", async ({ newCustomer }) => {
    const { page } = await newCustomer();
    const bought = await order(page, { kind: "EXPORT", item: "PDF", immediateSupplyConsent: true });
    const use = (item: string) => call(page, "POST", "/api/v1/exports/authorize", { item, creditId: bought.orderId });

    expect((await use("CSV")).status).toBeGreaterThanOrEqual(400);
    expect((await use("PDF")).status).toBeLessThan(300);
    expect((await use("PDF")).status).toBeGreaterThanOrEqual(400);
  });

  test("a pack is only sold to somebody who gives up the withdrawal, and the order keeps it", async ({ newCustomer }) => {
    const { page } = await newCustomer();
    refused(await call(page, "POST", "/api/v1/billing/checkout", { kind: "CREDIT_PACK", pack: "SMALL" }), 400, "consent-required");
    await page.goto(`${env.urls.app}/plan`);
    await page.getByRole("button", { name: "Buy credits" }).click();
    await page.getByRole("button", { name: /^Buy for / }).first().click();
    const dialog = page.getByRole("dialog", { name: "Payment" });
    const pay = dialog.getByRole("button", { name: /^Pay / });
    await expect(pay).toBeDisabled();

    await dialog.getByRole("checkbox", { name: /lose my right of withdrawal/ }).check();
    const prepared = page.waitForResponse((r) => r.url().endsWith("/api/v1/billing/checkout") && r.request().method() === "POST");
    await pay.click();

    expect((await prepared).status()).toBe(201);
    await expect(page.locator('iframe[name="paddle_frame"]')).toBeVisible();
    const exported = await must(page, "GET", "/api/v1/me/export");
    expect(JSON.stringify(exported)).toMatch(/"consented_at":"\d{4}-/);
  });

  test("a paid pack is confirmed by e-mail with the consent that was given", async ({ newCustomer }) => {
    const { page, email } = await newCustomer();
    const before = await messagesOf(email);

    const bought = await order(page, { kind: "CREDIT_PACK", pack: "SMALL", immediateSupplyConsent: true });

    const text = await newMessage(email, before);
    expect(text).toContain(bought.orderId);
    expect(text).toContain("lose your right of withdrawal");
  });

  test("the billing details are kept by Paddle and printed on the invoices, which can be changed once", async ({ newCustomer }) => {
    const { page } = await newCustomer();
    await page.goto(`${env.urls.app}/plan`);
    const panel = page.getByRole("region", { name: "Billing details and invoices" });
    await panel.getByLabel("Full name").fill("Ada Prueba");
    await panel.getByLabel("Tax ID (NIF)").fill("12345678Z");
    await panel.getByLabel("Address").fill("Calle Mayor 1");
    await panel.getByLabel("City").fill("Madrid");
    await panel.getByLabel("Postcode").fill("28001");
    await panel.getByRole("button", { name: "Save" }).click();
    await expect(panel.getByRole("status")).toContainText("Saved", { timeout: 30_000 });
    const details = () => must(page, "GET", "/api/v1/billing/details");
    expect(await details()).toMatchObject({ type: "INDIVIDUAL", name: "Ada Prueba", taxNumber: "12345678Z", country: "ES" });

    const bought = await order(page, { kind: "CREDIT_PACK", pack: "SMALL", immediateSupplyConsent: true });

    const paid = await transaction(bought.transactionId);
    expect((await paddleApi("GET", `/customers/${paid.customer_id}/businesses/${paid.business_id}`)).company_number).toBe("NIF 12345678Z");
    const invoices = async () => (await must(page, "GET", "/api/v1/billing/invoices")) as { id: string; revisable: boolean }[];
    await expect.poll(async () => (await invoices()).map((i) => i.id), SLOW).toContain(bought.transactionId);
    await expect.poll(async () => (await call(page, "GET", `/api/v1/billing/invoices/${bought.transactionId}`)).status, SLOW).toBe(200);

    await must(page, "PUT", "/api/v1/billing/details", { ...(await details()), type: "COMPANY", name: "Ada SL", taxNumber: "B12345674" });
    expect(await details()).toMatchObject({ type: "COMPANY", name: "Ada SL", taxNumber: "B12345674" });
    expect((await call(page, "POST", `/api/v1/billing/invoices/${bought.transactionId}/revision`)).status).toBe(204);
    await expect.poll(async () => (await invoices()).find((i) => i.id === bought.transactionId)?.revisable, SLOW).toBe(false);
    refused(await call(page, "POST", `/api/v1/billing/invoices/${bought.transactionId}/revision`), 409, "invoice-not-revisable");

    const other = await newCustomer();
    expect(await must(other.page, "GET", "/api/v1/billing/invoices")).toEqual([]);
    refused(await call(other.page, "GET", `/api/v1/billing/invoices/${bought.transactionId}`), 404, "invoice-not-found");

    await must(page, "DELETE", "/api/v1/billing/details");
    expect((await call(page, "GET", "/api/v1/billing/details")).status).toBe(204);
  });

  test("the billing details of a subscriber go to the next charges", async ({ newCustomer }) => {
    const { page, id } = await subscriber(newCustomer, "PRO");

    await must(page, "PUT", "/api/v1/billing/details", { type: "COMPANY", name: "Ada SL", taxNumber: "B12345674", addressLine: "Calle Mayor 1", city: "Madrid", postalCode: "28001", country: "ES" });
    expect((await checkout(page, "STUDIO")).status).toBeLessThan(300);

    const { business_id: business } = await remoteSubscription(id);
    expect(business).toBeTruthy();
    await expect.poll(async () => (await billed(id))[0]?.origin, SLOW).toBe("subscription_charge");
    const lastCharge = async () => (await paddleApi("GET", `/transactions?subscription_id=${id}&origin=subscription_charge&order_by=created_at[DESC]&include=address`))[0];
    expect((await lastCharge()).business_id).toBe(business);

    // moving to another town and country changes what the next charge is made to
    await must(page, "PUT", "/api/v1/billing/details", { type: "COMPANY", name: "Ada SL", taxNumber: "B12345674", addressLine: "Rue 1", city: "Lyon", postalCode: "69001", country: "FR" });
    expect((await checkout(page, "ENTERPRISE")).status).toBeLessThan(300);
    await expect.poll(async () => (await lastCharge()).address.city, SLOW).toBe("Lyon");
    expect((await lastCharge()).address.country_code).toBe("FR");
  });

  test("a download that the plan already includes is not sold", async ({ newCustomer }) => {
    const { page } = await subscriber(newCustomer, "ENTERPRISE"); // the plan of the catalog that includes the formats
    refused(await call(page, "POST", "/api/v1/billing/checkout", { kind: "EXPORT", item: "PDF", immediateSupplyConsent: true }), 409, "export-included");
  });
});

test.describe("an upgrade @plans", () => {
  test("charges the whole difference and applies at once, keeping the date of the bill", async ({ newCustomer }) => {
    const { page, id } = await subscriber(newCustomer, "PRO");
    const difference = (await price(page, "STUDIO", "MONTHLY")) - (await price(page, "PRO", "MONTHLY"));
    const next = (await remoteSubscription(id)).next_billed_at;
    expect((await quote(page, "STUDIO")).body).toMatchObject({ kind: "UPGRADE", chargeNowCents: difference });

    expect((await checkout(page, "STUDIO")).status).toBeLessThan(300);

    expect(await planOf(page)).toBe("STUDIO MONTHLY");
    await expect.poll(async () => (await billed(id))[0], SLOW).toMatchObject({ origin: "subscription_charge", cents: difference });
    expect(await priceInPaddle(id)).toEqual({ cents: await price(page, "STUDIO", "MONTHLY"), cycle: "month" });
    expect(gap((await remoteSubscription(id)).next_billed_at, next)).toBeLessThan(2000);
    refused(await checkout(page, "STUDIO"), 409, "plan-unchanged");
  });

  test("to a higher plan paid by the year starts that year now", async ({ newCustomer }) => {
    const { page, id } = await subscriber(newCustomer, "PRO");
    const difference = (await price(page, "STUDIO", "YEARLY")) - (await price(page, "PRO", "MONTHLY"));

    expect((await checkout(page, "STUDIO", "YEARLY")).status).toBeLessThan(300);

    expect(await planOf(page)).toBe("STUDIO YEARLY");
    await expect.poll(async () => (await billed(id))[0]?.cents, SLOW).toBe(difference);
    expect(await priceInPaddle(id)).toEqual({ cents: await price(page, "STUDIO", "YEARLY"), cycle: "year" });
    expect(gap((await remoteSubscription(id)).next_billed_at, yearAfter(new Date().toISOString()))).toBeLessThan(600_000);
    expect(await billed(id)).toHaveLength(2); // the first month and the difference: nothing else was billed by the change of period
  });

  test("between yearly plans charges the difference of the years", async ({ newCustomer }) => {
    const { page, id } = await subscriber(newCustomer, "PRO", "YEARLY");
    const difference = (await price(page, "STUDIO", "YEARLY")) - (await price(page, "PRO", "YEARLY"));
    const next = (await remoteSubscription(id)).next_billed_at;

    await checkout(page, "STUDIO", "YEARLY");

    expect(await planOf(page)).toBe("STUDIO YEARLY");
    await expect.poll(async () => (await billed(id))[0]?.cents, SLOW).toBe(difference);
    expect(gap((await remoteSubscription(id)).next_billed_at, next)).toBeLessThan(2000);
  });

  test("changes nothing when the card is refused", async ({ newCustomer }) => {
    const { page, id } = await subscriber(newCustomer, "PRO", "MONTHLY", CARDS.declinesLater);

    refused(await checkout(page, "STUDIO"), 402, "payment-declined");

    expect(await planOf(page)).toBe("PRO MONTHLY");
    expect(await operationsOf(id)).toEqual(["charge"]);
    expect((await priceInPaddle(id)).cents).toBe(await price(page, "PRO", "MONTHLY"));
  });

  test("changes nothing when the provider fails to charge", async ({ newCustomer }) => {
    const { page, id } = await subscriber(newCustomer, "PRO");
    await breakNext("charge", id);

    refused(await checkout(page, "STUDIO"), 502, "payment-provider-failed");

    expect(await planOf(page)).toBe("PRO MONTHLY");
    expect(await billed(id)).toHaveLength(1);
  });

  test("is kept when the provider fails after the charge, which is told again", async ({ newCustomer }) => {
    const { page, id } = await subscriber(newCustomer, "PRO");
    await breakNext("change", id);

    expect((await checkout(page, "STUDIO")).status).toBeLessThan(300);

    expect(await planOf(page)).toBe("STUDIO MONTHLY");
    expect((await subscription(page)).pendingPlan ?? null).toBeNull();
    const studio = await price(page, "STUDIO", "MONTHLY");
    await expect.poll(async () => (await priceInPaddle(id)).cents, SLOW).toBe(studio);
  });
});

test.describe("from monthly to yearly, with the same plan or a lower one @plans", () => {
  for (const [what, from, to] of [["the same plan", "PRO", "PRO"], ["a lower plan", "STUDIO", "PRO"]] as const) {
    test(`charges the year now and starts it when the month ends, with ${what}`, async ({ newCustomer }) => {
      const { page, id } = await subscriber(newCustomer, from);
      const yearly = await price(page, to, "YEARLY");
      const monthEnd = (await remoteSubscription(id)).next_billed_at as string;
      expect((await quote(page, to, "YEARLY")).body).toMatchObject({ kind: "PREPAID", chargeNowCents: yearly });

      expect((await checkout(page, to, "YEARLY")).status).toBeLessThan(300);

      // the person keeps what the month paid for
      expect(await planOf(page)).toBe(`${from} MONTHLY`);
      await expect.poll(async () => (await billed(id))[0], SLOW).toMatchObject({ origin: "subscription_charge", cents: yearly });
      expect(await priceInPaddle(id)).toEqual({ cents: yearly, cycle: "year" });
      expect(gap((await remoteSubscription(id)).next_billed_at, yearAfter(monthEnd))).toBeLessThan(2000);
      expect(await billed(id)).toHaveLength(2);
      const view = await subscription(page);
      expect(view).toMatchObject({ pendingPlan: to, pendingBillingPeriod: "YEARLY", prepaid: true });
      expect(gap(view.pendingAt, monthEnd)).toBeLessThan(2000);
      refused(await checkout(page, "ENTERPRISE"), 409, "change-in-progress");
      await page.goto(`${env.urls.app}/plan`);
      await expect(page.getByText(new RegExp(`paid for a year of ${to}`))).toBeVisible();
      await expect(page.getByRole("button", { name: "Keep my plan" })).toHaveCount(0);
    });
  }

  test("changes nothing when the card is refused", async ({ newCustomer }) => {
    const { page, id } = await subscriber(newCustomer, "PRO", "MONTHLY", CARDS.declinesLater);

    refused(await checkout(page, "PRO", "YEARLY"), 402, "payment-declined");

    expect((await subscription(page)).pendingPlan ?? null).toBeNull();
    expect((await priceInPaddle(id)).cycle).toBe("month");
  });

  test("tells the provider again when it fails after the charge", async ({ newCustomer }) => {
    const { page, id } = await subscriber(newCustomer, "PRO");
    await breakNext("move", id);

    await checkout(page, "PRO", "YEARLY");

    await expect.poll(async () => (await operationsOf(id)).filter((o) => o === "move").length, SLOW).toBe(2);
    expect((await priceInPaddle(id)).cycle).toBe("year");
  });

  test("and then to free ends after the year that was paid, and can be taken back", async ({ newCustomer }) => {
    const { page, id } = await subscriber(newCustomer, "PRO");
    const monthEnd = (await remoteSubscription(id)).next_billed_at as string;
    await checkout(page, "PRO", "YEARLY");
    // what the provider said just before the cancellation, to arrive late
    const late = { event_type: "subscription.updated", occurred_at: new Date().toISOString(), data: await remoteSubscription(id) };

    expect((await checkout(page, "FREE")).status).toBeLessThan(300);
    expect((await notify(late)).status).toBeLessThan(300);

    const change = (await remoteSubscription(id)).scheduled_change;
    expect(change.action).toBe("cancel");
    expect(gap(change.effective_at, yearAfter(monthEnd))).toBeLessThan(2000);
    expect((await subscription(page)).prepaid).toBe(true);
    expect((await checkout(page, "PRO", "MONTHLY")).status).toBeLessThan(300); // keeps the plan
    await expect.poll(async () => (await remoteSubscription(id)).scheduled_change, SLOW).toBeNull();
    expect((await subscription(page)).pendingPlan).toBe("PRO");
  });
});

test.describe("what waits for the end of the paid period @plans", () => {
  for (const [what, plan, period, to, toPeriod] of [
    ["a lower plan", "STUDIO", "MONTHLY", "PRO", "MONTHLY"],
    ["monthly after yearly, with the same plan", "PRO", "YEARLY", "PRO", "MONTHLY"],
    ["monthly after yearly, even with a higher plan", "PRO", "YEARLY", "STUDIO", "MONTHLY"],
  ] as const) {
    test(`${what} charges nothing and asks nothing of the provider yet`, async ({ newCustomer }) => {
      const { page, id } = await subscriber(newCustomer, plan, period);
      const next = (await subscription(page)).nextBilledAt as string;
      expect((await quote(page, to, toPeriod)).body).toMatchObject({ kind: "SCHEDULED", chargeNowCents: 0 });

      expect((await checkout(page, to, toPeriod)).status).toBeLessThan(300);

      expect(await planOf(page)).toBe(`${plan} ${period}`);
      expect(await subscription(page)).toMatchObject({ pendingPlan: to, pendingBillingPeriod: toPeriod, pendingAt: next });
      expect(await operationsOf(id)).toEqual([]);
      expect(await billed(id)).toHaveLength(1);
      refused(await checkout(page, to, toPeriod), 409, "plan-unchanged");
    });
  }

  for (const [what, period, to] of [["a lower plan", "MONTHLY", "PRO"], ["monthly after yearly", "YEARLY", "PRO"]] as const) {
    test(`${what} is told to the provider shortly before the date, and cannot be taken back then`, async ({ newCustomer }) => {
      const { page, id } = await subscriber(newCustomer, "STUDIO", period);
      const next = await moveNextBillInPaddle(id, 50);
      await expect.poll(async () => gap((await subscription(page)).nextBilledAt, next), SLOW).toBeLessThan(2000);

      await checkout(page, to, "MONTHLY");

      const monthly = await price(page, to, "MONTHLY");
      await expect.poll(() => priceInPaddle(id), SLOW).toEqual({ cents: monthly, cycle: "month" });
      await expect.poll(async () => gap((await remoteSubscription(id)).next_billed_at, next), SLOW).toBeLessThan(2000);
      expect(await planOf(page)).toBe(`STUDIO ${period}`);
      expect(await billed(id)).toHaveLength(1);
      refused(await checkout(page, "STUDIO", period), 409, "change-in-progress");
    });
  }

  test("is tried again when the provider fails", async ({ newCustomer }) => {
    const { page, id } = await subscriber(newCustomer, "STUDIO");
    const next = await moveNextBillInPaddle(id, 50);
    await expect.poll(async () => gap((await subscription(page)).nextBilledAt, next), SLOW).toBeLessThan(2000);
    await breakNext("change", id);

    await checkout(page, "PRO");

    const pro = await price(page, "PRO", "MONTHLY");
    await expect.poll(async () => (await priceInPaddle(id)).cents, SLOW).toBe(pro);
    expect((await callsOf(id)).map((c) => [c.operation, c.status])).toEqual([["change", 500], ["change", 200]]);
  });

  test("can be taken back from the screen while the provider was not told", async ({ newCustomer }) => {
    const { page, id } = await subscriber(newCustomer, "STUDIO");
    await checkout(page, "PRO");
    await page.goto(`${env.urls.app}/plan`);
    await expect(page.getByText(/changes to PRO on/)).toBeVisible();

    await page.getByRole("button", { name: "Keep my plan" }).click();

    await expect(page.getByRole("button", { name: "Keep my plan" })).toHaveCount(0);
    expect((await subscription(page)).pendingPlan ?? null).toBeNull();
    expect(await operationsOf(id)).toEqual([]);
  });
});

test.describe("going to the free plan @plans", () => {
  test("is a cancellation at the end of the paid period, which can be taken back", async ({ newCustomer }) => {
    const { page, id } = await subscriber(newCustomer, "PRO");
    const next = (await remoteSubscription(id)).next_billed_at as string;
    await page.goto(`${env.urls.app}/plan`);

    await page.getByRole("button", { name: "Cancel subscription" }).click();
    await page.getByRole("button", { name: "Yes, cancel it" }).click();

    await expect(page.getByText(/Your subscription ends on/)).toBeVisible();
    await deliver.subscription(id);
    expect(await planOf(page)).toBe("PRO MONTHLY");
    const change = (await remoteSubscription(id)).scheduled_change;
    expect([change.action, gap(change.effective_at, next) < 2000]).toEqual(["cancel", true]);
    refused(await quote(page, "FREE"), 409, "plan-unchanged");

    await page.getByRole("button", { name: "Keep my plan" }).click();
    await expect.poll(async () => (await remoteSubscription(id)).scheduled_change, SLOW).toBeNull();
    expect(await billed(id)).toHaveLength(1);
  });

  test("gives the free plan when the subscription ends", async ({ newCustomer }) => {
    const { page, id } = await subscriber(newCustomer, "PRO");

    await cancelInPaddle(id);
    await deliver.subscription(id);

    await expect.poll(() => planOf(page), SLOW).toBe("FREE MONTHLY");
    expect((await call(page, "GET", "/api/v1/billing/subscription")).status).toBe(204);
  });

  test("keeps the plan when the provider fails to cancel", async ({ newCustomer }) => {
    const { page, id } = await subscriber(newCustomer, "PRO");
    await breakNext("cancel", id);

    refused(await call(page, "DELETE", "/api/v1/billing/subscription"), 502, "payment-provider-failed");

    expect((await subscription(page)).cancelAt ?? null).toBeNull();
    expect((await remoteSubscription(id)).scheduled_change).toBeNull();
  });
});

test.describe("the subscription of an account @plans", () => {
  test("changes its card in the window of the provider, which shows nothing else", async ({ newCustomer }) => {
    const { page } = await subscriber(newCustomer);
    await page.goto(`${env.urls.app}/plan`);

    await page.getByRole("button", { name: "Change card" }).click();
    const frame = page.frameLocator('iframe[name="paddle_frame"]');
    await expect(frame.getByTestId("cardNumberInput")).toBeVisible({ timeout: 60_000 });
    await expect(frame.locator("body")).not.toContainText("e2e@example.com");

    await breakNext("card");
    refused(await call(page, "POST", "/api/v1/billing/payment-method"), 502, "payment-provider-failed");
  });

  test("is cancelled at once when the account is erased", async ({ newCustomer }) => {
    const { page, email, id } = await subscriber(newCustomer);

    await must(page, "POST", "/api/v1/me/erasure", { confirmEmail: email });

    await expect.poll(async () => (await remoteSubscription(id)).status, SLOW).toBe("canceled");
  });
});

test.describe("a refund from the back office @plans", () => {
  test("is refunded from the back office, which can end the subscription too", async ({ newCustomer, pageAs }) => {
    const customer = await subscriber(newCustomer);
    const userId = (await must<{ id: string }>(customer.page, "GET", "/api/v1/me")).id;
    const admin = await openAdmin(await pageAs("superAdmin"));
    const payments = `/api/v1/admin/users/${userId}/payments`;
    await expect.poll(async () => (await must(admin, "GET", payments)).length, SLOW).toBe(1);
    const [charge] = await must(admin, "GET", payments);

    refused(await call(admin, "POST", `${payments}/${charge.id}/refunds`, { amountCents: charge.totalCents + 1, reason: "e2e" }), 400, "refund-amount-invalid");
    refused(await call(customer.page, "GET", payments), 403, "forbidden");

    await admin.goto(`${env.urls.admin}/iam/users/${userId}`);
    await admin.getByRole("button", { name: `Refund of invoice ${charge.number}` }).click();
    const window = admin.getByRole("dialog");
    await window.getByLabel(/^Amount/).fill("1.00");
    await window.getByLabel("Reason").fill("e2e goodwill");
    await window.getByRole("checkbox").check();
    await window.getByRole("button", { name: /^Refund €/ }).click();

    await expect(admin.getByText("€1.00 waiting for approval")).toBeVisible({ timeout: 60_000 });
    refused(await call(admin, "POST", `${payments}/${charge.id}/refunds`, { reason: "e2e again" }), 409, "refund-pending");
    await expect.poll(async () => (await remoteSubscription(customer.id)).status, SLOW).toBe("canceled");
    await deliver.subscription(customer.id);
    await expect.poll(() => planOf(customer.page), SLOW).toBe("FREE MONTHLY");
  });
});

test.describe("what only time shows, at a real renewal @plans @renewal", () => {
  test.skip(process.env.E2E_RENEWALS !== "1", "about 40 minutes of waiting: E2E_RENEWALS=1 runs it");

  // Every case is prepared, its next bill is put 40 minutes ahead in Paddle, and one wait serves them all.
  test("each change is charged and applied when Paddle renews", async ({ newCustomer }) => {
    test.setTimeout(75 * 60_000);
    const near = async (person: Subscriber) => {
      const at = await moveNextBillInPaddle(person.id, 40);
      await expect.poll(async () => gap((await subscription(person.page)).nextBilledAt, at), SLOW).toBeLessThan(2000);
      return { ...person, at };
    };
    const lower = await near(await subscriber(newCustomer, "STUDIO"));
    await checkout(lower.page, "PRO");
    const toMonthly = await near(await subscriber(newCustomer, "PRO", "YEARLY"));
    await checkout(toMonthly.page, "STUDIO", "MONTHLY");
    const prepaid = await near(await subscriber(newCustomer, "PRO"));
    await checkout(prepaid.page, "PRO", "YEARLY");
    const leaving = await near(await subscriber(newCustomer, "PRO"));
    await checkout(leaving.page, "FREE");
    const failing = await near(await subscriber(newCustomer, "PRO", "MONTHLY", CARDS.declinesLater));

    const renewal = async (id: string) => (await billed(id)).find((t) => t.origin === "subscription_recurring");
    const wait = { timeout: 60 * 60_000, intervals: [30_000] };

    await expect.poll(async () => (await renewal(lower.id))?.cents, wait).toBe(await price(lower.page, "PRO", "MONTHLY"));
    await deliver.subscription(lower.id);
    await expect.poll(() => planOf(lower.page), SLOW).toBe("PRO MONTHLY");

    await expect.poll(async () => (await renewal(toMonthly.id))?.cents, wait).toBe(await price(toMonthly.page, "STUDIO", "MONTHLY"));
    await deliver.subscription(toMonthly.id);
    await expect.poll(() => planOf(toMonthly.page), SLOW).toBe("STUDIO MONTHLY");

    await expect.poll(() => planOf(prepaid.page), wait).toBe("PRO YEARLY");
    expect(await renewal(prepaid.id)).toBeUndefined(); // the year was charged before: the date passes with no bill
    expect(gap((await remoteSubscription(prepaid.id)).next_billed_at, yearAfter(prepaid.at))).toBeLessThan(2000);

    await expect.poll(async () => (await remoteSubscription(leaving.id)).status, wait).toBe("canceled");
    await deliver.subscription(leaving.id);
    await expect.poll(() => planOf(leaving.page), SLOW).toBe("FREE MONTHLY");
    expect(await renewal(leaving.id)).toBeUndefined();

    await expect.poll(async () => (await remoteSubscription(failing.id)).status, wait).toBe("past_due");
    await deliver.subscription(failing.id);
    await expect.poll(async () => (await subscription(failing.page)).status, SLOW).toBe("past_due");
    refused(await checkout(failing.page, "STUDIO"), 409, "payment-overdue");
    await failing.page.goto(`${env.urls.app}/plan`);
    await expect(failing.page.getByText(/last payment failed/)).toBeVisible();
  });

  test("a refund made in Paddle takes back the credits", async ({ newCustomer }) => {
    test.setTimeout(30 * 60_000);
    const { page } = await newCustomer();
    const bought = await order(page, { kind: "CREDIT_PACK", pack: "SMALL", immediateSupplyConsent: true });
    const made = await paddleApi("POST", "/adjustments", { action: "refund", transaction_id: bought.transactionId, type: "full", reason: "e2e" }).catch((error: Error) => error);
    test.skip(made instanceof Error && made.message.includes("403"), "the API key cannot create adjustments (Adjustments: write)");
    if (made instanceof Error) throw made;

    // the sandbox approves refunds every ten minutes
    let adjustment: any;
    await expect.poll(async () => (adjustment = (await paddleApi<any[]>("GET", `/adjustments?id=${made.id}`))[0]).status, { timeout: 25 * 60_000, intervals: [30_000] }).toBe("approved");
    await deliver.refund(adjustment);

    await expect.poll(async () => (await me(page)).credits.extra, SLOW).toBe(0);
    expect((await must(page, "GET", `/api/v1/billing/orders/${bought.orderId}`)).status).toBe("REFUNDED");
  });
});
