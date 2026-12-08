import { execFileSync } from "node:child_process";

/** Reads the databases of the throwaway environment, to check what no screen or API would show: what is left written. */
const run = (args: string[]) => execFileSync("docker", ["exec", "kladiia-e2e-postgres-1", ...args], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });

export const sql = (statement: string, database = "kladiia") => run(["psql", "-U", "kladiia", "-d", database, "-v", "ON_ERROR_STOP=1", "-tA", "-c", statement]).trim();

/** Every row of a database as text. */
export const dump = (database: string) => run(["pg_dump", "-U", "kladiia", "--data-only", "--inserts", database]);

/** The tables that have a column user_id and still hold rows of that account. */
export function tablesWithRowsOf(userId: string): string[] {
  if (!/^[0-9a-f-]{36}$/.test(userId)) throw new Error(`not an account id: ${userId}`);
  const tables = sql("select table_schema || '.' || table_name from information_schema.columns where column_name = 'user_id' and table_schema not in ('pg_catalog', 'information_schema')").split("\n");
  return tables.filter((table) => sql(`select count(*) from ${table} where user_id::text = '${userId}'`) !== "0");
}

/**
 * What keeps the identifier of an erased account on purpose: the proof of the policies it accepted (kept some years, with no name) and the list of erased
 * accounts that stops an event that arrives late from linking it again.
 */
export const KEPT_BY_DESIGN = ["account.policy_acceptances", "audit.activity_forgotten"];

export const leftBehind = (userId: string) => tablesWithRowsOf(userId).filter((table) => !KEPT_BY_DESIGN.includes(table));
