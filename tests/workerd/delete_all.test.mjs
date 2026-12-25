// delete_all() on workerd's SQLite.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { start } from "./harness.mjs";

// Before 2026-02-24 the runtime's own deleteAll() keeps the alarm; Artery's doesn't.
for (const compatibilityDate of ["2026-12-01", "2026-01-01"]) {
  let wk;
  before(async () => { wk = await start({ compatibilityDate }); });
  after(() => wk?.stop());
  const tables = (o) => o.probe("SELECT name FROM sqlite_master WHERE name = 't'");

  test(`${compatibilityDate}: delete_all erases SQL, keys and the alarm`, async () => {
    const o = wk.object("Wipe", "all"), other = wk.object("Wipe", "other");
    for (const x of [o, other]) await x.call("fill", 60_000);
    assert.deepEqual(await o.call("look"), ["v", "alarm"]);
    await o.call("clear");
    assert.deepEqual(await o.call("look"), ["none", "no alarm"]);
    assert.deepEqual(await tables(o), []);
    assert.deepEqual([await other.call("look"), (await tables(other)).length], [["v", "alarm"], 1]);
    // The object is as good as new.
    await o.call("fill", 60_000);
    assert.deepEqual(await o.call("look"), ["v", "alarm"]);
  });

  test(`${compatibilityDate}: init runs again after delete_all, before the next event`, async () => {
    const o = wk.object("Wipe", "init");
    assert.deepEqual(await o.call("note", "a"), [1, 1]);
    assert.deepEqual(await o.call("note", "b"), [2, 1]);
    await o.call("clear");
    // init's table went with the rest; it is there again, made by a second run of init.
    assert.deepEqual(await o.call("note", "c"), [1, 1]);
    assert.deepEqual(await o.call("note", "d"), [2, 1]);
  });

  test(`${compatibilityDate}: in an atomic operation it is refused, and nothing is lost`, async () => {
    const o = wk.object("Wipe", "atomic");
    await o.call("fill", 60_000);
    await assert.rejects(o.call("clear_atomic"), /^Error: WIPE\.clear_atomic is @artery\.atomic, so it can't wait/);
    assert.deepEqual(await o.call("look"), ["v", "alarm"]);
    assert.equal((await tables(o)).length, 1);
  });
}

test("where the runtime doesn't give the object's name, it is remembered again", async () => {
  const wk = await start({ sabotage: "no-id-name" });
  try {
    const o = wk.object("Wipe", "ada");
    const name = async () => (await o.probe("SELECT v FROM artery_meta"))[0].v;
    await o.call("fill", 60_000);
    assert.equal(await name(), "ada");
    await o.call("clear");
    await assert.rejects(name(), /no such table/);
    await o.call("look");
    assert.equal(await name(), "ada");
  } finally { await wk.stop(); }
});
