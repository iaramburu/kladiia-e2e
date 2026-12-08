import { writeFileSync } from "node:fs";

const APP = "env/.clock/offset";
const DATABASE = "env/.clock/faketime";
const DAY = 86_400;

/**
 * Puts the clock of the backend this many days ahead of the machine's (0: back to the time it is). The backend reads the file at every call. With `database` the
 * clock of PostgreSQL moves too (libfaketime), which is what the purges and the triggers of the database look at.
 */
export function setDaysAhead(days: number, database = false): void {
  const seconds = Math.round(days * DAY);
  writeFileSync(APP, String(seconds));
  writeFileSync(DATABASE, `+${database ? seconds : 0}`);
}

/** Runs `use` with the clock ahead, and puts it back afterwards, also when it fails: no other test should live in another time. */
export async function withDaysAhead<T>(days: number, use: () => Promise<T>, database = false): Promise<T> {
  setDaysAhead(days, database);
  try {
    return await use();
  } finally {
    setDaysAhead(0);
  }
}
