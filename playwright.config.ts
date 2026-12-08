import { defineConfig, devices } from "@playwright/test";
import { env } from "./src/config/env.ts";

const CI = !!process.env.CI;

export default defineConfig({
  testDir: "tests",
  outputDir: "test-results/artifacts",
  // one at a time: the tests share the sessions and the mailbox of one small environment
  workers: 1,
  forbidOnly: CI,
  retries: CI ? 1 : 0,
  timeout: env.testTimeout,
  expect: { timeout: env.expectTimeout },
  reporter: [["list"], ["html", { open: "never" }], ["json", { outputFile: "test-results/results.json" }]],
  use: {
    ...devices["Desktop Chrome"],
    locale: "en-US",
    ignoreHTTPSErrors: true,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: "retain-on-failure",
    // the names of the environment only exist for this browser: every one of them is this machine
    launchOptions: { args: [`--host-resolver-rules=MAP ${env.domain} 127.0.0.1:${env.httpsPort}, MAP *.${env.domain} 127.0.0.1:${env.httpsPort}`] },
  },
  projects: [
    { name: "setup", testMatch: /auth\.setup\.ts/ },
    { name: "chromium", testMatch: /.*\.spec\.ts/, dependencies: ["setup"] },
    // what changes the whole environment (publishing a policy) goes after everything else
    { name: "global", testMatch: /.*\.global\.ts/, dependencies: ["chromium"] },
  ],
});
