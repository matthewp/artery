// The Images binding on Miniflare's local version of it.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { crc32, deflateSync } from "node:zlib";
import { start } from "./harness.mjs";

let wk;
before(async () => { wk = await start(); });
after(() => wk?.stop());

// A red PNG of w by h.
function png(w, h) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head.set([8, 2], 8);
  const row = Buffer.concat([Buffer.from([0]), ...Array(w).fill(Buffer.from([255, 0, 0]))]);
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", head), chunk("IDAT", deflateSync(Buffer.concat(Array(h).fill(row)))), chunk("IEND", Buffer.alloc(0))]);
}
const pngSize = (b) => [b.readUInt32BE(16), b.readUInt32BE(20)];
const make = async (...args) => Buffer.from(await wk.object("Picture", "p").call("make", ...args));

test("an image is scaled to the width asked for, and encoded as asked", async () => {
  const from = png(8, 4);
  const small = await make([...from], 4, "image/png");
  assert.equal(small.toString("latin1", 1, 4), "PNG");
  assert.deepEqual(pngSize(small), [4, 2]);
  const webp = await make([...from], 4, "image/webp");
  assert.equal(webp.toString("latin1", 8, 12), "WEBP");
});

test("without a width or height it keeps its size", async () => {
  assert.deepEqual(pngSize(await make([...png(8, 4)], 0, "image/png")), [8, 4]);
});

test("bytes that are no image fail as a BindingError", async () => {
  await assert.rejects(make([1, 2, 3], 4, "image/png"), (e) => e.message.length > 0 && !/trapped/.test(e.message));
});
