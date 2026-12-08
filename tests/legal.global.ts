import { createHash } from "node:crypto";
import { env } from "../src/config/env.ts";
import { call, must, openAdmin } from "../src/data/api.ts";
import { sql } from "../src/data/database.ts";
import { draftTerms, publishTerms, termsVersions, type Version } from "../src/data/policies.ts";
import { expect, test } from "../src/fixtures/test.ts";

// It publishes policies, which obliges everybody: it runs with the other global tests, after the rest.

interface PolicyDocument { version: number; html: string; pdfUrl: string; pdfSha256: string }

test.describe("the legal documents, in the back office and for the public @privacy", () => {
  test("only who may can read, write and publish them", async ({ pageAs }) => {
    const admin = await openAdmin(await pageAs("superAdmin"));
    const draft = await draftTerms(admin);
    const auditor = await openAdmin(await pageAs("auditor"));
    const support = await openAdmin(await pageAs("support"));

    expect((await call(auditor, "GET", "/api/v1/admin/policies")).status).toBe(200);
    expect((await call(auditor, "POST", "/api/v1/admin/policies", { type: "PRIVACY" })).status).toBe(403);
    expect((await call(auditor, "POST", `/api/v1/admin/policies/${draft.id}/publish`)).status).toBe(403);
    expect((await call(auditor, "DELETE", `/api/v1/admin/policies/${draft.id}`)).status).toBe(403);
    expect((await call(support, "GET", "/api/v1/admin/policies")).status).toBe(403);
    expect((await call(support, "GET", "/api/v1/admin/policy-variables")).status).toBe(403);
  });

  test("a draft with a variable that has no value cannot be published", async ({ pageAs }) => {
    const admin = await openAdmin(await pageAs("superAdmin"));
    // the draft of the cookies policy: no other test needs it, so it can be spoiled and deleted
    const waiting = (await must<Version[]>(admin, "GET", "/api/v1/admin/policies")).find((v) => v.type === "COOKIES" && v.status === "DRAFT");
    const draft = waiting ?? await must<Version>(admin, "POST", "/api/v1/admin/policies", { type: "COOKIES" });
    for (const language of ["en", "es", "fr", "de"]) {
      await must(admin, "PUT", `/api/v1/admin/policies/${draft.id}/texts/${language}`, undefined, { type: "text/markdown", text: "# Terms\n\n{{e2e.missing}}\n" });
    }
    expect((await call(admin, "POST", `/api/v1/admin/policies/${draft.id}/publish`)).status).toBeGreaterThanOrEqual(400);
    expect((await must<Version>(admin, "GET", `/api/v1/admin/policies/${draft.id}`)).status).toBe("DRAFT");
    await must(admin, "DELETE", `/api/v1/admin/policies/${draft.id}`);
  });

  test("what is published is public, frozen and the same bytes that were recorded", async ({ pageAs, page, newCustomer }) => {
    const admin = await openAdmin(await pageAs("superAdmin"));
    const version = await publishTerms(admin);
    const published = (await termsVersions(admin)).find((v) => v.version === version)!;
    const draft = await draftTerms(admin);
    await newCustomer(); // accepts it, so that there is an acceptance to protect

    await test.step("a published version cannot be changed or deleted", async () => {
      expect((await call(admin, "PUT", `/api/v1/admin/policies/${published.id}/texts/en`, undefined, { type: "text/markdown", text: "# Changed" })).status).toBeGreaterThanOrEqual(400);
      expect((await call(admin, "DELETE", `/api/v1/admin/policies/${published.id}`)).status).toBeGreaterThanOrEqual(400);
    });

    await test.step("nor in the database", async () => {
      expect(() => sql("update account.policy_documents set html = 'x'")).toThrow();
      expect(() => sql("delete from account.policy_acceptances")).toThrow();
    });

    await page.goto(`${env.urls.web}/terms`);
    const read = () => page.evaluate(async (api) => (await (await fetch(`${api}/api/v1/policies/TERMS`)).json()) as PolicyDocument, env.urls.api);

    await test.step("the web shows the version in force, without signing in", async () => {
      await expect(page.locator("article.policy-article")).toBeVisible();
      await expect(page.getByText(new RegExp(`Version ${version} `))).toBeVisible();
    });

    await test.step("drafts are not public", async () => {
      const listed = await page.evaluate(async (api) => (await (await fetch(`${api}/api/v1/policies/TERMS/versions`)).json()) as { version: number }[], env.urls.api);
      expect(listed.map((v) => v.version)).toContain(version);
      expect(listed.map((v) => v.version)).not.toContain(draft.version);
    });

    const before = await read();
    await test.step("the PDF is the one of the recorded hash", async () => {
      const bytes = await page.evaluate(async (url) => Array.from(new Uint8Array(await (await fetch(url)).arrayBuffer())), env.urls.api + before.pdfUrl);
      expect(createHash("sha256").update(Buffer.from(bytes)).digest("hex")).toBe(before.pdfSha256);
    });

    await test.step("changing a variable does not touch what was published", async () => {
      const values = Object.fromEntries(["en", "es", "fr", "de"].map((language) => [language, `changed by e2e ${language}`]));
      await must(admin, "PUT", "/api/v1/admin/policy-variables/refund.policy", { values });
      const after = await read();
      expect(after.pdfSha256).toBe(before.pdfSha256);
      expect(after.html).not.toContain("changed by e2e");
    });
  });

  test("the terms are served in the four languages, and the web shows each in the language of the device", async ({ browser }) => {
    const bodies = new Set<string>();
    for (const language of ["en", "es", "fr", "de"]) {
      const context = await browser.newContext({ ignoreHTTPSErrors: true, locale: language });
      try {
        const page = await context.newPage();
        await page.goto(`${env.urls.web}/terms`);
        await expect(page.locator("article.policy-article")).toBeVisible({ timeout: 20_000 });
        await expect(page.locator("html")).toHaveAttribute("lang", language);
        const served = await page.evaluate(async ({ api, lang }) => (await (await fetch(`${api}/api/v1/policies/TERMS?language=${lang}`)).json()) as PolicyDocument, { api: env.urls.api, lang: language });
        bodies.add(served.html);
      } finally {
        await context.close();
      }
    }
    expect(bodies.size).toBe(4);
  });
});
