import { call, must } from "../src/data/api.ts";
import { collection, createContent, spec, uploadTexture } from "../src/data/content.ts";
import { expect, test } from "../src/fixtures/test.ts";

test.describe("one customer never reaches what is another's @privacy", () => {
  test("lists, changes and deletions of somebody else's content", async ({ newCustomer }) => {
    const owner = await newCustomer();
    const other = await newCustomer();
    const content = await createContent(owner.page);

    await test.step("it is in nobody else's lists", async () => {
      expect((await must<{ id: string }[]>(other.page, "GET", "/api/v1/projects")).map((p) => p.id)).not.toContain(content.projectId);
      expect((await must<{ id: string }[]>(other.page, "GET", "/api/v1/collections")).map((c) => c.id)).not.toContain(content.collectionId);
    });

    await test.step("knowing the identifier is not enough to change or delete", async () => {
      const attempts = [
        ["PUT", `/api/v1/projects/${content.projectId}`, { name: "taken", spec: spec("taken") }],
        ["DELETE", `/api/v1/projects/${content.projectId}`],
        ["PUT", `/api/v1/collections/${content.collectionId}`, collection("taken")],
        ["DELETE", `/api/v1/collections/${content.collectionId}`],
      ] as const;
      for (const [method, path, body] of attempts) {
        expect([403, 404], `${method} ${path}`).toContain((await call(other.page, method, path, body)).status);
      }
    });

    await test.step("the owner still has it as it was", async () => {
      const projects = await must<{ id: string; name: string }[]>(owner.page, "GET", "/api/v1/projects");
      expect(projects.find((p) => p.id === content.projectId)?.name).toBe(content.projectName);
      const boards = await must<{ id: string; collection: { name: string } }[]>(owner.page, "GET", "/api/v1/collections");
      expect(boards.find((c) => c.id === content.collectionId)?.collection.name).toBe(content.collectionName);
    });
  });

  test("an uploaded image answers to its owner only, and goes with the account", async ({ newCustomer }) => {
    const owner = await newCustomer();
    const other = await newCustomer();
    const url = await uploadTexture(owner.page);

    expect((await call(owner.page, "GET", url)).status).toBe(200);
    expect((await call(other.page, "GET", url)).status).toBe(404);

    await must(owner.page, "POST", "/api/v1/me/erasure", { confirmEmail: owner.email });
    await expect.poll(async () => (await call(other.page, "GET", url)).status).toBe(404);
  });
});
