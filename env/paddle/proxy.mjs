// Stands between the backend of the throwaway environment and the SANDBOX of Paddle. Every call goes to Paddle as it is; the proxy only writes down what was asked and can
// break one call on purpose, which Paddle cannot be told to do. Without credentials of a sandbox (the key "none") it stands in for Paddle: a transaction gets an
// identifier and nothing else exists, and the test itself says that it was paid (/_notify). A second port is the only door from the tunnel: it takes the notices of Paddle and nothing else.
import { createHmac } from "node:crypto";
import { createServer } from "node:http";

const PADDLE = "https://sandbox-api.paddle.com";
const BACKEND = "http://backend:8080";
const NOTICE_PATH = "/api/v1/billing/paddle/webhook";

let calls = [];
let failures = [];
let notices = [];

function operationOf(method, path, body) {
  if (method === "POST" && path === "/transactions") return "transaction";
  if (path.endsWith("/charge")) return "charge";
  if (path.endsWith("/cancel")) return "cancel";
  if (path.endsWith("/update-payment-method-transaction")) return "card";
  if (method === "PATCH" && path.startsWith("/subscriptions/")) return "scheduled_change" in body ? "resume" : "items" in body ? "change" : "move";
  return "other";
}

const read = async (request) => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
};
const reply = (response, status, text, type = "application/json") => {
  response.writeHead(status, { "content-type": type });
  response.end(text);
};

async function deliver(raw, signature) {
  const answer = await fetch(BACKEND + NOTICE_PATH, { method: "POST", headers: { "content-type": "application/json", "paddle-signature": signature }, body: raw });
  return answer.status;
}

/** Signs and sends a notice as Paddle does: for the runs without a tunnel, and for the forged and old ones of a test. */
function notify({ event, badSignature = false, ageSeconds = 0 }) {
  const raw = JSON.stringify({ event_id: `evt_e2e_${Date.now()}`, occurred_at: new Date().toISOString(), ...event });
  const ts = Math.floor(Date.now() / 1000) - ageSeconds;
  const secret = badSignature ? "another-secret" : process.env.PADDLE_WEBHOOK_SECRET;
  return deliver(raw, `ts=${ts};h1=${createHmac("sha256", secret).update(`${ts}:${raw}`).digest("hex")}`);
}

const control = {
  "/_fail": ({ operation, subscriptionId }) => failures.push({ operation, subscriptionId }),
  "/_notify": async (body) => ({ status: await notify(body) }),
  /** Sends again, byte for byte, the last notice of that type that came through the tunnel. */
  "/_replay": async ({ type }) => {
    const found = notices.filter((n) => n.type === type).at(-1);
    return { status: found ? await deliver(found.raw, found.signature) : 0 };
  },
};

createServer(async (request, response) => {
  try {
    const text = await read(request);
    const body = text ? JSON.parse(text) : {};
    const url = new URL(request.url, "http://proxy");
    if (url.pathname === "/_calls") return reply(response, 200, JSON.stringify(calls));
    if (url.pathname === "/_backend") return reply(response, 200, JSON.stringify({ status: await fetch(`${BACKEND}/api/v1/plans`).then((r) => r.status, () => 0) }));
    if (control[url.pathname]) {
      const result = await control[url.pathname](body);
      return reply(response, 200, JSON.stringify(typeof result === "object" ? result : {}));
    }
    const operation = operationOf(request.method, url.pathname, body);
    const made = { operation, method: request.method, path: url.pathname, body, status: 0 };
    calls.push(made);
    const broken = failures.findIndex((f) => f.operation === operation && (!f.subscriptionId || url.pathname.startsWith(`/subscriptions/${f.subscriptionId}`)));
    if (broken >= 0) {
      failures.splice(broken, 1);
      made.status = 500;
      return reply(response, 500, JSON.stringify({ error: { code: "internal_error", detail: "broken by the test" } }));
    }
    if (request.headers.authorization === "Bearer none") {
      made.status = 200;
      return reply(response, 200, JSON.stringify({ data: operation === "transaction" ? { id: `txn_e2e_${Date.now()}_${calls.length}` } : [] }));
    }
    const headers = { "content-type": "application/json" };
    if (request.headers.authorization) headers.authorization = request.headers.authorization;
    const answer = await fetch(PADDLE + request.url, { method: request.method, headers, body: text || undefined });
    made.status = answer.status;
    return reply(response, answer.status, await answer.text());
  } catch (error) {
    return reply(response, 500, JSON.stringify({ error: { code: "proxy", detail: String(error) } }));
  }
}).listen(8090);

createServer(async (request, response) => {
  const path = new URL(request.url, "http://proxy").pathname;
  if (path === "/_ping") return reply(response, 200, "{}");
  if (request.method !== "POST" || path !== NOTICE_PATH) return reply(response, 404, "{}");
  const raw = await read(request);
  const signature = request.headers["paddle-signature"] ?? "";
  try {
    notices.push({ type: JSON.parse(raw).event_type, raw, signature });
    return reply(response, await deliver(raw, signature), "");
  } catch {
    return reply(response, 502, "{}");
  }
}).listen(8091);
