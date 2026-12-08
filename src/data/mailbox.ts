import { env } from "../config/env.ts";

interface Found { messages: { ID: string }[] }

const search = async (email: string) => (await (await fetch(`${env.mailUrl}/api/v1/search?query=${encodeURIComponent(`to:${email}`)}`)).json()) as Found;

/** The messages already in the mailbox, to tell them apart from the one that is about to be sent. */
export const messagesOf = async (email: string) => new Set((await search(email)).messages.map((message) => message.ID));

/** The code of the two-step verification that reaches the mailbox after `before` was read. */
export async function signInCode(email: string, before: Set<string>): Promise<string> {
  for (const until = Date.now() + 30_000; Date.now() < until; await new Promise((done) => setTimeout(done, 500))) {
    const message = (await search(email)).messages.find((found) => !before.has(found.ID));
    if (message) {
      const text = ((await (await fetch(`${env.mailUrl}/api/v1/message/${message.ID}`)).json()) as { Text: string }).Text;
      const code = /^\s+([A-Z0-9]{4,10})\s*$/m.exec(text)?.[1];
      if (!code) throw new Error(`no code in the message to ${email}`);
      return code;
    }
  }
  throw new Error(`no sign-in code reached ${email} in 30 s`);
}

/** The text of the first message to `email` that is not in `before`, once it arrives. */
export async function newMessage(email: string, before: Set<string>): Promise<string> {
  for (const until = Date.now() + 30_000; Date.now() < until; await new Promise((done) => setTimeout(done, 500))) {
    const message = (await search(email)).messages.find((found) => !before.has(found.ID));
    if (message) return ((await (await fetch(`${env.mailUrl}/api/v1/message/${message.ID}`)).json()) as { Text: string }).Text;
  }
  throw new Error(`no message reached ${email} in 30 s`);
}

/** The first address of a link in a text of a message, which may be cut across lines by the mail format. */
export function linkIn(text: string, part: string): string {
  const link = new RegExp(String.raw`https?://\S*${part}\S*`).exec(text.replace(/=\r?\n/g, ""))?.[0];
  if (!link) throw new Error(`no link with "${part}" in the message`);
  return link;
}
