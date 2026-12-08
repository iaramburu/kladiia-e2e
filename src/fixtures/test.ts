import { test as base, expect, type BrowserContext, type Page, type TestInfo } from "@playwright/test";
import { stateFile, type AccountName } from "../config/roles.ts";
import { env } from "../config/env.ts";
import { acceptPolicies } from "../data/api.ts";
import { createUser, deleteUser } from "../data/keycloak.ts";
import { unique } from "../data/test-data.ts";
import { signIn } from "../pages/sign-in.ts";

interface Diagnostics {
  lastUrl: string;
  consoleErrors: string[];
  pageErrors: string[];
  failedResponses: string[];
}

/** Addresses without their query: it can carry authorization codes. */
const clean = (url: string) => url.split(/[?#]/)[0] ?? url;

function watch(page: Page, seen: Diagnostics) {
  page.on("framenavigated", (frame) => { if (frame === page.mainFrame()) seen.lastUrl = clean(frame.url()); });
  page.on("console", (message) => { if (message.type() === "error") seen.consoleErrors.push(message.text()); });
  page.on("pageerror", (error) => seen.pageErrors.push(error.stack ?? error.message));
  page.on("response", (response) => {
    if (response.status() >= 400) seen.failedResponses.push(`${response.status()} ${response.request().method()} ${clean(response.url())}`);
  });
}

/** What the browser complained about goes with a failed test, to the report and to the summary of the run. */
async function attach(testInfo: TestInfo, seen: Diagnostics) {
  if (testInfo.status !== testInfo.expectedStatus) {
    await testInfo.attach("diagnostics", { body: JSON.stringify(seen, null, 2), contentType: "application/json" });
  }
}

/** A person made for one test, signed in on a browser of their own. */
export interface Person {
  page: Page;
  email: string;
}

interface TestFixtures {
  /** A new customer of the app (with the policies in force accepted, unless `accept` is false). */
  newCustomer: (options?: { accept?: boolean }) => Promise<Person>;
  diagnostics: Diagnostics;
  /** A page already signed in as that account. */
  pageAs: (account: AccountName) => Promise<Page>;
}

export const test = base.extend<TestFixtures, { sessions: Map<AccountName, BrowserContext> }>({
  // One context for each account in a worker, kept for all its tests. A refresh token works once, so what the worker renewed is written back to the file of
  // the account when it ends: the next worker (another project, or the one started after a failure) would otherwise load a token already used.
  sessions: [async ({}, use) => {
    const sessions = new Map<AccountName, BrowserContext>();
    await use(sessions);
    for (const [account, context] of sessions) {
      await context.storageState({ path: stateFile(account) });
      await context.close();
    }
  }, { scope: "worker" }],

  diagnostics: [async ({ context }, use, testInfo) => {
    const seen: Diagnostics = { lastUrl: "", consoleErrors: [], pageErrors: [], failedResponses: [] };
    context.on("page", (page) => watch(page, seen));
    await use(seen);
    await attach(testInfo, seen);
  }, { auto: true }],

  newCustomer: async ({ browser, diagnostics }, use) => {
    const made: { email: string; context: BrowserContext }[] = [];
    await use(async ({ accept = true } = {}) => {
      const email = `${unique("customer")}@${env.domain}`;
      await createUser(email, ["customer"], "app");
      const context = await browser.newContext();
      made.push({ email, context });
      const page = await context.newPage();
      watch(page, diagnostics);
      await signIn(page, "app", email);
      if (accept) await acceptPolicies(page);
      return { page, email };
    });
    for (const { email, context } of made) {
      await context.close();
      await deleteUser(email);
    }
  },

  pageAs: async ({ browser, sessions, diagnostics }, use, testInfo) => {
    const pages: Page[] = [];
    await use(async (account) => {
      let context = sessions.get(account);
      if (!context) {
        context = await browser.newContext({ storageState: stateFile(account), ignoreHTTPSErrors: true, locale: "en-US" });
        sessions.set(account, context);
      }
      const page = await context.newPage();
      watch(page, diagnostics);
      pages.push(page);
      return page;
    });
    for (const page of pages) await page.close();
  },
});

export { expect };
