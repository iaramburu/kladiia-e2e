import { expect, test } from "../src/fixtures/test.ts";

test.describe("public web @web", () => {
  test("the landing page loads with no errors in the console", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const answer = await page.goto("https://e2e.test/");
    expect(answer?.status()).toBe(200);
    await expect(page.locator("h1").first()).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("the prices shown are the ones of the catalog", async ({ page }) => {
    await page.goto("https://e2e.test/");
    const catalog = await page.evaluate(async () => (await (await fetch("https://api.e2e.test/api/v1/plans")).json()) as { plans: { code: string; monthlyPriceCents: number }[] });
    const pro = catalog.plans.find((plan) => plan.code === "PRO")!.monthlyPriceCents / 100;
    const text = await page.locator("body").innerText();
    expect(text.replace(/\s/g, "")).toMatch(new RegExp(`${String(pro).replace(".", "[.,]")}`));
  });

  test("the links to the app follow the environment, never the production address", async ({ page }) => {
    await page.goto("https://e2e.test/");
    const hrefs = await page.locator("a[href]").evaluateAll((links) => links.map((link) => (link as HTMLAnchorElement).href));
    expect(hrefs.some((href) => href.startsWith("https://app.e2e.test"))).toBe(true);
    expect(hrefs.filter((href) => /kladiia\.com/.test(href))).toEqual([]);
  });

  test("the legal pages are public", async ({ page }) => {
    for (const path of ["terms", "privacy", "cookies", "refunds"]) {
      const answer = await page.goto(`https://e2e.test/${path}`);
      expect(answer?.status(), path).toBe(200);
      await expect(page.locator("main")).not.toBeEmpty();
    }
  });
});

test.describe("more of the public web @web", () => {
  test("the web is shown in the language of the device", async ({ browser }) => {
    const context = await browser.newContext({ ignoreHTTPSErrors: true, locale: "es-ES" });
    const page = await context.newPage();
    try {
      await page.goto("https://e2e.test/");
      expect(await page.locator("html").getAttribute("lang")).toBe("es");
    } finally {
      await context.close();
    }
  });

  test("the web sets no cookie and keeps nothing in the browser", async ({ browser }) => {
    const context = await browser.newContext({ ignoreHTTPSErrors: true });
    const page = await context.newPage();
    try {
      await page.goto("https://e2e.test/");
      await page.waitForLoadState("networkidle");
      expect(await context.cookies()).toEqual([]);
      expect(await page.evaluate(() => Object.keys(localStorage).length + Object.keys(sessionStorage).length)).toBe(0);
    } finally {
      await context.close();
    }
  });
});

test.describe("languages of the web @web", () => {
  const languages = ["en", "es", "fr", "de"] as const;

  test("the four languages are served, each in the language of the device, with its own texts", async ({ browser }) => {
    const headings = new Set<string>();
    for (const language of languages) {
      const context = await browser.newContext({ ignoreHTTPSErrors: true, locale: language });
      try {
        const page = await context.newPage();
        await page.goto("https://e2e.test/");
        await expect(page.locator("html")).toHaveAttribute("lang", language);
        headings.add((await page.locator("h1").first().innerText()).trim());
      } finally {
        await context.close();
      }
    }
    expect(headings.size).toBe(4);
  });

  test("a language that is not offered falls back to English", async ({ browser }) => {
    const context = await browser.newContext({ ignoreHTTPSErrors: true, locale: "ja-JP" });
    try {
      const page = await context.newPage();
      await page.goto("https://e2e.test/");
      await expect(page.locator("html")).toHaveAttribute("lang", "en");
    } finally {
      await context.close();
    }
  });
});
