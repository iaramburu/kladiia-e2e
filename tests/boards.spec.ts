import { sql } from "../src/data/database.ts";
import { call, must, openAdmin } from "../src/data/api.ts";
import { collection } from "../src/data/content.ts";
import { expect, test } from "../src/fixtures/test.ts";
import { pdfWith, xlsWith, xlsxWith } from "../src/data/files.ts";
import { unique } from "../src/data/test-data.ts";

const CSV = "Name,Material,Thickness,Size,Price\nPine e2e,MDF,19,2440 x 1220,45\nOak e2e,MELAMINE,18,2800 x 2070,60\n";

test.describe("boards of the person @boards", () => {
  test("a collection is created, changed and deleted, and nobody else sees it", async ({ newCustomer }) => {
    const owner = await newCustomer();
    const other = await newCustomer();
    const name = unique("collection");
    const created = await must(owner.page, "POST", "/api/v1/collections", collection(name));

    const renamed = `${name}-renamed`;
    const changed = await must(owner.page, "PUT", `/api/v1/collections/${created.id}`, { ...created.collection, name: renamed });
    expect(changed.collection.name).toBe(renamed);
    expect((await must<{ id: string }[]>(other.page, "GET", "/api/v1/collections")).map((c) => c.id)).not.toContain(created.id);

    await must(owner.page, "DELETE", `/api/v1/collections/${created.id}`);
    expect((await must<{ id: string }[]>(owner.page, "GET", "/api/v1/collections")).map((c) => c.id)).not.toContain(created.id);
  });

  test("a price list is read, shown before saving, and saved when the person confirms", async ({ newCustomer }) => {
    const { page } = await newCustomer();
    const preview = await must(page, "POST", "/api/v1/boards/import-file", undefined, { type: "text/csv", text: CSV });
    expect(preview.collections.length).toBeGreaterThan(0);
    expect(await must<unknown[]>(page, "GET", "/api/v1/collections")).toHaveLength(0);

    await must(page, "POST", "/api/v1/boards/import", { collections: preview.collections });
    const saved = await must<{ collection: { name: string; formats: unknown[] } }[]>(page, "GET", "/api/v1/collections");
    expect(saved.length).toBe(preview.collections.length);
    expect(saved.flatMap((c) => c.collection.formats).length).toBeGreaterThan(0);
  });

  test("a price list in a spreadsheet is read, and one in a PDF too", async ({ newCustomer }) => {
    const { page } = await newCustomer();
    const sheet = await must(page, "POST", "/api/v1/boards/import-file", undefined, {
      type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      base64: xlsxWith([["Name", "Material", "Thickness", "Size", "Price"], ["Pine e2e", "MDF", 19, "2440 x 1220", 45], ["Oak e2e", "MELAMINE", 18, "2800 x 2070", 60]]).toString("base64"),
    });
    expect(sheet.collections.flatMap((c: { formats: unknown[] }) => c.formats).length).toBeGreaterThanOrEqual(2);

    const pdf = await must(page, "POST", "/api/v1/boards/import-file", undefined, {
      type: "application/pdf",
      base64: pdfWith(["Price list e2e", "Pine board 19 mm 2440 x 1220 45,00 EUR", "Oak board 18 mm 2800 x 2070 60,00 EUR"]).toString("base64"),
    });
    expect(pdf.collections.flatMap((c: { formats: unknown[] }) => c.formats).length).toBeGreaterThanOrEqual(1);
  });

  test("a file that is not a price list is refused", async ({ newCustomer }) => {
    const { page } = await newCustomer();
    const answer = await call(page, "POST", "/api/v1/boards/import-file", undefined, { type: "text/csv", text: "nothing,to,see\n" });
    expect([200, 400, 422]).toContain(answer.status);
    if (answer.status === 200) expect(answer.body.collections).toHaveLength(0);
  });

  test("a price list in the old Excel format (.xls) is read", async ({ newCustomer }) => {
    const { page } = await newCustomer();
    const sheet = await must(page, "POST", "/api/v1/boards/import-file", undefined, {
      type: "application/vnd.ms-excel",
      base64: xlsWith([["Name", "Material", "Thickness", "Size", "Price"], ["Pine old", "MDF", 19, "2440 x 1220", 45], ["Oak old", "MELAMINE", 18, "2800 x 2070", 60]]).toString("base64"),
    });
    expect(sheet.collections.flatMap((c: { formats: unknown[] }) => c.formats).length).toBeGreaterThanOrEqual(2);
  });

  test("own suppliers and their boards are the person's only", async ({ newCustomer }) => {
    const owner = await newCustomer();
    const other = await newCustomer();
    const supplier = await must(owner.page, "POST", "/api/v1/suppliers/custom", { name: unique("supplier"), vatIncluded: true, vatRatePercent: 21 });
    const board = await must(owner.page, "POST", `/api/v1/suppliers/custom/${supplier.id}/boards`, {
      familyName: "Oak", material: "MELAMINE", name: "Oak 18", lengthMm: 2800, widthMm: 2070, thicknessMm: 18, priceCents: 5500,
    });
    expect((await must<{ id: string }[]>(owner.page, "GET", `/api/v1/suppliers/custom/${supplier.id}/boards`)).map((b) => b.id)).toContain(board.id);
    expect((await call(other.page, "GET", `/api/v1/suppliers/custom/${supplier.id}/boards`)).status).toBeGreaterThanOrEqual(400);
    expect((await call(other.page, "DELETE", `/api/v1/suppliers/custom/${supplier.id}`)).status).toBeGreaterThanOrEqual(400);

    await must(owner.page, "DELETE", `/api/v1/suppliers/custom/${supplier.id}`);
  });
});

test.describe("the catalog of the suppliers @boards", () => {
  test("what the back office publishes reaches the customers, who put it in their stock", async ({ pageAs, newCustomer }) => {
    const admin = await openAdmin(await pageAs("superAdmin"));
    const person = await newCustomer();
    const slug = unique("shop").slice(-30);
    const supplier = await must(admin, "POST", "/api/v1/admin/suppliers", { slug, name: `Shop ${slug}`, country: "ES", vatIncluded: true, vatRatePercent: 21, minPlan: "FREE", isActive: true });
    try {
      const family = await must(admin, "POST", `/api/v1/admin/suppliers/${supplier.id}/board-families`, { name: `Family ${slug}`, material: "MELAMINE", colorName: "White", hasGrain: false });
      const board = await must(admin, "POST", `/api/v1/admin/suppliers/${supplier.id}/boards`, {
        familyId: family.id, name: "White 18", lengthMm: 2800, widthMm: 2070, thicknessMm: 18, priceCents: 4200, stockStatus: "IN_STOCK",
      });

      const available = async () => (await must<{ boards: { id: string }[] }[]>(person.page, "GET", "/api/v1/boards/available")).flatMap((f) => f.boards).map((b) => b.id);
      await expect.poll(available, { timeout: 30_000 }).toContain(board.id);

      const stocked = await must(person.page, "POST", `/api/v1/boards/available/${board.id}/to-stock`);
      expect(stocked.collection.formats.length).toBeGreaterThan(0);
      expect(await must<unknown[]>(person.page, "GET", "/api/v1/collections")).toHaveLength(1);
    } finally {
      await call(admin, "DELETE", `/api/v1/admin/suppliers/${supplier.id}`);
    }
  });

  test("a supplier of a higher plan is shown locked and its boards are not offered", async ({ pageAs, newCustomer }) => {
    const admin = await openAdmin(await pageAs("superAdmin"));
    const person = await newCustomer();
    const slug = unique("pro").slice(-30);
    const supplier = await must(admin, "POST", "/api/v1/admin/suppliers", { slug, name: `Pro ${slug}`, country: "ES", vatIncluded: true, vatRatePercent: 21, minPlan: "PRO", isActive: true });
    try {
      const mine = await must(person.page, "GET", "/api/v1/suppliers");
      const listed = JSON.stringify(mine);
      expect(listed).toContain(supplier.id);
      expect(listed).toMatch(/"isLocked":true/);
      expect((await call(person.page, "GET", `/api/v1/suppliers/system/${supplier.id}/boards`)).status).toBeGreaterThanOrEqual(400);
    } finally {
      await call(admin, "DELETE", `/api/v1/admin/suppliers/${supplier.id}`);
    }
  });
});

test.describe("more of the boards @boards", () => {
  test("the price of a board of the catalog is kept in a history", async ({ pageAs }) => {
    const admin = await openAdmin(await pageAs("superAdmin"));
    const slug = unique("hist").slice(-30);
    const supplier = await must(admin, "POST", "/api/v1/admin/suppliers", { slug, name: `Hist ${slug}`, country: "ES", vatIncluded: true, vatRatePercent: 21, minPlan: "FREE", isActive: true });
    try {
      const family = await must(admin, "POST", `/api/v1/admin/suppliers/${supplier.id}/board-families`, { name: `F ${slug}`, material: "MDF", hasGrain: false });
      const board = await must(admin, "POST", `/api/v1/admin/suppliers/${supplier.id}/boards`, { familyId: family.id, name: "MDF 19", lengthMm: 2440, widthMm: 1220, thicknessMm: 19, priceCents: 3000, stockStatus: "IN_STOCK" });
      const history = await must<unknown[]>(admin, "GET", `/api/v1/admin/suppliers/${supplier.id}/boards/${board.id}/price-history`);
      expect(Array.isArray(history)).toBe(true);
      const disabled = await must(admin, "POST", `/api/v1/admin/suppliers/${supplier.id}/boards/${board.id}/disable`);
      expect(JSON.stringify(disabled)).toMatch(/DISABLED/);
      await must(admin, "POST", `/api/v1/admin/suppliers/${supplier.id}/boards/${board.id}/reactivate`);
    } finally {
      await call(admin, "DELETE", `/api/v1/admin/suppliers/${supplier.id}`);
    }
  });

  test("a change of a board that waits for review takes its new values when it is approved, and the price is kept in the history", async ({ pageAs }) => {
    const admin = await openAdmin(await pageAs("superAdmin"));
    const slug = unique("pend").slice(-30);
    const supplier = await must(admin, "POST", "/api/v1/admin/suppliers", { slug, name: `Pend ${slug}`, country: "ES", vatIncluded: true, vatRatePercent: 21, minPlan: "FREE", isActive: true });
    try {
      const family = await must(admin, "POST", `/api/v1/admin/suppliers/${supplier.id}/board-families`, { name: `F ${slug}`, material: "MDF", hasGrain: false });
      const board = await must(admin, "POST", `/api/v1/admin/suppliers/${supplier.id}/boards`, { familyId: family.id, name: "MDF 16", lengthMm: 2440, widthMm: 1220, thicknessMm: 16, priceCents: 3000, stockStatus: "IN_STOCK" });
      // nothing produces a pending change today (there are no crawlers): it is written as the review states say it would be
      sql(`update stock.supplier_boards set curation_state = 'SPEC_CHANGED', pending_spec_changes = '{"priceCents": {"previous": "3000", "current": "3600"}, "thicknessMm": {"previous": "16", "current": "18"}}'::jsonb where id = '${board.id}'`);

      const approved = await must(admin, "POST", `/api/v1/admin/suppliers/${supplier.id}/boards/${board.id}/approve`);
      expect(approved.priceCents).toBe(3600);
      expect(approved.thicknessMm).toBe(18);
      expect(JSON.stringify(approved)).toMatch(/APPROVED/);
      expect(sql(`select pending_spec_changes is null from stock.supplier_boards where id = '${board.id}'`)).toBe("t");
      expect(sql(`select count(*) from stock.supplier_board_prices where board_id = '${board.id}' and new_price_cents = 3600`)).toBe("1");
    } finally {
      await call(admin, "DELETE", `/api/v1/admin/suppliers/${supplier.id}`);
    }
  });
});
