import { createHmac } from "node:crypto";
import { env } from "../config/env.ts";

/** The key of the authenticator app of a test account: one for each account and run, from the secret of the environment. */
export const totpSecret = (email: string) => createHmac("sha256", env.secret).update(email).digest("hex").slice(0, 32);

/** The code of an authenticator app (RFC 6238 with the defaults of Keycloak: SHA-1, 6 digits, 30 seconds); Keycloak takes the key as text. */
export function totpCode(secret: string | Buffer, now = Date.now()): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(now / 30_000)));
  const hash = createHmac("sha1", secret).update(counter).digest();
  const offset = (hash[hash.length - 1] as number) & 0xf;
  return String((hash.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}

/** The code for the key that an authenticator app is shown while it is set up: base32 text, with or without spaces. */
export function totpCodeFromBase32(shown: string, now = Date.now()): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const bytes: number[] = [];
  let bits = 0;
  let value = 0;
  for (const letter of shown.replace(/[\s=]/g, "").toUpperCase()) {
    value = (value << 5) | alphabet.indexOf(letter);
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      bytes.push((value >> bits) & 0xff);
    }
  }
  return totpCode(Buffer.from(bytes), now);
}
