// @artery.atomic, rollback() and database_size() on workerd's SQLite.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { start } from "./harness.mjs";

let wk;
before(async () => { wk = await start(); });
after(() => wk?.stop());

const state = async (o) => ({
  rows: (await o.probe("SELECT x FROM t ORDER BY x")).map((r) => r.x),
  keys: (await o.probe("SELECT count(*) AS n FROM sqlite_master WHERE name = '_cf_KV'"))[0].n,
});
async function fresh(name) {
  const o = wk.object("Atomic", name);
  await o.call("setup");
  return o;
}
// What the object holds, SQL and key, as the operations see it.
const untouched = async (o) => {
  assert.deepEqual((await state(o)).rows, [1]);
  assert.deepEqual(await o.call("dry_run"), ["rows 2", "tables 0", "key v"]);
  assert.deepEqual((await state(o)).rows, [1]);
};

test("an atomic operation commits every statement", async () => {
  const o = await fresh("commit");
  assert.equal(await o.call("write", "ok"), 2);
  assert.deepEqual((await state(o)).rows, [101, 110]);
});

test("a failure undoes them all and is an ordinary answer: the instance is kept", async () => {
  const o = await fresh("fail");
  await assert.rejects(o.call("write", "fail"), { message: "asked to fail" });
  assert.equal((await o.stats()).pooled, 1);
  await untouched(o);
});

test("control: without @artery.atomic, a failure and a trap leave the writes", async () => {
  for (const [end, message] of [["fail", "asked to fail"], ["trap", "ATOMIC.loose_write trapped"]]) {
    const o = await fresh(`loose-${end}`);
    await assert.rejects(o.call("loose_write", end), { message });
    assert.deepEqual((await state(o)).rows, [101, 110]);
  }
});

test("a trap undoes them all, drops the instance, and the next call works", async () => {
  const o = await fresh("trap");
  const { pooled } = await o.stats();
  assert.equal(pooled, 1);
  await assert.rejects(o.call("write", "trap"), { message: "ATOMIC.write trapped" });
  assert.equal((await o.stats()).pooled, 0);
  assert.deepEqual((await state(o)).rows, [1]);
  assert.equal(await o.call("write", "ok"), 2);
  assert.equal((await o.stats()).pooled, 1);
  assert.deepEqual((await state(o)).rows, [101, 110]);
});

test("rollback() answers and undoes, a dropped table included", async () => {
  const o = await fresh("rollback");
  assert.deepEqual(await o.call("dry_run"), ["rows 2", "tables 0", "key v"]);
  assert.deepEqual((await state(o)).rows, [1]);
  // The mark doesn't outlive its call.
  assert.equal(await o.call("write", "ok"), 2);
  assert.deepEqual((await state(o)).rows, [101, 110]);
});

test("rollback() outside an atomic operation fails", async () => {
  const o = await fresh("loose-rollback");
  await assert.rejects(o.call("loose_rollback"), { message: "rollback() only works inside an @artery.atomic operation" });
});

test("a caught SQL error leaves the transaction usable", async () => {
  for (const [name, bad, why] of [
    ["pragma", "PRAGMA journal_mode = off", /not authorized/],
    ["missing", "SELECT _rowid_, * FROM nowhere LIMIT 0", /no such table/],
    ["syntax", "SELEC", /syntax error/],
    ["constraint", "INSERT INTO t VALUES (7), (1)", /UNIQUE constraint failed/],
  ]) {
    const o = await fresh(`caught-${name}`);
    assert.match(await o.call("catching", bad), why);
    assert.deepEqual((await state(o)).rows, [1, 2, 3]);
  }
});

test("a call that waits is refused, can't be caught, and undoes the rest", async () => {
  for (const on of ["alarm", "fetch", "object"]) {
    const o = await fresh(`wait-${on}`);
    await assert.rejects(o.call("wait", on), /^Error: ATOMIC\.wait is @artery\.atomic, so it can't wait/);
    await untouched(o);
  }
});

test("database_size grows with what is stored", async () => {
  const o = await fresh("size");
  const small = await o.call("size");
  assert.ok(small > 0);
  await o.call("grow", 50);
  assert.ok(await o.call("size") >= small + 500_000);
});

test("an @artery.atomic init runs as a transaction when the object starts", async () => {
  const kept = await fresh("init-kept");
  assert.deepEqual(await kept.probe("SELECT n FROM booted"), [{ n: 1 }]);
  // Its rollback() was allowed (so the object started) and undid what it wrote.
  const undone = await fresh("init-undo");
  assert.deepEqual(await undone.probe("SELECT name FROM sqlite_master WHERE name = 'booted'"), []);
  assert.equal(await undone.call("write", "ok"), 2);
});

test("whether an operation is atomic is asked of the module once", async () => {
  const o = await fresh("asked");
  await o.call("dry_run");
  await o.call("size");
  const asked = await o.asked();
  assert.ok(asked > 0);
  for (let i = 0; i < 3; i++) {
    await o.call("dry_run");
    await o.call("size");
  }
  assert.equal(await o.asked(), asked);
});
