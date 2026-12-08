import { crc32 } from "node:zlib";
import { env } from "../src/config/env.ts";
import { must } from "../src/data/api.ts";
import { expect, test } from "../src/fixtures/test.ts";

// What reaches the AI provider (the stand-in keeps the last images it got) carries no place, no time and no camera.

const MARK = "e2e-secret-place-and-camera";
const received = async () => ((await (await fetch(`${env.aiUrl}/_stats`)).json()) as { images: { mediaType: string; data: string }[] }).images;

/** A real picture made by the browser, with a block of metadata added as a camera writes it. */
function withMetadata(type: "image/jpeg" | "image/png", picture: Buffer): Buffer {
  if (type === "image/jpeg") {
    const payload = Buffer.from(`Exif\0\0${MARK}`, "latin1");
    const length = Buffer.alloc(2);
    length.writeUInt16BE(payload.length + 2);
    return Buffer.concat([picture.subarray(0, 2), Buffer.from([0xff, 0xe1]), length, payload, picture.subarray(2)]);
  }
  const chunk = Buffer.from(`tEXtComment\0${MARK}`, "latin1");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(chunk.length - 4);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(chunk));
  const end = picture.length - 12; // before IEND
  return Buffer.concat([picture.subarray(0, end), length, chunk, crc, picture.subarray(end)]);
}

test.describe("images sent to the model @ai", () => {
  for (const type of ["image/jpeg", "image/png"] as const) {
    test(`a ${type.slice(6).toUpperCase()} reaches the model without its metadata`, async ({ newCustomer }) => {
      const { page } = await newCustomer();
      await must(page, "POST", "/api/v1/billing/subscription", { plan: "PRO", billingPeriod: "MONTHLY", payment: { outcome: "SUCCESS" } });
      const drawn = await page.evaluate((mime) => {
        const canvas = Object.assign(document.createElement("canvas"), { width: 16, height: 16 });
        canvas.getContext("2d")!.fillRect(2, 2, 12, 12);
        return canvas.toDataURL(mime).split(",")[1]!;
      }, type);
      const sent = withMetadata(type, Buffer.from(drawn, "base64"));
      expect(sent.includes(MARK)).toBe(true);

      const answer = await must(page, "POST", "/api/v1/design/analyze-image?expectedCredits=1", undefined, { type, base64: sent.toString("base64") });
      expect(answer.description).toBeTruthy();

      const got = (await received()).at(-1)!;
      expect(got.mediaType).toBe(type);
      const bytes = Buffer.from(got.data, "base64");
      expect(bytes.length).toBeGreaterThan(0);
      expect(bytes.includes(MARK)).toBe(false);
    });
  }
});
