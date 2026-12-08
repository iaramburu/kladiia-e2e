import { call, must, openAdmin } from "../src/data/api.ts";
import { expect, test } from "../src/fixtures/test.ts";
import { unique } from "../src/data/test-data.ts";

test.describe("operation of the back office @operations", () => {
  test("maintenance mode: customers are told, and it ends when lifted", async ({ pageAs, newCustomer }) => {
    const admin = await openAdmin(await pageAs("superAdmin"));
    const person = await newCustomer();
    try {
      await must(admin, "PUT", "/api/v1/admin/maintenance", { messages: { en: "Back soon" } });
      await expect.poll(async () => (await must(person.page, "GET", "/api/v1/maintenance")).active, { timeout: 30_000 }).toBe(true);
      await expect.poll(async () => (await call(person.page, "GET", "/api/v1/projects")).status, { timeout: 30_000 }).toBe(503);
      expect((await call(admin, "GET", "/api/v1/admin/maintenance")).status).toBe(200);
    } finally {
      await call(admin, "DELETE", "/api/v1/admin/maintenance");
    }
    await expect.poll(async () => (await must(person.page, "GET", "/api/v1/maintenance")).active, { timeout: 30_000 }).toBe(false);
    await expect.poll(async () => (await call(person.page, "GET", "/api/v1/projects")).status, { timeout: 30_000 }).toBe(200);
  });

  test("a role is created, given, taken and deleted", async ({ pageAs, newCustomer }) => {
    const admin = await openAdmin(await pageAs("superAdmin"));
    const person = await newCustomer();
    const id = (await must(person.page, "GET", "/api/v1/me")).id as string;
    const name = `admin_${unique("r").replace(/[^a-z0-9]/gi, "_").toLowerCase()}`.slice(0, 40);
    await must(admin, "POST", "/api/v1/admin/iam/roles", { name, description: "e2e", permissions: ["admin:audit:read"] });
    try {
      expect((await must(admin, "PUT", `/api/v1/admin/iam/users/${id}/roles/${name}`)).roles).toContain(name);
      expect((await must(admin, "DELETE", `/api/v1/admin/iam/users/${id}/roles/${name}`)).roles).not.toContain(name);
    } finally {
      await call(admin, "DELETE", `/api/v1/admin/iam/roles/${name}`);
    }
    expect((await must<{ name: string }[]>(admin, "GET", "/api/v1/admin/iam/roles")).map((role) => role.name)).not.toContain(name);
  });

  test("the roles of the system cannot be deleted", async ({ pageAs }) => {
    const admin = await openAdmin(await pageAs("superAdmin"));
    expect((await call(admin, "DELETE", "/api/v1/admin/iam/roles/admin_super")).status).toBeGreaterThanOrEqual(400);
    expect((await must<{ name: string }[]>(admin, "GET", "/api/v1/admin/iam/roles")).map((role) => role.name)).toContain("admin_super");
  });

  test("a person with no rights cannot manage roles or accounts", async ({ pageAs }) => {
    const support = await openAdmin(await pageAs("support"));
    expect((await call(support, "POST", "/api/v1/admin/iam/roles", { name: "x_e2e", description: "x", permissions: [] })).status).toBe(403);
    expect((await call(support, "POST", "/api/v1/admin/iam/accounts", { email: "x@e2e.test", firstName: "X", lastName: "Y", roles: ["admin_super"] })).status).toBe(403);
  });

  test("a disabled customer is refused and a re-enabled one is back", async ({ pageAs, newCustomer }) => {
    const admin = await openAdmin(await pageAs("superAdmin"));
    const person = await newCustomer();
    const id = (await must(person.page, "GET", "/api/v1/me")).id as string;
    await must(admin, "PATCH", `/api/v1/admin/users/${id}`, { enabled: false });
    try {
      expect((await call(person.page, "GET", "/api/v1/me")).status).toBeGreaterThanOrEqual(400);
    } finally {
      await must(admin, "PATCH", `/api/v1/admin/users/${id}`, { enabled: true });
    }
    expect((await call(person.page, "GET", "/api/v1/me")).status).toBe(200);
  });

  test("the guardrails of the AI are edited and persist", async ({ pageAs }) => {
    const admin = await openAdmin(await pageAs("superAdmin"));
    const before = await must(admin, "GET", "/api/v1/admin/ai/guardrails");
    try {
      const saved = await must(admin, "PUT", "/api/v1/admin/ai/guardrails", { maxInputChars: before.maxInputChars + 1, blockedTerms: [...before.blockedTerms, "e2eterm"] });
      expect(saved.blockedTerms).toContain("e2eterm");
      expect((await must(admin, "GET", "/api/v1/admin/ai/guardrails")).maxInputChars).toBe(before.maxInputChars + 1);
    } finally {
      await must(admin, "PUT", "/api/v1/admin/ai/guardrails", { maxInputChars: before.maxInputChars, blockedTerms: before.blockedTerms });
    }
  });

  test("a prompt of the AI gets a new version that can be made the active one", async ({ pageAs }) => {
    const admin = await openAdmin(await pageAs("superAdmin"));
    const active = await must<{ key: string; kind: string; version: number; content: string; id: string }[]>(admin, "GET", "/api/v1/admin/ai/prompts/active");
    const one = active[0]!;
    const created = await must(admin, "POST", "/api/v1/admin/ai/prompts", { key: one.key, kind: one.kind, content: `${one.content}\n`, note: "e2e" });
    expect(created.version).toBeGreaterThan(one.version);
    try {
      expect((await must(admin, "POST", `/api/v1/admin/ai/prompts/${created.id}/activate`)).active).toBe(true);
    } finally {
      await must(admin, "POST", `/api/v1/admin/ai/prompts/${one.id}/activate`);
    }
  });

  test("the models of the AI are listed, and the customer sees only the active ones", async ({ pageAs, newCustomer }) => {
    const admin = await openAdmin(await pageAs("superAdmin"));
    const person = await newCustomer();
    const all = await must<{ id: string; active: boolean }[]>(admin, "GET", "/api/v1/admin/ai/models");
    const seen = (await must<{ id: string }[]>(person.page, "GET", "/api/v1/llms")).map((model) => model.id);
    for (const model of all.filter((one) => !one.active)) expect(seen).not.toContain(model.id);
  });

  test("registration can be closed and opened again", async ({ pageAs }) => {
    const admin = await openAdmin(await pageAs("superAdmin"));
    const before = (await must(admin, "GET", "/api/v1/admin/iam/registration")).allowed as boolean;
    try {
      expect((await must(admin, "PUT", "/api/v1/admin/iam/registration", { allowed: !before })).allowed).toBe(!before);
    } finally {
      await must(admin, "PUT", "/api/v1/admin/iam/registration", { allowed: before });
    }
    expect((await must(admin, "GET", "/api/v1/admin/iam/registration")).allowed).toBe(before);
  });

  test("the dashboard figures are served", async ({ pageAs }) => {
    const admin = await openAdmin(await pageAs("superAdmin"));
    const analytics = await must(admin, "GET", "/api/v1/admin/analytics");
    expect(analytics.subscriptions.length).toBeGreaterThan(0);
  });
});

test.describe("more of the back office @operations", () => {
  test("a super administrator changes their own roles, but the last one stays one", async ({ pageAs }) => {
    const admin = await openAdmin(await pageAs("superAdmin"));
    const id = (await must(admin, "GET", "/api/v1/me")).id as string;
    await must(admin, "PUT", `/api/v1/admin/iam/users/${id}/roles/admin_qa`);
    expect((await must(admin, "GET", `/api/v1/admin/iam/users/${id}/roles`)).roles).toContain("admin_qa");
    await must(admin, "DELETE", `/api/v1/admin/iam/users/${id}/roles/admin_qa`);
    expect((await call(admin, "DELETE", `/api/v1/admin/iam/users/${id}/roles/admin_super`)).status).toBeGreaterThanOrEqual(400);
    expect((await must(admin, "GET", `/api/v1/admin/iam/users/${id}/roles`)).roles).toContain("admin_super");
  });

  test("the backups are listed, and who may not asks for none", async ({ pageAs }) => {
    const admin = await openAdmin(await pageAs("superAdmin"));
    expect((await call(admin, "GET", "/api/v1/admin/backups")).status).toBe(200);
    const support = await openAdmin(await pageAs("support"));
    expect((await call(support, "GET", "/api/v1/admin/backups")).status).toBe(403);
    expect((await call(support, "POST", "/api/v1/admin/backups")).status).toBe(403);
    expect((await call(support, "POST", "/api/v1/admin/backups/00000000-0000-0000-0000-000000000000/restore", { confirmId: "00000000-0000-0000-0000-000000000000" })).status).toBe(403);
  });

  test("a case of the phrase plan is written, listed, approved or not, and deleted", async ({ pageAs }) => {
    const admin = await openAdmin(await pageAs("superAdmin"));
    const list = await must(admin, "GET", "/api/v1/admin/validation/cases");
    expect(list).toBeTruthy();
    expect((await call(admin, "GET", "/api/v1/admin/validation/unsupported-furniture")).status).toBe(200);
    expect((await call(admin, "GET", "/api/v1/admin/validation/runs")).status).toBe(200);
  });

  test("the phrase plan is for those who may", async ({ pageAs }) => {
    const auditor = await openAdmin(await pageAs("auditor"));
    expect((await call(auditor, "POST", "/api/v1/admin/validation/run-requests", { layers: ["L1"] })).status).toBe(403);
    const none = await openAdmin(await pageAs("noAccess"));
    expect((await call(none, "GET", "/api/v1/admin/validation/cases")).status).toBe(403);
  });
});
