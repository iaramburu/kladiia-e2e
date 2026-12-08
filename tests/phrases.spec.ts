import { call, must, openAdmin } from "../src/data/api.ts";
import { unique } from "../src/data/test-data.ts";
import { expect, test } from "../src/fixtures/test.ts";

// The layer L1 of the phrase plan (reading) needs no model, so it runs for real here: the runner of the API takes the request that the back office makes.

interface Case { id: string; status: string }
interface Detail { phraseCase: Case; passed?: boolean | null }
interface Request { id: string; finishedAt?: string | null }

const CASES = "/api/v1/admin/validation/cases";
const REQUESTS = "/api/v1/admin/validation/run-requests";

test.describe("the phrase plan @backoffice", () => {
  test("a run asked from the back office checks the cases, and only one that came out as expected can be approved", async ({ pageAs }) => {
    test.setTimeout(180_000);
    const admin = await openAdmin(await pageAs("superAdmin"));
    const category = unique("phrases").slice(-60);
    const made: string[] = [];
    // the words ask for a bunk bed: one case expects that, the other expects something else
    const write = async (kind: string) => {
      const created = await must<Case>(admin, "POST", CASES, { category, locale: "en", phrase: "I want a bunk bed", source: "TEAM", expected: { layer: "L1", readings: { unsupportedFurniture: [kind] } } });
      made.push(created.id);
      return created.id;
    };
    try {
      const right = await write("BUNK_BED");
      const wrong = await write("SOFA");

      const asked = await must<Request>(admin, "POST", REQUESTS, { layers: ["L1"] });
      await expect.poll(async () => (await must<Request[]>(admin, "GET", REQUESTS)).find((one) => one.id === asked.id)?.finishedAt ?? null, { timeout: 120_000 }).not.toBeNull();

      expect((await must<Detail>(admin, "GET", `${CASES}/${right}`)).passed).toBe(true);
      expect((await must<Detail>(admin, "GET", `${CASES}/${wrong}`)).passed).toBe(false);
      expect((await call(admin, "POST", `${CASES}/${wrong}/approve`)).status).toBe(422);
      expect((await must<Case>(admin, "POST", `${CASES}/${right}/approve`)).status).toBe("VALIDATED");
    } finally {
      for (const id of made) await call(admin, "DELETE", `${CASES}/${id}`);
    }
  });
});
