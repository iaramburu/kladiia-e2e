import type { Page } from "@playwright/test";
import { must } from "./api.ts";

export interface Version {
  id: string;
  type: string;
  version: number;
  status: string;
}

export const termsVersions = async (admin: Page) =>
  (await must<Version[]>(admin, "GET", "/api/v1/admin/policies")).filter((v) => v.type === "TERMS").sort((a, b) => b.version - a.version);

/** The draft of the terms of use that is waiting, or a new copy of the last version. */
export async function draftTerms(admin: Page): Promise<Version> {
  const terms = await termsVersions(admin);
  return terms.find((v) => v.status === "DRAFT") ?? must<Version>(admin, "POST", "/api/v1/admin/policies", { type: "TERMS", copyFromVersion: terms[0]!.version, notes: "e2e" });
}

export async function publishTerms(admin: Page): Promise<number> {
  const draft = await draftTerms(admin);
  return (await must<Version>(admin, "POST", `/api/v1/admin/policies/${draft.id}/publish`)).version;
}
