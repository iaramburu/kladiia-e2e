import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, type Page } from "@playwright/test";

/**
 * The SANDBOX of Paddle, for the tests of the payments: real checkouts with test cards, real subscriptions, charges and renewals. The backend goes through a proxy
 * (env/paddle/proxy.mjs) that lets a test break one call. Its notices arrive through a tunnel (the default), or, only when E2E_PADDLE_NOTICES=bridge says so, the
 * test reads what Paddle holds and sends it signed: everything else is the same, but the delivery of Paddle is then not tested.
 */
const API = "https://sandbox-api.paddle.com";
const PROXY = `http://127.0.0.1:${process.env.E2E_PADDLE_PORT ?? 18090}`;
const BACKEND_DIR = path.resolve(process.env.BACKEND_DIR ?? "../kladiia-backend");
export const BRIDGE = process.env.E2E_PADDLE_NOTICES === "bridge";

/** The credentials of the sandbox: of this repository (E2E_PADDLE_…) or, on a developer's machine, the ones of the backend. */
function credential(name: string): string {
  const own = process.env[`E2E_PADDLE_${name}`];
  if (own) return own;
  const file = path.join(BACKEND_DIR, ".env");
  const line = existsSync(file) ? readFileSync(file, "utf8").split(/\r?\n/).find((l) => l.startsWith(`KLADIIA_PADDLE_${name}=`)) : undefined;
  return line?.slice(line.indexOf("=") + 1).trim() ?? "";
}

const KEY = credential("API_KEY");
/** Without credentials of a SANDBOX account the tests of the payments are skipped; with anything else they never start. */
export const sandboxReady = () => KEY.includes("_sdbx_") && credential("CLIENT_TOKEN").startsWith("test_");

export const CARDS = {
  ok: "4242424242424242",
  threeDs: "4000003800000446",
  declined: "4000000000000002",
  /** Pays the first time (with 3DS) and is refused afterwards. */
  declinesLater: "4000002760003184",
};

export async function paddleApi<T = any>(method: string, route: string, body?: unknown): Promise<T> {
  const response = await fetch(API + route, { method, headers: { authorization: `Bearer ${KEY}`, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const answer = (await response.json().catch(() => ({}))) as any;
  if (!response.ok) throw new Error(`Paddle ${method} ${route}: ${response.status} ${answer.error?.code} ${answer.error?.detail}`);
  return answer.data as T;
}

export const transaction = (id: string) => paddleApi("GET", `/transactions/${id}`);
export const remoteSubscription = (id: string) => paddleApi("GET", `/subscriptions/${id}`);
/** What was billed to a subscription, newest first. */
export const billed = async (subscriptionId: string) =>
  (await paddleApi<any[]>("GET", `/transactions?subscription_id=${subscriptionId}&per_page=30&order_by=created_at[DESC]`)).map((t) => ({
    id: t.id as string,
    origin: t.origin as string,
    status: t.status as string,
    cents: Number(t.details.totals.grand_total),
  }));

async function proxy<T>(route: string, body?: unknown): Promise<T> {
  const response = await fetch(PROXY + route, body === undefined ? undefined : { method: "POST", body: JSON.stringify(body) });
  return (await response.json()) as T;
}

export interface Call {
  operation: "transaction" | "charge" | "change" | "move" | "resume" | "cancel" | "card" | "other";
  path: string;
  body: any;
  status: number;
}

/** What the backend asked Paddle of that subscription. */
export const callsOf = async (subscriptionId: string) => (await proxy<Call[]>("/_calls")).filter((c) => c.path.startsWith(`/subscriptions/${subscriptionId}`));
export const operationsOf = async (subscriptionId: string) => (await callsOf(subscriptionId)).map((c) => c.operation);
/** The next call of that kind for that subscription fails without reaching Paddle. */
export const breakNext = (operation: Call["operation"], subscriptionId?: string) => proxy("/_fail", { operation, subscriptionId });

export const notify = (event: { event_type: string; data: unknown; occurred_at?: string }, options: { badSignature?: boolean; ageSeconds?: number } = {}) =>
  proxy<{ status: number }>("/_notify", { event, ...options });

/** With the tunnel Paddle tells by itself and these do nothing; with the bridge they send what Paddle holds now. */
export const deliver = {
  paid: async (transactionId: string) => {
    if (!BRIDGE) return;
    const data = await transaction(transactionId);
    await notify({ event_type: "transaction.completed", data });
    if (data.subscription_id) await deliver.subscription(data.subscription_id);
  },
  subscription: async (id: string) => {
    if (BRIDGE) await notify({ event_type: "subscription.updated", data: await remoteSubscription(id) });
  },
  refund: async (adjustment: { transaction_id: string; totals: { total: string } }) => {
    if (BRIDGE) await notify({ event_type: "adjustment.updated", data: { ...adjustment, action: "refund", status: "approved" } });
  },
  again: async (type: string, transactionId: string) => {
    if (BRIDGE) await deliver.paid(transactionId);
    else await proxy("/_replay", { type });
  },
};

/** Moves the next bill of a subscription in Paddle itself (at least 30 minutes ahead): the only way to bring a renewal near. */
export async function moveNextBillInPaddle(id: string, minutes: number): Promise<string> {
  const at = new Date(Date.now() + minutes * 60_000).toISOString();
  await paddleApi("PATCH", `/subscriptions/${id}`, { next_billed_at: at, proration_billing_mode: "do_not_bill" });
  await deliver.subscription(id);
  return at;
}

export const cancelInPaddle = async (id: string) => {
  await paddleApi("POST", `/subscriptions/${id}/cancel`, { effective_from: "immediately" }).catch(() => undefined);
};

/** Fills the payment window of Paddle, which is already open on this page, and sends it. */
export async function payInWindow(page: Page, card: string = CARDS.ok): Promise<void> {
  const frame = page.frameLocator('iframe[name="paddle_frame"]');
  // a transaction made out to saved billing details goes straight to the card
  const email = frame.getByTestId("authenticationEmailInput");
  await email.or(frame.getByTestId("cardNumberInput")).first().waitFor({ timeout: 60_000 });
  if (await email.isVisible()) {
    await frame.getByTestId("authenticationEmailInput").fill("e2e@example.com", { timeout: 60_000 });
    const country = frame.getByTestId("countriesSelect");
    if (await country.isVisible()) await country.selectOption("ES");
    const postcode = frame.getByTestId("postcodeInput");
    if (await postcode.isVisible()) await postcode.fill("28001");
    await frame.getByTestId("combinedAuthenticationLocationFormSubmitButton").or(frame.getByRole("button", { name: /continue/i })).first().click();
  }
  await frame.getByTestId("cardNumberInput").fill(card, { timeout: 60_000 });
  await frame.getByTestId("cardholderNameInput").fill("E2E Person");
  await frame.getByTestId("expiryDateField").fill("12/34");
  await frame.getByTestId("cardVerificationValueInput").fill("100");
  await frame.getByTestId("cardPaymentFormSubmitButton").click();
}

/** Waits for Paddle to have the money, approving the 3DS challenge of the sandbox if it shows, and answers the transaction. */
export async function paidTransaction(page: Page, transactionId: string): Promise<any> {
  let found: any;
  await expect
    .poll(async () => {
      for (const frame of page.frames()) {
        const approve = frame.getByRole("button", { name: "Approve" });
        if (await approve.isVisible().catch(() => false)) await approve.click();
      }
      found = await transaction(transactionId);
      const cycle = found.items[0].price.billing_cycle;
      return ["paid", "completed"].includes(found.status) && (!cycle || !!found.subscription_id);
    }, { timeout: 90_000, intervals: [2000] })
    .toBe(true);
  return found;
}

const compose = (args: string[], extra: Record<string, string> = {}) =>
  execFileSync("docker", ["compose", "-f", "env/compose.yml", ...args], { env: { ...process.env, BACKEND_DIR, ...extra }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });

/** Starts the backend with those credentials of Paddle; with none, the ones of the stand-in (env/compose.yml). */
async function start(key: string, token: string, secret: string): Promise<void> {
  const extra = { E2E_BACKEND_PADDLE_API_KEY: key, E2E_BACKEND_PADDLE_CLIENT_TOKEN: token, E2E_BACKEND_PADDLE_WEBHOOK_SECRET: secret };
  compose(["up", "-d", "--no-deps", "backend", "paddle"], extra);
  await expect.poll(async () => (await proxy<{ status: number }>("/_backend").catch(() => ({ status: 0 }))).status, { timeout: 180_000, intervals: [2000] }).toBe(200);
}

/** A tunnel to the proxy and a destination of notices in the sandbox, both of this run only. */
async function openTunnel(): Promise<{ id: string; secret: string }> {
  compose(["--profile", "tunnel", "up", "-d", "--force-recreate", "tunnel"]);
  let url = "";
  await expect
    .poll(() => (url = /https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com/.exec(compose(["--profile", "tunnel", "logs", "--no-color", "tunnel"]))?.[0] ?? ""), { timeout: 90_000 })
    .not.toBe("");
  await expect.poll(() => fetch(`${url}/_ping`).then((r) => r.status, () => 0), { timeout: 120_000, intervals: [3000] }).toBe(200);
  const made = await paddleApi("POST", "/notification-settings", {
    description: `kladiia e2e ${new Date().toISOString()}`,
    type: "url",
    destination: `${url}/api/v1/billing/paddle/webhook`,
    traffic_source: "platform",
    subscribed_events: ["transaction.completed", "subscription.created", "subscription.updated", "subscription.canceled", "subscription.past_due", "adjustment.created", "adjustment.updated"],
  });
  return { id: made.id, secret: made.endpoint_secret_key };
}

let destination: string | null = null;

/** Starts the backend again charging through the sandbox. */
export async function usePaddle(): Promise<void> {
  let secret = "e2e-bridge-webhook-secret";
  if (!BRIDGE) ({ id: destination, secret } = await openTunnel());
  await start(KEY, credential("CLIENT_TOKEN"), secret);
}

/** Gives the environment back as it was, with the stand-in, and leaves nothing behind in the sandbox. */
export async function useStandIn(): Promise<void> {
  if (destination) await paddleApi("DELETE", `/notification-settings/${destination}`).catch(() => undefined);
  destination = null;
  if (!BRIDGE) compose(["--profile", "tunnel", "rm", "-fs", "tunnel"]);
  await start("", "", "");
}
