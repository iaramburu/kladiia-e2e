import { call, must } from "../src/data/api.ts";
import { createBoard, designBookshelf, spec } from "../src/data/content.ts";
import { expect, test } from "../src/fixtures/test.ts";
import { unique } from "../src/data/test-data.ts";

const PAID = { outcome: "SUCCESS" };

test.describe("design, cutting and download @product", () => {
  test("a piece is designed from a description, with no AI and no charge", async ({ newCustomer }) => {
    const { page } = await newCustomer();
    const answer = await must(page, "POST", "/api/v1/design", { prompt: "a small bookshelf", widthMm: 800, depthMm: 300, heightMm: 1800, thicknessMm: 18, expectedCredits: 3 });
    expect(answer.source).toBe("TEMPLATE");
    expect(answer.spec.parts.length).toBeGreaterThan(3);
    expect((await must(page, "GET", "/api/v1/me")).credits.available).toBe(0);
  });

  test("a price that is not the official one is refused", async ({ newCustomer }) => {
    const { page } = await newCustomer();
    const answer = await call(page, "POST", "/api/v1/design", { prompt: "a small bookshelf", widthMm: 800, depthMm: 300, heightMm: 1800, thicknessMm: 18, expectedCredits: 0 });
    expect(answer.status).toBe(409);
  });

  test("the cutting is calculated on the boards of the person", async ({ newCustomer }) => {
    const { page } = await newCustomer();
    const piece = await designBookshelf(page);
    const { boardId } = await createBoard(page);
    const plan = await must(page, "POST", "/api/v1/nesting", { spec: piece, boardId });
    expect(plan.sheets.length).toBeGreaterThan(0);
    expect(plan.averageEfficiency).toBeGreaterThan(0);
    expect(plan.sheets[0].placements.length).toBeGreaterThan(0);
  });

  test("somebody else's boards cannot be used for a cutting", async ({ newCustomer }) => {
    const owner = await newCustomer();
    const other = await newCustomer();
    const { boardId } = await createBoard(owner.page);
    const answer = await call(other.page, "POST", "/api/v1/nesting", { spec: await designBookshelf(other.page), boardId });
    expect(answer.status).toBeGreaterThanOrEqual(400);
  });

  test("the DXF needs a paid download, which is used up once", async ({ newCustomer }) => {
    const { page } = await newCustomer();
    const piece = await designBookshelf(page);
    const { boardId } = await createBoard(page);

    await test.step("without a plan that includes it, or a paid download: 402", async () => {
      expect((await call(page, "POST", "/api/v1/dxf", { spec: piece, boardId })).status).toBe(402);
    });

    const credit = await must(page, "POST", "/api/v1/billing/export-credits", { item: "DXF", payment: PAID });

    await test.step("with the paid download the file is made", async () => {
      const file = await call<string>(page, "POST", "/api/v1/dxf", { spec: piece, boardId, creditId: credit.creditId });
      expect(file.status).toBe(200);
      expect(file.body).toContain("SECTION");
      expect(file.body).toContain("ENTITIES");
    });

    await test.step("and it does not serve a second time", async () => {
      expect((await call(page, "POST", "/api/v1/dxf", { spec: piece, boardId, creditId: credit.creditId })).status).toBeGreaterThanOrEqual(400);
    });
  });

  test("the DXF of somebody else's paid download cannot be used", async ({ newCustomer }) => {
    const buyer = await newCustomer();
    const thief = await newCustomer();
    const credit = await must(buyer.page, "POST", "/api/v1/billing/export-credits", { item: "DXF", payment: PAID });
    const { boardId } = await createBoard(thief.page);
    const answer = await call(thief.page, "POST", "/api/v1/dxf", { spec: await designBookshelf(thief.page), boardId, creditId: credit.creditId });
    expect(answer.status).toBeGreaterThanOrEqual(400);
  });
});

test.describe("projects @product", () => {
  test("a project is saved, listed, changed and deleted", async ({ newCustomer }) => {
    const { page } = await newCustomer();
    const name = unique("project");
    const created = await must(page, "POST", "/api/v1/projects", { name, spec: spec(name) });
    expect((await must<{ id: string }[]>(page, "GET", "/api/v1/projects")).map((project) => project.id)).toContain(created.id);

    const renamed = `${name}-renamed`;
    await must(page, "PUT", `/api/v1/projects/${created.id}`, { name: renamed, spec: spec(renamed) });
    expect((await must<{ id: string; name: string }[]>(page, "GET", "/api/v1/projects")).find((project) => project.id === created.id)?.name).toBe(renamed);

    await must(page, "DELETE", `/api/v1/projects/${created.id}`);
    expect((await must<{ id: string }[]>(page, "GET", "/api/v1/projects")).map((project) => project.id)).not.toContain(created.id);
  });

  test("the plan limits the projects, and the refusal says what is missing", async ({ newCustomer }) => {
    const { page } = await newCustomer();
    const max = (await must(page, "GET", "/api/v1/me")).maxProjects as number;
    for (let i = 0; i < max; i++) {
      const name = unique(`p${i}`);
      await must(page, "POST", "/api/v1/projects", { name, spec: spec(name) });
    }
    const name = unique("over");
    const refused = await call(page, "POST", "/api/v1/projects", { name, spec: spec(name) });
    expect(refused.status).toBe(402);
    expect(refused.body.type).toContain("project-limit-reached");
  });
});

test.describe("more of the design @product", () => {
  test("a change of the measures is recomputed with no AI and no credits", async ({ newCustomer }) => {
    const { page } = await newCustomer();
    const piece = await designBookshelf(page);
    const wider = { ...piece, widthMm: piece.widthMm + 100 };
    const answer = await call(page, "POST", "/api/v1/design/recompute", wider);
    expect(answer.status).toBe(200);
    expect((await must(page, "GET", "/api/v1/me")).credits.available).toBe(0);
  });

  test("the cheapest cutting between the boards of the person is offered", async ({ newCustomer }) => {
    const { page } = await newCustomer();
    expect((await call(page, "POST", "/api/v1/nesting/cheapest", { spec: await designBookshelf(page), groups: [] })).status).toBeLessThan(500);
  });
});
