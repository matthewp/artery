// R2 custom metadata on Miniflare's R2.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { start } from "./harness.mjs";

let wk;
before(async () => { wk = await start(); });
after(() => wk?.stop());

test("put_with's custom metadata comes back from put, get, head and list", async () => {
  const o = wk.object("Bucket", "b");
  const info = ["kept", "text/plain", "album=", "taken-by=Zoë"];
  assert.deepEqual(await o.call("put_with", "kept", "hello", ["taken-by", "Zoë", "album", ""]), info);
  assert.deepEqual(await o.call("look", "kept"), [["hello"], info, info, info]);
});

test("a put without metadata leaves none", async () => {
  const o = wk.object("Bucket", "b");
  await o.call("put_with", "plain", "one", ["a", "b"]);
  const info = ["plain", "text/plain"];
  assert.deepEqual(await o.call("put", "plain", "two"), info);
  assert.deepEqual(await o.call("look", "plain"), [["two"], info, info, info]);
});
