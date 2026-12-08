import { readFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { env } from "../src/config/env.ts";
import { must } from "../src/data/api.ts";
import { createBoard, designBookshelf } from "../src/data/content.ts";
import { unique } from "../src/data/test-data.ts";
import { expect, test } from "../src/fixtures/test.ts";

// The PDF, the CSV and the SVG are built by the app in the browser, so they are asked for on the screen. A customer of the free plan pays for each one.

/** A saved bookshelf on a board of the person, opened in the editor with its cutting calculated. */
async function openCutList(page: Page) {
  await createBoard(page);
  const name = unique("download").replace(/[^A-Za-z0-9_-]/g, "_");
  const piece = { ...(await designBookshelf(page)), name };
  const project = await must<{ id: string }>(page, "POST", "/api/v1/projects", { name, spec: piece });
  await page.goto(`${env.urls.app}/project/${project.id}`);
  await page.getByRole("button", { name: /^cut list$/i }).click();
  await page.getByRole("button", { name: "Calculate cut list" }).click();
  await expect(page.getByLabel(/Cutting layout, board/).first()).toBeVisible();
  return { name, parts: piece.parts.map((part: { name: string }) => part.name) as string[] };
}

async function choose(page: Page, item: string) {
  await page.getByRole("button", { name: "Export", exact: true }).click();
  await page.getByRole("menuitem", { name: new RegExp(`^${item}`) }).click();
}

/** Pays for one download on the screen and gives the file that the browser saves. */
async function buy(page: Page, item: string) {
  await choose(page, item);
  await page.getByRole("dialog").getByRole("button", { name: /and download/ }).click();
  const saved = page.waitForEvent("download");
  await page.getByRole("dialog").getByRole("button", { name: /^Pay / }).click();
  const download = await saved;
  return { fileName: download.suggestedFilename(), content: (await readFile(await download.path())).toString("latin1") };
}

const CHECKS: Record<string, (page: Page, content: string, parts: string[]) => Promise<void> | void> = {
  CSV: (_page, content, parts) => {
    const [header, ...rows] = content.split("\n\n")[0]!.split("\n");
    expect(header).toBe("sheet,part,x_mm,y_mm,width_mm,height_mm,rotated,banding_mm");
    expect(rows.length).toBeGreaterThan(3);
    for (const row of rows) {
      const [sheet, part, x, y, width, height] = row.split(",");
      expect(parts).toContain(part);
      expect([sheet, x, y, width, height].map(Number).every(Number.isFinite)).toBe(true);
      expect(Number(width)).toBeGreaterThan(0);
      expect(Number(height)).toBeGreaterThan(0);
    }
  },
  SVG: async (page, content, parts) => {
    const drawing = await page.evaluate((xml) => {
      const root = new DOMParser().parseFromString(xml, "image/svg+xml");
      return { root: root.documentElement.nodeName, broken: root.getElementsByTagName("parsererror").length, width: root.documentElement.getAttribute("width"), texts: [...root.querySelectorAll("text")].map((text) => text.textContent) };
    }, Buffer.from(content, "latin1").toString("utf8"));
    expect(drawing.root).toBe("svg");
    expect(drawing.broken).toBe(0);
    expect(drawing.width).toMatch(/mm$/);
    expect(drawing.texts.some((text) => parts.includes(text ?? ""))).toBe(true);
  },
  PDF: (_page, content, parts) => {
    expect(content.startsWith("%PDF-")).toBe(true);
    expect(content.trimEnd().endsWith("%%EOF")).toBe(true);
    expect(content).toMatch(/\/Type\s*\/Page\b/);
    expect(parts.some((part) => content.includes(part))).toBe(true);
  },
};

test.describe("downloads built in the browser @product", () => {
  for (const [item, check] of Object.entries(CHECKS)) {
    test(`the ${item} is paid for, holds the cutting and serves once`, async ({ newCustomer }) => {
      test.setTimeout(120_000);
      const { page } = await newCustomer();
      const { name, parts } = await openCutList(page);

      const file = await buy(page, item);
      expect(file.fileName).toBe(`${name}.${item.toLowerCase()}`);
      await check(page, file.content, parts);

      // the paid download is used up: the next one is asked for again
      await choose(page, item);
      await expect(page.getByRole("dialog").getByRole("button", { name: /and download/ })).toBeVisible();
    });
  }
});
