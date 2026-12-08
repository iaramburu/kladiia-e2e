// Waits until every site and the API answer through the proxy, so that a test never fails because the environment was still starting.
import { existsSync } from "node:fs";
import https from "node:https";

if (existsSync(".env")) process.loadEnvFile(".env");
const port = Number(process.env.E2E_HTTPS_PORT ?? 8443);
const timeout = Number(process.env.E2E_ENV_TIMEOUT ?? 300_000);
const CHECKS = [
  ["api.e2e.test", "/actuator/health/readiness"],
  ["app.e2e.test", "/"],
  ["admin.e2e.test", "/"],
  ["e2e.test", "/"],
  ["app.e2e.test", "/realms/kladiia/.well-known/openid-configuration"],
];

/** The names are asked to this machine, with their own name in TLS and in the request. */
function status(host, path) {
  return new Promise((done) => {
    const request = https.request({ host: "127.0.0.1", port, path, servername: host, headers: { host }, rejectUnauthorized: false, timeout: 5000 }, (response) => {
      response.resume();
      done(response.statusCode);
    });
    request.on("timeout", () => request.destroy(new Error("timeout")));
    request.on("error", (error) => done(error.code ?? error.message));
    request.end();
  });
}

const until = Date.now() + timeout;
for (const [host, path] of CHECKS) {
  let last = await status(host, path);
  while (last !== 200) {
    if (Date.now() > until) {
      console.error(`::error::https://${host}${path} did not answer 200 in ${timeout / 1000} s (last: ${last})`);
      process.exit(1);
    }
    await new Promise((done) => setTimeout(done, 3000));
    last = await status(host, path);
  }
  console.log(`ready: https://${host}${path}`);
}
