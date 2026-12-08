import { existsSync } from "node:fs";

if (existsSync(".env")) process.loadEnvFile(".env");

/** The only domain the tests can talk to. It is not configurable on purpose: no variable can point them at a real environment. */
const DOMAIN = "e2e.test";

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`set ${name}, see .env.example`);
  return value;
}

export const env = {
  urls: { app: `https://app.${DOMAIN}`, admin: `https://admin.${DOMAIN}`, web: `https://${DOMAIN}`, api: `https://api.${DOMAIN}` },
  domain: DOMAIN,
  httpsPort: Number(process.env.E2E_HTTPS_PORT ?? 8443),
  aiUrl: `http://127.0.0.1:${process.env.E2E_FAKEAI_PORT ?? 18089}`,
  mailUrl: `http://127.0.0.1:${process.env.E2E_MAIL_PORT ?? 18025}`,
  keycloakUrl: `http://127.0.0.1:${process.env.E2E_KEYCLOAK_PORT ?? 18180}`,
  testTimeout: Number(process.env.E2E_TEST_TIMEOUT ?? 60_000),
  expectTimeout: Number(process.env.E2E_EXPECT_TIMEOUT ?? 10_000),
  /** Password of every test account (and of the Keycloak administrator of the throwaway environment). */
  get secret(): string {
    return required("E2E_SECRET");
  },
  /** Prefix of what a run creates, so that two runs never meet. */
  runId: process.env.E2E_RUN_ID ?? process.env.GITHUB_RUN_ID ?? "local",
};
