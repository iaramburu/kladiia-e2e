import { env } from "../src/config/env.ts";
import { call, must } from "../src/data/api.ts";
import { sql } from "../src/data/database.ts";
import { expect, test } from "../src/fixtures/test.ts";

// The AI provider of the environment is a stand-in (env/fakeai) with canned answers: the flows that use a model run for real, with no key and no cost.

const stats = async () => (await (await fetch(`${env.aiUrl}/_stats`)).json()) as { requests: number; last: { model: string } | null };
const BRIEF = { prompt: "a small bookshelf", widthMm: 800, depthMm: 300, heightMm: 1800, thicknessMm: 18 };

test.describe("the models, with a stand-in provider @ai", () => {
  test("a piece designed with the model is charged by its action and the use is recorded with its tokens", async ({ newCustomer }) => {
    const { page } = await newCustomer();
    await must(page, "POST", "/api/v1/billing/subscription", { plan: "PRO", billingPeriod: "MONTHLY", payment: { outcome: "SUCCESS" } });
    const id = (await must(page, "GET", "/api/v1/me")).id as string;
    const before = (await stats()).requests;
    const used = (await must(page, "GET", "/api/v1/me")).credits.usedThisMonth as number;

    const answer = await must(page, "POST", "/api/v1/design", { ...BRIEF, expectedCredits: 3 });
    // a new piece asks what the person has to decide before the model builds it: the request is the action that was charged
    expect(answer.spec !== null || answer.questions.length > 0).toBe(true);

    expect((await stats()).requests, "the model was asked").toBeGreaterThan(before);
    expect(Number(sql(`select count(*) from account.ai_usage where user_id = '${id}' and input_tokens > 0`))).toBeGreaterThan(0);
    expect((await must(page, "GET", "/api/v1/me")).credits.usedThisMonth).toBe(used + 3);
  });

  test("the chat that guides the creation answers with what the model settled", async ({ newCustomer }) => {
    const { page } = await newCustomer();
    await must(page, "POST", "/api/v1/billing/subscription", { plan: "PRO", billingPeriod: "MONTHLY", payment: { outcome: "SUCCESS" } });
    const turn = await must(page, "POST", "/api/v1/design/converse", { mode: "CREATE", expectedCredits: 0, messages: [{ role: "USER", text: "I want a small bookshelf" }] });
    expect(typeof turn.reply).toBe("string");
    expect(turn.reply.length).toBeGreaterThan(0);
  });

  test("a person with no AI credits gets the template, and the model is not asked", async ({ newCustomer }) => {
    const { page } = await newCustomer();
    const before = (await stats()).requests;
    const answer = await must(page, "POST", "/api/v1/design", { ...BRIEF, expectedCredits: 3 });
    expect(answer.source).toBe("TEMPLATE");
    expect((await stats()).requests).toBe(before);
  });

  test("a message that is too long is refused before the model, with no charge", async ({ newCustomer }) => {
    const { page } = await newCustomer();
    await must(page, "POST", "/api/v1/billing/subscription", { plan: "PRO", billingPeriod: "MONTHLY", payment: { outcome: "SUCCESS" } });
    const before = (await stats()).requests;
    const used = (await must(page, "GET", "/api/v1/me")).credits.usedThisMonth as number;
    const answer = await call(page, "POST", "/api/v1/design/converse", { mode: "CREATE", expectedCredits: 0, messages: [{ role: "USER", text: "x".repeat(5000) }] });
    expect(answer.status).toBeLessThan(500);
    expect((await stats()).requests).toBe(before);
    expect((await must(page, "GET", "/api/v1/me")).credits.usedThisMonth).toBe(used);
  });
});

test.describe("the credits asked for many times at once @ai", () => {
  test("credits for one generation pay for one, however many are asked at once", async ({ newCustomer }) => {
    const { page } = await newCustomer();
    await must(page, "POST", "/api/v1/billing/subscription", { plan: "PRO", billingPeriod: "MONTHLY", payment: { outcome: "SUCCESS" } });
    const { id, credits } = await must(page, "GET", "/api/v1/me");
    sql(`insert into account.ai_usage (user_id, input_tokens, output_tokens, credits, action) values ('${id}', 1, 1, ${credits.monthly - 3}, 'CREATE')`);

    const answers = await Promise.all(Array.from({ length: 5 }, () => call(page, "POST", "/api/v1/design", { ...BRIEF, expectedCredits: 3 })));

    expect(answers.filter((answer) => answer.status >= 500).length, answers.map((answer) => answer.status).join(", ")).toBe(0);
    expect((await must(page, "GET", "/api/v1/me")).credits.usedThisMonth).toBe(credits.monthly);
    expect(Number(sql(`select count(*) from account.ai_usage where user_id = '${id}' and credits > 0`)), "the one inserted and one generation").toBe(2);
  });
});
