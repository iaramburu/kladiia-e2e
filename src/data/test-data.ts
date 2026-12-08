import { env } from "../config/env.ts";
import { createUser, deleteUser } from "./keycloak.ts";

let counter = 0;

/** A name that no other run or test uses. */
export const unique = (label: string) => `e2e-${env.runId}-${process.pid}-${++counter}-${label}`.toLowerCase();

/** An account of one test: made, given to it and removed afterwards, also when the test fails. */
export async function withUser(site: "app" | "admin", roles: readonly string[], use: (email: string) => Promise<void>): Promise<void> {
  const email = `${unique("user")}@e2e.test`;
  await createUser(email, roles, site);
  try {
    await use(email);
  } finally {
    await deleteUser(email);
  }
}
