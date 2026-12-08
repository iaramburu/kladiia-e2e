import type { Page } from "@playwright/test";
import { expect } from "@playwright/test";
import { call, must, openAdmin } from "./api.ts";
import { notify } from "./paddle.ts";

// What a test needs to have bought, when the purchase itself is not what it is about. The payment provider of the environment is the stand-in of env/paddle/proxy.mjs: it
// prepares the transaction and the test tells the backend, signed as Paddle signs, that it was paid. The real window is tested against the sandbox (payments.global.ts).

type Purchase = { kind: "CREDIT_PACK"; pack: string } | { kind: "EXPORT"; item: string };

/** Buys a pack or a download and answers its order, which is the identifier of the paid download. */
export async function buy(page: Page, purchase: Purchase, extra: Record<string, unknown> = {}): Promise<string> {
  const checkout = await must(page, "POST", "/api/v1/billing/checkout", { ...extra, ...purchase, immediateSupplyConsent: true });
  const data = { id: checkout.transactionId, custom_data: { order_id: checkout.orderId } };
  expect((await notify({ event_type: "transaction.completed", data })).status).toBeLessThan(300);
  await expect.poll(async () => (await call(page, "GET", `/api/v1/billing/orders/${checkout.orderId}`)).body.status).toBe("PAID");
  return checkout.orderId as string;
}

/** Puts the account of that page on a plan, as the back office does. */
export async function givePlan(pageAs: (role: "superAdmin") => Promise<Page>, page: Page, plan: "FREE" | "PRO" | "STUDIO", billingPeriod: "MONTHLY" | "YEARLY" = "MONTHLY"): Promise<void> {
  const id = (await must(page, "GET", "/api/v1/me")).id as string;
  const admin = await openAdmin(await pageAs("superAdmin"));
  await must(admin, "PATCH", `/api/v1/admin/users/${id}`, { plan, billingPeriod, subscriptionStatus: plan === "FREE" ? "NONE" : "ACTIVE" });
}
