import { execFileSync } from "node:child_process";
import { emailOf } from "../src/config/roles.ts";
import { call, must, openAdmin } from "../src/data/api.ts";
import { unique } from "../src/data/test-data.ts";
import { expect, test } from "../src/fixtures/test.ts";
import { signIn } from "../src/pages/sign-in.ts";

// A restore replaces every database of the environment with a copy, so it runs with the global tests, after the rest.

/** How many times the restart policy has started the container again. */
const restarts = (service: string) => Number(execFileSync("docker", ["inspect", "-f", "{{.RestartCount}}", `kladiia-e2e-${service}-1`], { encoding: "utf8" }).trim());

interface State { copies: { id: string; complete: boolean }[]; busy: boolean; pending?: { id: string } | null; last?: { operation: string; state: string } }

test.describe("restoring a copy @backups", () => {
  test("a restore waits and can be cancelled, and when it runs what was done after the copy is gone", async ({ browser, pageAs }) => {
    test.setTimeout(600_000);
    const context = await browser.newContext({ ignoreHTTPSErrors: true, locale: "en-US" });
    try {
      const page = await context.newPage();
      await signIn(page, "admin", emailOf("superAdmin"), 30_000); // a restore needs a sign-in of the last five minutes
      const state = () => must<State>(page, "GET", "/api/v1/admin/backups");
      const before = new Set((await state()).copies.map((copy) => copy.id));
      await must(page, "POST", "/api/v1/admin/backups");
      // a copy or a cancelled restore shows before the service is free again (with Google Drive it takes a while): asking then is a 409
      const idle = () => expect.poll(async () => (await state()).busy, { timeout: 120_000 }).toBe(false);
      let id = "";
      await expect.poll(async () => (id = (await state()).copies.find((copy) => !before.has(copy.id) && copy.complete)?.id ?? ""), { timeout: 120_000 }).not.toBe("");

      await test.step("a restore without the id typed again is refused", async () => {
        expect((await call(page, "POST", `/api/v1/admin/backups/${id}/restore`, { confirmId: "not-the-id" })).status).toBe(409);
      });
      await test.step("a restore waits, and while it waits it can be cancelled", async () => {
        await idle();
        expect((await call(page, "POST", `/api/v1/admin/backups/${id}/restore`, { confirmId: id })).status).toBeLessThan(300);
        await expect.poll(async () => (await state()).pending?.id, { timeout: 30_000 }).toBe(id);
        await expect.poll(async () => (await call(page, "POST", "/api/v1/admin/backups/cancel-restore")).status, { timeout: 30_000 }).toBeLessThan(300); // busy while the service reads the request
        await expect.poll(async () => (await state()).pending ?? null, { timeout: 30_000 }).toBeNull();
      });

      const slug = unique("after").slice(-30);
      const supplier = await must<{ id: string }>(page, "POST", "/api/v1/admin/suppliers", { slug, name: `After ${slug}`, country: "ES", vatIncluded: true, vatRatePercent: 21, minPlan: "FREE", isActive: true });
      const suppliers = async () => (await call<{ id: string }[]>(page, "GET", "/api/v1/admin/suppliers")).body?.map((one) => one.id) ?? [];
      expect(await suppliers()).toContain(supplier.id);

      await test.step("the restore starts when its time comes and puts the databases back as the copy had them", async () => {
        await idle();
        const before = { keycloak: restarts("keycloak"), backend: restarts("backend") };
        expect((await call(page, "POST", `/api/v1/admin/backups/${id}/restore`, { confirmId: id })).status).toBeLessThan(300);
        // Keycloak and the API start again by themselves, one after the other: a call made meanwhile fails and is made again
        const last = async () => (await state().catch(() => undefined))?.last;
        await expect.poll(async () => { const done = await last(); return `${done?.operation} ${done?.state}`; }, { timeout: 300_000, intervals: [5_000] }).toBe(`restore ${id} done`);
        await expect.poll(() => restarts("keycloak"), { timeout: 120_000 }).toBeGreaterThan(before.keycloak);
        await expect.poll(() => restarts("backend"), { timeout: 300_000 }).toBeGreaterThan(before.backend);
        await expect.poll(async () => (await call(page, "GET", "/api/v1/admin/suppliers").catch(() => ({ status: 0 }))).status, { timeout: 180_000 }).toBe(200);
        expect(await suppliers()).not.toContain(supplier.id);
      });
    } finally {
      await context.close();
    }
  });
});
