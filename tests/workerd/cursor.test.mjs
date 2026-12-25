// SQL cursors on workerd's SQLite.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { start } from "./harness.mjs";

let wk;
before(async () => { wk = await start(); });
after(() => wk?.stop());

const FOREVER = "WITH RECURSIVE c(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM c) SELECT n FROM c";
const RETURNING = "INSERT INTO t VALUES (10), (11), (12) RETURNING x";

async function fresh(name) {
  const o = wk.object("Cursor", name);
  await o.call("run", "CREATE TABLE t (x)");
  await o.call("run", "INSERT INTO t VALUES (1), (2), (3), (4), (5)");
  return o;
}
const rows = async (o) => (await o.probe("SELECT x FROM t ORDER BY x")).map((r) => r.x);

test("max_rows: exact pages, exact done, exact counts", async () => {
  const o = await fresh("rows");
  const w = await o.call("walk", "SELECT x, x * 2 AS x FROM t ORDER BY rowid", 2, 1000, 9);
  assert.deepEqual(w.columns, ["x", "x"]);
  assert.deepEqual(w.pages, [
    { rows: ["int 1, int 2", "int 2, int 4"], done: false, truncated: false, next_row_bytes: 0 },
    { rows: ["int 3, int 6", "int 4, int 8"], done: false, truncated: false, next_row_bytes: 0 },
    { rows: ["int 5, int 10"], done: true, truncated: false, next_row_bytes: 0 },
  ]);
  assert.deepEqual([w.read, w.written], [5, 0]);
  // A last page that is exactly full is still done.
  assert.deepEqual((await o.call("walk", "SELECT x FROM t", 5, 1000, 9)).pages.map((p) => p.done), [true]);
});

test("a result with no end is read only as far as asked", async () => {
  const o = await fresh("forever");
  const w = await o.call("walk", FOREVER, 3, 1000, 2);
  assert.deepEqual(w.pages.map((p) => p.rows), [["int 1", "int 2", "int 3"], ["int 4", "int 5", "int 6"]]);
  // Beyond the page of 1: the row the shim looks ahead, and the one workerd does.
  assert.equal((await o.call("walk", "SELECT x FROM t", 1, 1000, 1)).read, 3);
});

test("max_bytes: a row that doesn't fit waits, and says its size", async () => {
  const o = await fresh("bytes");
  const sql = "SELECT 'aaaaa' AS s UNION ALL SELECT 'éé' UNION ALL SELECT 'cccccccccc'"; // 10, 9 and 15 bytes
  assert.deepEqual((await o.call("walk", sql, 99, 19, 9)).pages, [
    { rows: ["text aaaaa", "text éé"], done: false, truncated: true, next_row_bytes: 15 },
    { rows: ["text cccccccccc"], done: true, truncated: false, next_row_bytes: 0 },
  ]);
  // Too big by itself: no row and no progress, rather than a page over the cap.
  const stuck = { rows: [], done: false, truncated: true, next_row_bytes: 1_000_005 };
  assert.deepEqual((await o.call("walk", "SELECT zeroblob(1000000)", 99, 1000, 2)).pages, [stuck, stuck]);
  assert.deepEqual((await o.call("walk", "SELECT zeroblob(1000000)", 99, 1_000_005, 2)).pages[0].rows, ["blob 1000000"]);
});

test("the module's memory stays small over a result far bigger than its pool allows", async () => {
  const o = await fresh("memory");
  // 40 MB, in pages of at most 64 KB.
  const sql = "WITH RECURSIVE c(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM c WHERE n < 4000) SELECT zeroblob(10000) FROM c";
  const w = await o.call("walk", sql, 1000, 65536, 100000);
  assert.equal(w.pages.reduce((n, p) => n + p.rows.length, 0), 4000);
  const { memory } = await o.stats();
  assert.ok(memory.length === 1 && memory[0] <= 4 * 1024 * 1024, `memory ${memory}`);
});

test("values arrive as they are", async () => {
  const o = await fresh("values");
  const w = await o.call("walk", "SELECT NULL, -7, 1.5, 9e999, -9e999, 1e300, 9007199254740991, 9007199254740993, 'é', x'00ff', ''", 1, 1000, 1);
  const got = w.pages[0].rows[0].split(", ");
  assert.deepEqual(got.slice(0, 5), ["null", "int -7", "real 1.5", "real inf", "real -inf"]);
  assert.equal(Number(got[5].replace(/^real /, "")), 1e300);
  assert.equal(got[6], "int 9007199254740991");
  // Rounded by the runtime: a real, not an int that looks exact.
  assert.equal(Number(got[7].replace(/^real /, "")), 9007199254740992);
  assert.deepEqual(got.slice(8), ["text é", "blob 2", "text "]);
  await o.call("run", "CREATE TABLE blobs (b BLOB)");
  const bytes = Array.from({ length: 256 }, (_, i) => i);
  assert.deepEqual(await o.call("blob", bytes), bytes);
  assert.equal((await o.probe("SELECT hex(b) AS h FROM blobs"))[0].h, Buffer.from(bytes).toString("hex").toUpperCase());
});

test("a page's rows map onto structs", async () => {
  const o = await fresh("structs");
  await o.call("run", "CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT, tag TEXT)");
  await o.call("run", "INSERT INTO notes VALUES (1, 'hi', NULL), (2, 'é', 'x'), (3, '', 'y')");
  assert.deepEqual(await o.call("notes", "SELECT id, body, tag FROM notes ORDER BY id", 2), {
    pages: 2,
    notes: [{ id: 1, body: "hi", tag: null }, { id: 2, body: "é", tag: "x" }, { id: 3, body: "", tag: "y" }],
  });
  await assert.rejects(o.call("notes", "SELECT id, body FROM notes", 2), /no column `tag`/);
  await assert.rejects(o.call("notes", "SELECT body AS id, body, tag FROM notes", 2), /column `id` is text/);
});

test("column names without rows, and rows_written", async () => {
  const o = await fresh("columns");
  assert.deepEqual((await o.call("walk", "SELECT _rowid_, x AS y FROM t LIMIT 0", 1, 1, 9)).columns, ["rowid", "y"]);
  const w = await o.call("walk", RETURNING, 2, 1000, 1);
  assert.deepEqual([w.columns, w.pages[0].rows, w.pages[0].done, w.written], [["x"], ["int 10", "int 11"], false, 3]);
  // Closed with a row unread: all three are in, and the object goes on.
  assert.deepEqual(await rows(o), [1, 2, 3, 4, 5, 10, 11, 12]);
});

test("a closed cursor lets its table be dropped; an open one doesn't", async () => {
  const o = await fresh("drop");
  await assert.rejects(o.call("drop_under", false), /table is locked/);
  assert.deepEqual(await rows(o), [1, 2, 3, 4, 5]);
  await o.call("drop_under", true);
  await assert.rejects(rows(o), /no such table/);
});

test("cursors left open end with their call, however it ends", async () => {
  for (const op of ["leak", "leak_atomic"]) for (const end of ["ok", "fail", "trap"]) {
    const o = await fresh(`${op}-${end}`);
    const wrote = op === "leak" || end === "ok";
    const kept = wrote ? [1, 2, 3, 4, 5, 10, 11, 12] : [1, 2, 3, 4, 5];
    const run = (sql) => (end === "ok" ? o.call(op, sql, end) : assert.rejects(o.call(op, sql, end), end === "fail" ? /asked to fail/ : /trapped/));
    // A write with rows unread would keep the transaction from committing.
    await run(RETURNING);
    assert.deepEqual(await rows(o), kept, `${op} ${end}`);
    // A read would keep the table from being dropped.
    await run("SELECT x FROM t");
    await o.call("run", "DROP TABLE t");
  }
});

test("a read goes on across a wait; an unfinished write is refused one", async () => {
  const o = await fresh("across");
  assert.equal(await o.call("across", "SELECT x FROM t"), 5);
  await assert.rejects(o.call("across", RETURNING), /must be closed before a call that waits/);
  assert.deepEqual(await rows(o), [1, 2, 3, 4, 5, 10, 11, 12]);
});

test("a cursor kept from an earlier call finds nothing", async () => {
  const o = await fresh("stale");
  const id = await o.call("leak", "SELECT x FROM t", "ok");
  assert.ok(id > 0);
  await assert.rejects(o.call("stale", id), /that SQL cursor isn't open/);
  await assert.rejects(o.call("walk", "SELECT 1", 0, 1, 1), /at least 1/);
  await assert.rejects(o.call("walk", "SELECT x FROM nowhere", 1, 1, 1), /no such table/);
});

test("an error halfway through is caught, stays, and doesn't spoil the transaction", async () => {
  const o = await fresh("halfway");
  const sql = "SELECT CASE WHEN x = 3 THEN abs(-9223372036854775807 - 1) ELSE x END FROM t";
  const [first, why, again] = await o.call("catching", sql);
  assert.equal(first, "1");
  assert.match(why, /integer overflow/);
  assert.equal(again, why);
  assert.deepEqual(await rows(o), [1, 2, 3, 4, 5, 99]);
});
