/** The accounts the tests sign in with. `roles` are the realm roles of Keycloak they get (an empty list: an account with no permission at all). */
export const ACCOUNTS = {
  customer: { site: "app", roles: ["customer"] },
  superAdmin: { site: "admin", roles: ["admin_super"] },
  support: { site: "admin", roles: ["admin_support"] },
  auditor: { site: "admin", roles: ["admin_auditor"] },
  noAccess: { site: "admin", roles: [] },
} as const satisfies Record<string, { site: "app" | "admin"; roles: readonly string[] }>;

export type AccountName = keyof typeof ACCOUNTS;

export const emailOf = (name: AccountName) => `e2e-${name.toLowerCase()}@e2e.test`;
export const stateFile = (name: AccountName) => `.auth/${name}.json`;

/** The back office: each section, the API it reads, and who may see it. Mirrors RoleCatalog.java and the routes of the admin: change them together. */
export const SECTIONS: { path: string; api: string; allowed: AccountName[] }[] = [
  { path: "/iam/users", api: "/api/v1/admin/users", allowed: ["superAdmin", "support", "auditor"] },
  { path: "/iam/roles", api: "/api/v1/admin/iam/roles", allowed: ["superAdmin", "auditor"] },
  { path: "/pricing/plans", api: "/api/v1/admin/plans", allowed: ["superAdmin", "auditor"] },
  { path: "/ai/guardrails", api: "/api/v1/admin/ai/guardrails", allowed: ["superAdmin", "auditor"] },
  { path: "/audit", api: "/api/v1/admin/audit", allowed: ["superAdmin", "auditor"] },
  { path: "/catalog/suppliers", api: "/api/v1/admin/suppliers", allowed: ["superAdmin"] },
  { path: "/maintenance", api: "/api/v1/admin/maintenance", allowed: ["superAdmin"] },
];
