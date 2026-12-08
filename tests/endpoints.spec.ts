import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";
import { call, must, openAdmin } from "../src/data/api.ts";
import { expect, test } from "../src/fixtures/test.ts";
import { accessToken, apiStatus } from "../src/pages/sign-in.ts";

/** Every operation of the contract of the backend that was checked out for this run: its method, its path and whether it is public. */
function operations(): { method: string; path: string; open: boolean }[] {
  const file = ["../kladiia-backend", ".backend"].map((dir) => `${dir}/src/main/resources/openapi/kladiia-api.yaml`).find(existsSync);
  if (!file) throw new Error("the contract of the backend is not there (../kladiia-backend or .backend)");
  const found: { method: string; path: string; open: boolean }[] = [];
  let path = "";
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const route = /^ {2}(\/api\/v1[^:]*):\s*$/.exec(line.trimEnd());
    const verb = /^ {4}(get|post|put|patch|delete):\s*$/.exec(line.trimEnd());
    if (route) path = route[1]!;
    else if (verb) found.push({ method: verb[1]!.toUpperCase(), path, open: false });
    else if (/^ {6}security: \[\]\s*$/.test(line) && found.length) found[found.length - 1]!.open = true;
  }
  return found;
}

const BACKEND = ["../kladiia-backend", ".backend"].find((dir) => existsSync(`${dir}/src/main`)) ?? "";

/** The permission that each operation asks for, read from the `@PreAuthorize` of the controller method that has the name of its operationId. */
function permissions(): Map<string, string> {
  const byMethod = new Map<string, string>();
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (entry.name.endsWith(".java")) {
        for (const match of readFileSync(file, "utf8").matchAll(/@PreAuthorize\("hasAuthority\('([^']+)'\)"\)\s*(?:@\w+\s*)*public\s+[^(;]*?(\w+)\(/g)) byMethod.set(match[2]!, match[1]!);
      }
    }
  };
  walk(`${BACKEND}/src/main/java`);
  const found = new Map<string, string>();
  let route = "";
  let verb = "";
  for (const line of readFileSync(`${BACKEND}/src/main/resources/openapi/kladiia-api.yaml`, "utf8").split("\n")) {
    const p = /^ {2}(\/api\/v1[^:]*):\s*$/.exec(line.trimEnd());
    const v = /^ {4}(get|post|put|patch|delete):\s*$/.exec(line.trimEnd());
    const id = /^ {6}operationId:\s*(\w+)/.exec(line);
    if (p) route = p[1]!;
    else if (v) verb = v[1]!.toUpperCase();
    else if (id && byMethod.has(id[1]!)) found.set(`${verb} ${route}`, byMethod.get(id[1]!)!);
  }
  return found;
}

/** What a token holds: the permissions are its roles, as written. */
const held = (token: string): string[] => {
  const claims = JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString("utf8")) as { roles?: string[]; realm_access?: { roles?: string[] } };
  return [...(claims.roles ?? []), ...(claims.realm_access?.roles ?? [])];
};

const ID = "00000000-0000-0000-0000-000000000001";
const concrete = (path: string) => path.replace(/\{[^}]+\}/g, (name) => (name === "{language}" ? "en" : name === "{type}" ? "TERMS" : name === "{version}" ? "1" : ID));

/** The status of a call, waiting when the rate of the plan says to slow down (it is not what is being tested). */
async function patiently(page: Page, path: string, token: string | null, method: string): Promise<number> {
  let status = await apiStatus(page, path, token, method);
  for (let tries = 0; status === 429 && tries < 40; tries++) {
    await page.waitForTimeout(3_000);
    status = await apiStatus(page, path, token, method);
  }
  return status;
}

const ALL = operations();
const PRIVATE = ALL.filter((operation) => !operation.open);
const ADMIN = PRIVATE.filter((operation) => operation.path.startsWith("/api/v1/admin/"));

interface Plan {
  code: string;
  features: { key: string; limit: number }[];
}

test.describe("every endpoint of the contract, at the door @rbac", () => {
  let restore = async (): Promise<void> => {};

  // hundreds of calls by one person: the rate of the plans, which is not what is tested here, is raised for each test and put back
  test.beforeEach(async ({ pageAs }) => {
    const admin = await openAdmin(await pageAs("superAdmin"));
    const plans = await must<Plan[]>(admin, "GET", "/api/v1/admin/plans");
    const save = async (rate?: number) => {
      for (const { code, features, ...plan } of plans) {
        await must(admin, "PUT", `/api/v1/admin/plans/${code}`, { ...plan, features: features.map((feature) => (rate && feature.key === "RATE_PER_MINUTE" ? { ...feature, limit: rate } : feature)) });
      }
    };
    restore = () => save();
    await save(100_000);
  });

  test.afterEach(async () => restore());

  test("the contract is read", () => {
    expect(ALL.length).toBeGreaterThan(100);
    expect(PRIVATE.length).toBeGreaterThan(80);
    expect(ADMIN.length).toBeGreaterThan(50);
  });

  test("without a token every endpoint that is not public answers 401", async ({ page }) => {
    await page.goto("https://e2e.test/");
    const wrong: string[] = [];
    for (const { method, path } of PRIVATE) {
      const status = await apiStatus(page, concrete(path), null, method);
      if (status !== 401) wrong.push(`${method} ${path}: ${status}`);
    }
    expect(wrong).toEqual([]);
  });

  test("an account of the back office with no permission is refused by every endpoint of the administration", async ({ pageAs }) => {
    test.setTimeout(900_000);
    const none = await openAdmin(await pageAs("noAccess"));
    const token = await accessToken(none);
    const wrong: string[] = [];
    for (const { method, path } of ADMIN) {
      const status = await patiently(none, concrete(path), token, method);
      if (status !== 403) wrong.push(`${method} ${path}: ${status}`);
    }
    expect(wrong).toEqual([]);
  });

  test("a customer of the app is refused by every endpoint of the administration", async ({ newCustomer }) => {
    test.setTimeout(900_000);
    const { page } = await newCustomer();
    const token = await accessToken(page);
    const wrong: string[] = [];
    for (const { method, path } of ADMIN) {
      const status = await patiently(page, concrete(path), token, method);
      if (status !== 403) wrong.push(`${method} ${path}: ${status}`);
    }
    expect(wrong).toEqual([]);
  });

  test("an account of the team with a permission reaches what it holds and no more, by endpoint", async ({ pageAs }) => {
    const support = await openAdmin(await pageAs("support"));
    const token = await accessToken(support);
    // the support role reads and edits accounts and nothing else: its reads of other sections are refused
    for (const path of ["/api/v1/admin/audit", "/api/v1/admin/plans", "/api/v1/admin/iam/roles", "/api/v1/admin/suppliers", "/api/v1/admin/ai/guardrails", "/api/v1/admin/backups"]) {
      expect(await apiStatus(support, path, token), path).toBe(403);
    }
    expect((await call(support, "GET", "/api/v1/admin/users")).status).toBe(200);
    expect((await must(support, "GET", "/api/v1/admin/users")).content).toBeDefined();
  });

  test("an auditor, who only reads, is refused by every endpoint of the administration that changes something", async ({ pageAs }) => {
    test.setTimeout(900_000);
    const auditor = await openAdmin(await pageAs("auditor"));
    const token = await accessToken(auditor);
    const wrong: string[] = [];
    for (const { method, path } of ADMIN.filter((o) => o.method !== "GET" && o.path !== "/api/v1/admin/session")) {
      const status = await patiently(auditor, concrete(path).replace(ID + "/mfa/" + ID, ID), token, method);
      // an empty body may be refused as malformed before the permission is asked; what must never happen is that it is accepted
      if (![400, 403, 415, 422].includes(status)) wrong.push(`${method} ${path}: ${status}`);
    }
    expect(wrong).toEqual([]);
  });

  for (const account of ["support", "auditor"] as const) {
    test(`what the ${account} account holds opens an endpoint of the administration and what it does not hold stays shut`, async ({ pageAs }) => {
      test.setTimeout(900_000);
      const asked = permissions();
      expect(asked.size).toBeGreaterThan(40);
      const page = await openAdmin(await pageAs(account));
      const token = (await accessToken(page))!;
      const mine = held(token);
      expect(mine.some((role) => role.startsWith("admin:"))).toBe(true);
      const wrong: string[] = [];
      let opened = 0;
      for (const { method, path: route } of ADMIN) {
        const needs = asked.get(`${method} ${route}`);
        if (!needs) continue;
        const status = await patiently(page, concrete(route), token, method);
        if (mine.includes(needs)) {
          if (method !== "GET") continue; // what it holds is not exercised when it changes something
          opened++;
          if (status === 401 || status === 403) wrong.push(`${method} ${route} (${needs}, held): ${status}`);
        } else if (method === "GET" ? status !== 403 : ![400, 403, 415, 422].includes(status)) {
          wrong.push(`${method} ${route} (${needs}, not held): ${status}`);
        }
      }
      expect(opened).toBeGreaterThan(3);
      expect(wrong).toEqual([]);
    });
  }
});
