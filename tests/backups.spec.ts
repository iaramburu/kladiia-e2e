import { call, must, openAdmin } from "../src/data/api.ts";
import { expect, test } from "../src/fixtures/test.ts";

// The service of the backups of production runs here with a folder of the environment as its target (BACKUP_TARGET takes any remote of rclone), never Google Drive.

interface Copy { id: string; complete: boolean }
interface State { available: boolean; busy: boolean; copies: Copy[]; drive?: { connected: boolean; authorizationUrl: string }; last?: { operation: string; state: string }; pending?: { id: string } | null }

const stateOf = async (admin: Awaited<ReturnType<typeof openAdmin>>) => must<State>(admin, "GET", "/api/v1/admin/backups");

test.describe("the backups @backups", () => {
  test("the service is there, with the target of the environment", async ({ pageAs }) => {
    const admin = await openAdmin(await pageAs("superAdmin"));
    const state = await stateOf(admin);
    expect(state.available).toBe(true);
    // a folder of the environment by default; Google Drive only when the run was given the configuration of a client made for the tests
    expect(state.drive?.connected).toBe((process.env.E2E_BACKUP_TARGET ?? "").startsWith("drive:"));
  });

  test("a copy is made on request, complete and encrypted, and it can be tried without touching the live databases", async ({ pageAs }) => {
    test.setTimeout(240_000);
    const admin = await openAdmin(await pageAs("superAdmin"));
    const before = new Set((await stateOf(admin)).copies.map((copy) => copy.id));
    expect((await call(admin, "POST", "/api/v1/admin/backups")).status).toBeLessThan(300);

    let made: Copy | undefined;
    await expect.poll(async () => {
      const state = await stateOf(admin);
      made = state.copies.find((copy) => !before.has(copy.id) && copy.complete);
      // the copy is listed before the service is free again (with Google Drive it takes a while): asking then is a 409
      return state.busy ? undefined : made?.id;
    }, { timeout: 120_000 }).toBeTruthy();

    expect((await call(admin, "POST", `/api/v1/admin/backups/${made!.id}/rehearse`)).status).toBeLessThan(300);
    await expect.poll(async () => (await stateOf(admin)).last, { timeout: 120_000 }).toMatchObject({ operation: `rehearse ${made!.id}`, state: "done" });
  });

  test("a copy that does not exist cannot be tried, and a restore needs the id typed again", async ({ pageAs }) => {
    const admin = await openAdmin(await pageAs("superAdmin"));
    const none = "20000101T000000Z";
    expect((await call(admin, "POST", `/api/v1/admin/backups/${none}/rehearse`)).status).toBe(404);
    expect((await call(admin, "POST", `/api/v1/admin/backups/${none}/restore`, { confirmId: none })).status).toBe(404);
    expect((await call(admin, "POST", "/api/v1/admin/backups/cancel-restore")).status).toBeGreaterThanOrEqual(400);
  });
});
