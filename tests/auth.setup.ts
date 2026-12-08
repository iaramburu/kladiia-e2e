import { test as setup } from "@playwright/test";
import { ACCOUNTS, emailOf, stateFile, type AccountName } from "../src/config/roles.ts";
import { createUser } from "../src/data/keycloak.ts";
import { signIn } from "../src/pages/sign-in.ts";

// Each account is created and signs in once; the tests reuse its session.
for (const name of Object.keys(ACCOUNTS) as AccountName[]) {
  setup(`sign in as ${name}`, async ({ page }) => {
    await createUser(emailOf(name), ACCOUNTS[name].roles, ACCOUNTS[name].site);
    await signIn(page, ACCOUNTS[name].site, emailOf(name));
    await page.context().storageState({ path: stateFile(name) });
  });
}
