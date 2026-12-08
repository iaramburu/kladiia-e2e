import type { Page } from "@playwright/test";
import { must } from "./api.ts";
import { unique } from "./test-data.ts";

/** A PNG of one pixel. */
const PIXEL = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhWmMIQAAAABJRU5ErkJggg==";

export const spec = (name: string) => ({
  name, widthMm: 600, depthMm: 300, heightMm: 18,
  parts: [{ name: "Top", dx: 600, dy: 300, dz: 18, x: 0, y: 0, z: 0 }],
});

export const collection = (name: string, textureUrl?: string) => ({
  name, material: "MDF", hasGrain: false, textureUrl,
  formats: [{ thicknessMm: 18, sheetWidthMm: 2440, sheetHeightMm: 1220, kerfMm: 3, costPerSheet: 40, quantity: 2, remnant: false }],
});

export interface Content {
  projectId: string;
  projectName: string;
  collectionId: string;
  collectionName: string;
}

/** An image of the person, for a collection of boards; the answer is its address. */
export const uploadTexture = async (page: Page) =>
  (await must<{ url: string }>(page, "POST", "/api/v1/textures", undefined, { type: "image/png", base64: PIXEL })).url;

/** What a customer keeps: a collection of boards and a project. */
export async function createContent(page: Page): Promise<Content> {
  const projectName = unique("project");
  const collectionName = unique("boards");
  const boards = await must<{ id: string }>(page, "POST", "/api/v1/collections", collection(collectionName));
  const project = await must<{ id: string }>(page, "POST", "/api/v1/projects", { name: projectName, spec: spec(projectName) });
  return { projectId: project.id, projectName, collectionId: boards.id, collectionName };
}

/** The collection that a cutting is made on: one sheet size, with enough sheets. Its first format is the board. */
export async function createBoard(page: Page, name = unique("board")): Promise<{ collectionId: string; boardId: string }> {
  const view = await must<{ id: string; collection: { formats: { id: string }[] } }>(page, "POST", "/api/v1/collections", collection(name));
  return { collectionId: view.id, boardId: view.collection.formats[0]!.id };
}

/** A bookshelf from the template (no AI provider is set, so the template answers and no credit is charged). */
export async function designBookshelf(page: Page): Promise<any> {
  const answer = await must(page, "POST", "/api/v1/design", { prompt: "a small bookshelf", widthMm: 800, depthMm: 300, heightMm: 1800, thicknessMm: 18, expectedCredits: 3 });
  return answer.spec;
}
