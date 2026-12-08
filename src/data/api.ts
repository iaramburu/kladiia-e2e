import { expect, type Page } from "@playwright/test";
import { env } from "../config/env.ts";
import { accessToken } from "../pages/sign-in.ts";

export interface Answer<T> {
  status: number;
  body: T;
}

/** Calls the API as the person signed in on this page does. `raw` is sent as it is, with its content type; anything else goes as JSON. */
export async function call<T = any>(page: Page, method: string, path: string, body?: unknown, raw?: { type: string; base64?: string; text?: string }): Promise<Answer<T>> {
  await expect.poll(() => accessToken(page)).not.toBeNull();
  return page.evaluate(async ({ url, verb, bearer, json, plain }) => {
    const headers: Record<string, string> = { authorization: `Bearer ${bearer}` };
    let payload: BodyInit | undefined = json;
    if (json !== undefined) headers["content-type"] = "application/json";
    if (plain) {
      headers["content-type"] = plain.type;
      payload = plain.base64 === undefined ? plain.text : Uint8Array.from(atob(plain.base64), (c) => c.charCodeAt(0));
    }
    const response = await fetch(url, { method: verb, headers, body: payload });
    const text = await response.text();
    const isJson = (response.headers.get("content-type") ?? "").includes("json");
    return { status: response.status, body: isJson && text ? JSON.parse(text) : text };
  }, { url: env.urls.api + path, verb: method, bearer: await accessToken(page), json: body === undefined ? undefined : JSON.stringify(body), plain: raw }) as Promise<Answer<T>>;
}

/** The same, for a call that a test needs to succeed before it can check what it is about. */
export async function must<T = any>(page: Page, method: string, path: string, body?: unknown, raw?: Parameters<typeof call>[4]): Promise<T> {
  const answer = await call<T>(page, method, path, body, raw);
  expect(answer.status, `${method} ${path}: ${JSON.stringify(answer.body)}`).toBeLessThan(300);
  return answer.body;
}

/** A page of the back office that is ready to call the API. */
export async function openAdmin(page: Page): Promise<Page> {
  await page.goto(env.urls.admin);
  await expect.poll(() => accessToken(page)).not.toBeNull();
  return page;
}

/** Accepts whatever legal policy is in force and not yet accepted, so that a test that is not about them is not stopped by them. */
export async function acceptPolicies(page: Page): Promise<void> {
  const pending = (await must(page, "GET", "/api/v1/me")).pendingPolicies ?? [];
  if (pending.length) await must(page, "POST", "/api/v1/me/policies/acceptances", { policies: pending });
}
