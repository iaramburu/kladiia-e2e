import { call, must, openAdmin } from "../src/data/api.ts";
import { env } from "../src/config/env.ts";
import { unique } from "../src/data/test-data.ts";
import { expect, test } from "../src/fixtures/test.ts";

/** Every screen of the back office that has no identifier in its address. */
const SCREENS = [
  "/", "/account", "/ai", "/ai/guardrails", "/ai/models", "/ai/prompts", "/audit", "/backups", "/catalog", "/catalog/suppliers", "/iam", "/iam/permissions", "/iam/roles",
  "/iam/users", "/legal", "/legal/policies", "/legal/variables", "/maintenance", "/pricing", "/pricing/credits", "/pricing/plans", "/quality", "/quality/rejected",
  "/quality/test-cases", "/quality/executions",
];

test.describe("the screens of the back office @operations", () => {
  test("every screen opens for the super administrator with no error in the page", async ({ pageAs }) => {
    const admin = await pageAs("superAdmin");
    const errors: string[] = [];
    admin.on("pageerror", (error) => errors.push(error.message));
    for (const path of SCREENS) {
      const answer = await admin.goto(`${env.urls.admin}${path}`);
      expect(answer?.status(), path).toBeLessThan(400);
      await expect(admin.locator("main, #main").first(), path).toBeVisible();
    }
    expect(errors).toEqual([]);
  });

  test("a role is created, shown and deleted from the roles screen", async ({ pageAs }) => {
    const admin = await openAdmin(await pageAs("superAdmin"));
    const name = `admin_${unique("r").replace(/[^a-z0-9]/gi, "_").toLowerCase()}`.slice(0, 40);
    try {
      await admin.goto(`${env.urls.admin}/iam/roles`);
      await admin.getByRole("button", { name: /New role/ }).click();
      const form = admin.getByRole("form", { name: "New role" });
      await form.getByLabel("Name").fill(name);
      await form.getByLabel("Description").fill("e2e");
      await form.getByRole("button", { name: "Create the role" }).click();

      const role = admin.getByRole("region", { name });
      await expect(role).toBeVisible({ timeout: 20_000 });
      expect((await must<{ name: string }[]>(admin, "GET", "/api/v1/admin/iam/roles")).map((one) => one.name)).toContain(name);

      await role.getByRole("button", { name: "Delete the role" }).click();
      await role.getByRole("button", { name: `Yes, delete ${name}` }).click();
      await expect.poll(async () => (await must<{ name: string }[]>(admin, "GET", "/api/v1/admin/iam/roles")).map((one) => one.name), { timeout: 20_000 }).not.toContain(name);
    } finally {
      await call(admin, "DELETE", `/api/v1/admin/iam/roles/${name}`);
    }
  });

  test("the system roles are shown as immutable", async ({ pageAs }) => {
    const admin = await openAdmin(await pageAs("superAdmin"));
    await admin.goto(`${env.urls.admin}/iam/roles?role=admin_super`);
    const role = admin.getByRole("region", { name: "admin_super" });
    await expect(role).toBeVisible();
    await expect(role.getByText("System", { exact: true })).toBeVisible();
    await expect(role.getByRole("button", { name: /Save changes/ })).toBeDisabled();
  });

  test("maintenance is switched on and off from its screen, and customers feel it", async ({ pageAs, newCustomer }) => {
    const admin = await openAdmin(await pageAs("superAdmin"));
    const person = await newCustomer();
    admin.on("dialog", (dialog) => dialog.accept()); // "Customers will be unable to use Kladiia. Continue?"
    try {
      await admin.goto(`${env.urls.admin}/maintenance`);
      await expect(admin.getByText("Kladiia is open.")).toBeVisible();
      await admin.getByRole("button", { name: "Switch on now" }).click();
      await expect(admin.getByText(/Maintenance is on/).first()).toBeVisible({ timeout: 20_000 });
      await expect.poll(async () => (await call(person.page, "GET", "/api/v1/projects")).status, { timeout: 30_000 }).toBe(503);
      await admin.getByRole("button", { name: "Switch off" }).click();
      await expect(admin.getByText("Kladiia is open.")).toBeVisible({ timeout: 20_000 });
    } finally {
      await call(admin, "DELETE", "/api/v1/admin/maintenance");
    }
    await expect.poll(async () => (await call(person.page, "GET", "/api/v1/projects")).status, { timeout: 30_000 }).toBe(200);
  });

  test("the audit screen lists what was done in this run", async ({ pageAs }) => {
    const admin = await openAdmin(await pageAs("superAdmin"));
    await admin.goto(`${env.urls.admin}/audit`);
    await expect(admin.getByRole("table").first()).toBeVisible({ timeout: 20_000 });
    expect((await must(admin, "GET", "/api/v1/admin/audit")).totalElements).toBeGreaterThan(0);
  });

  test("the plans screen shows every plan of the catalog", async ({ pageAs }) => {
    const admin = await openAdmin(await pageAs("superAdmin"));
    await admin.goto(`${env.urls.admin}/pricing/plans`);
    const plans = await must<{ code: string }[]>(admin, "GET", "/api/v1/admin/plans");
    for (const plan of plans) await expect(admin.getByText(plan.code, { exact: true }).first()).toBeVisible({ timeout: 20_000 });
  });

  test("a role is given to a person and taken from the page of the person", async ({ pageAs, newCustomer }) => {
    const admin = await openAdmin(await pageAs("superAdmin"));
    const person = await newCustomer();
    const id = (await must(person.page, "GET", "/api/v1/me")).id as string;
    await admin.goto(`${env.urls.admin}/iam/users/${id}`);
    const rolesOf = async () => (await must(admin, "GET", `/api/v1/admin/iam/users/${id}/roles`)).roles as string[];

    await admin.getByRole("switch", { name: "admin_auditor" }).click();
    await admin.getByRole("button", { name: "Save changes" }).click();
    await expect.poll(rolesOf, { timeout: 20_000 }).toContain("admin_auditor");

    await admin.getByRole("switch", { name: "admin_auditor" }).click();
    await admin.getByRole("button", { name: "Save changes" }).click();
    await expect.poll(rolesOf, { timeout: 20_000 }).not.toContain("admin_auditor");
  });

  test("a draft of a legal policy is edited and saved from its screen, and checked before publishing", async ({ pageAs }) => {
    const admin = await openAdmin(await pageAs("superAdmin"));
    const waiting = (await must<{ id: string; type: string; status: string }[]>(admin, "GET", "/api/v1/admin/policies")).find((v) => v.type === "COOKIES" && v.status === "DRAFT");
    const draft = waiting ?? await must<{ id: string }>(admin, "POST", "/api/v1/admin/policies", { type: "COOKIES" });
    try {
      await admin.goto(`${env.urls.admin}/legal/policies/${draft.id}`);
      const editor = admin.getByLabel("Markdown text (English)");
      await expect(editor).toBeVisible({ timeout: 20_000 });
      const text = `# Cookies ${unique("text")}

Written from the screen.
`;
      await editor.fill(text);
      await admin.getByRole("button", { name: "Save", exact: true }).click();
      await expect.poll(async () => JSON.stringify((await call(admin, "GET", `/api/v1/admin/policies/${draft.id}`)).body), { timeout: 20_000 }).toContain("Written from the screen.");

      await admin.getByRole("button", { name: "Check before publishing" }).click();
      await expect(admin.getByText(/publishable|missing|Variables|blocker/i).first()).toBeVisible({ timeout: 20_000 });
    } finally {
      if (!waiting) await call(admin, "DELETE", `/api/v1/admin/policies/${draft.id}`);
    }
  });
});
