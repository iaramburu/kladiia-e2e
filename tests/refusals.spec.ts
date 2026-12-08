import { env } from "../src/config/env.ts";
import { call, must, openAdmin } from "../src/data/api.ts";
import { designBookshelf } from "../src/data/content.ts";
import { expect, test } from "../src/fixtures/test.ts";

// What must be refused, and that a refusal costs nothing and is never a server error.

const PAID = { outcome: "SUCCESS" };
const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWmMIQAAAABJRU5ErkJggg==";
const stats = async () => (await (await fetch(`${env.aiUrl}/_stats`)).json()) as { requests: number };

/** Refused because of what was sent: never accepted, never a failure of the server. */
const refused = (status: number, what: string) => {
  expect(status, what).toBeGreaterThanOrEqual(400);
  expect(status, what).toBeLessThan(500);
};

test.describe("refused requests @product", () => {
  test("a file that is not an accepted image is refused, whatever it says it is", async ({ newCustomer }) => {
    const { page } = await newCustomer();
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>';
    refused((await call(page, "POST", "/api/v1/textures", undefined, { type: "image/png", text: svg })).status, "an SVG declared as PNG");
    refused((await call(page, "POST", "/api/v1/textures", undefined, { type: "image/png", text: "not an image" })).status, "text declared as PNG");
  });

  test("a file over the size limit is refused", async ({ newCustomer }) => {
    const { page } = await newCustomer();
    const oversized = Buffer.concat([Buffer.from(PIXEL, "base64"), Buffer.alloc(2 * 1024 * 1024)]).toString("base64");
    refused((await call(page, "POST", "/api/v1/textures", undefined, { type: "image/png", base64: oversized })).status, "an image over 2 MB");
    refused((await call(page, "POST", "/api/v1/boards/import-file", undefined, { type: "text/csv", text: "x".repeat(5 * 1024 * 1024 + 1) })).status, "a price list over 5 MB");
  });

  test("measures that make no sense are refused with no charge", async ({ newCustomer }) => {
    const { page } = await newCustomer();
    for (const widthMm of [0, -800, "wide"]) {
      refused((await call(page, "POST", "/api/v1/design", { prompt: "a small bookshelf", widthMm, depthMm: 300, heightMm: 1800, thicknessMm: 18, expectedCredits: 3 })).status, `width ${widthMm}`);
    }
    refused((await call(page, "POST", "/api/v1/design", undefined, { type: "application/json", text: "{not json" })).status, "a broken body");
  });

  test("a plan without images in the AI cannot send one, and the model is not asked", async ({ newCustomer }) => {
    const { page } = await newCustomer();
    const before = (await stats()).requests;
    const answer = await call(page, "POST", "/api/v1/design/analyze-image?expectedCredits=1", undefined, { type: "image/png", base64: PIXEL });
    expect(answer.status).toBe(402);
    expect(answer.body.type).toContain("image-input-requires-plan");
    expect((await stats()).requests).toBe(before);
  });

  test("a kind of furniture that cannot be made yet is said so, with no model and no charge, and is counted", async ({ newCustomer, pageAs }) => {
    const { page } = await newCustomer();
    await must(page, "POST", "/api/v1/billing/subscription", { plan: "PRO", billingPeriod: "MONTHLY", payment: PAID });
    const admin = await openAdmin(await pageAs("superAdmin"));
    const bunkBeds = async () => (await must<{ kind: string; times: number }[]>(admin, "GET", "/api/v1/admin/validation/unsupported-furniture")).find((one) => one.kind === "BUNK_BED")?.times ?? 0;
    const counted = await bunkBeds();
    const requests = (await stats()).requests;
    const used = (await must(page, "GET", "/api/v1/me")).credits.usedThisMonth as number;

    const turn = await must(page, "POST", "/api/v1/design/converse", { mode: "CREATE", expectedCredits: 0, messages: [{ role: "USER", text: "I want a bunk bed" }] });
    expect(turn.reply.length).toBeGreaterThan(0);
    expect(turn.ready).toBeFalsy();
    expect((await stats()).requests).toBe(requests);
    expect((await must(page, "GET", "/api/v1/me")).credits.usedThisMonth).toBe(used);
    expect(await bunkBeds()).toBe(counted + 1);
  });
});

test.describe("the same paid download asked for many times at once @plans", () => {
  for (const [item, path] of [["PDF", "/api/v1/exports/authorize"], ["DXF", "/api/v1/dxf"]] as const) {
    test(`a ${item} that was paid once is served once`, async ({ newCustomer }) => {
      const { page } = await newCustomer();
      const spec = await designBookshelf(page);
      const board = await must<{ collection: { formats: { id: string }[] } }>(page, "POST", "/api/v1/collections", {
        name: `race-${item}-${Date.now()}`, material: "MDF", hasGrain: false,
        formats: [{ thicknessMm: 18, sheetWidthMm: 2440, sheetHeightMm: 1220, kerfMm: 3, costPerSheet: 40, quantity: 2, remnant: false }],
      });
      const { creditId } = await must(page, "POST", "/api/v1/billing/export-credits", { item, payment: PAID });
      const body = item === "PDF" ? { item, creditId } : { spec, boardId: board.collection.formats[0]!.id, creditId };

      const answers = await Promise.all(Array.from({ length: 8 }, () => call(page, "POST", path, body)));
      expect(answers.filter((answer) => answer.status < 300).length, answers.map((answer) => answer.status).join(", ")).toBe(1);
      expect(answers.filter((answer) => answer.status >= 500).length).toBe(0);
    });
  }
});

test.describe("a limit of the plan asked for many times at once @plans", () => {
  const collection = (name: string) => ({
    name, material: "MDF", hasGrain: false,
    formats: [{ thicknessMm: 18, sheetWidthMm: 2440, sheetHeightMm: 1220, kerfMm: 3, costPerSheet: 40, quantity: 1, remnant: false }],
  });

  for (const what of ["projects", "collections"] as const) {
    test(`no more ${what} are made than the plan includes`, async ({ newCustomer }) => {
      const { page } = await newCustomer(); // FREE: three of each
      const spec = what === "projects" ? await designBookshelf(page) : undefined;
      const body = (n: number) => (what === "projects" ? { name: `race-${n}-${Date.now()}`, spec } : collection(`race-${n}-${Date.now()}`));

      const answers = await Promise.all(Array.from({ length: 8 }, (_, n) => call(page, "POST", `/api/v1/${what}`, body(n))));
      const statuses = answers.map((answer) => answer.status).join(", ");
      expect(answers.filter((answer) => answer.status < 300).length, statuses).toBe(3);
      expect(answers.filter((answer) => answer.status === 402).length, statuses).toBe(5);
    });
  }
});
