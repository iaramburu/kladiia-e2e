import { env } from "../config/env.ts";
import { totpSecret } from "./totp.ts";

/** The accounts of the tests, made and removed through the administration of the throwaway Keycloak (published on 127.0.0.1 only). */
async function token(): Promise<string> {
  const response = await fetch(`${env.keycloakUrl}/realms/master/protocol/openid-connect/token`, {
    method: "POST",
    body: new URLSearchParams({ grant_type: "password", client_id: "admin-cli", username: "e2e-admin", password: env.secret }),
  });
  if (!response.ok) throw new Error(`Keycloak administrator: ${response.status}`);
  return ((await response.json()) as { access_token: string }).access_token;
}

async function admin(method: string, path: string, body?: unknown): Promise<Response> {
  const response = await fetch(`${env.keycloakUrl}/admin/realms/kladiia${path}`, {
    method,
    headers: { authorization: `Bearer ${await token()}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`Keycloak ${method} ${path}: ${response.status} ${await response.text()}`);
  return response;
}

const find = async (email: string) => ((await (await admin("GET", `/users?exact=true&email=${encodeURIComponent(email)}`)).json()) as { id: string }[])[0]?.id;

export async function deleteUser(email: string): Promise<void> {
  const id = await find(email);
  if (id) await admin("DELETE", `/users/${id}`);
}

/**
 * A verified account with exactly these roles; an older one of the same e-mail is replaced. The roles exist once the API has started. Its second factor is
 * the one Kladiia asks of it: whoever signs in to the back office needs an authenticator app, a customer gets the code by e-mail.
 */
export async function createUser(email: string, roles: readonly string[], site: "app" | "admin"): Promise<void> {
  await deleteUser(email);
  await admin("POST", "/users", {
    username: email, email, firstName: "E2E", lastName: "Test", enabled: true, emailVerified: true,
    // the second factor is chosen already: a new account would otherwise be asked to choose one first
    attributes: { mfa_method: [site === "admin" ? "totp" : "email"] },
    credentials: [
      { type: "password", value: env.secret, temporary: false },
      ...(site === "admin" ? [{
        type: "otp", userLabel: "e2e",
        secretData: JSON.stringify({ value: totpSecret(email) }),
        credentialData: JSON.stringify({ subType: "totp", digits: 6, period: 30, algorithm: "HmacSHA1", counter: 0 }),
      }] : []),
    ],
  });
  const mappings = `/users/${await find(email)}/role-mappings/realm`;
  // a new account comes with the default role of the realm, which holds "customer"
  const given = (await (await admin("GET", mappings)).json()) as unknown[];
  if (given.length) await admin("DELETE", mappings, given);
  const wanted = await Promise.all(roles.map(async (role) => (await admin("GET", `/roles/${role}`)).json()));
  if (wanted.length) await admin("POST", mappings, wanted);
}

/** Changes settings of the realm (the lifetimes of the sessions and tokens) and gives back what puts them as they were. */
export async function changeRealm(changes: Record<string, number>): Promise<() => Promise<void>> {
  const realm = (await (await admin("GET", "")).json()) as Record<string, number>;
  const before = Object.fromEntries(Object.keys(changes).map((key) => [key, realm[key]]));
  await admin("PUT", "", changes);
  return async () => { await admin("PUT", "", before); };
}
