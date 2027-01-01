// Real workerd (Miniflare) around the test app's own build: `artery build`'s wasm, shim and
// generated classes. Run every suite from the repo root, with blood and clang on PATH:
//
//     node --test --test-concurrency=1 "tests/workerd/*.test.mjs"
//
// SABOTAGE=<name> breaks the shim first, to see that the tests notice (each name is a mechanism
// the tests are there for).
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Miniflare } from "miniflare";

const here = path.dirname(fileURLToPath(import.meta.url));

export const sabotages = {
  // Atomic operations run, but in no transaction.
  "no-transaction": [["storage.transactionSync(() => {", "(() => {"], ["if (undone) throw new Error(\"artery: rolling back\");\n      });", "if (undone) throw new Error(\"artery: rolling back\");\n      })();"]],
  // rollback() is accepted and ignored.
  "ignore-rollback": [["ctx.rollback = true;", ""]],
  // An instance goes back to the pool after a trap.
  // Whether an operation is atomic is asked of the module on every call, not once.
  "no-atomic-cache": [["if (known !== undefined) return known;", ""]],
  "keep-trapped": [["if (ok && reuse && pool.length < POOL_MAX && ex.memory.buffer.byteLength <= MEMORY_MAX) pool.push(it);\n    return ok ? reply", "pool.push(it);\n    return ok ? reply"]],
  // Cursors the operation left open stay open.
  "leak-cursors": [["for (const c of ctx.cursors.values()) {", "for (const c of []) {"]],
  // A call may wait with a write unfinished.
  "wait-writing": [["if (writing(ctx)) {", "if (false) {"]],
  // A page brings the whole result, as sql() does.
  "no-row-cap": [["if (n === rowCap) break;", "if (n === 100000) break;"]],
  "no-byte-cap": [["if (bytes + c.size > byteCap)", "if (false)"]],
  // A cursor's numbers go as rows() sends them: a rounded integer past 2^53 passes for exact.
  "loose-numbers": [["exact ? cellIsInt(x) : Number.isInteger(x)", "Number.isInteger(x)"]],
  "keep-alarm": [["await st.deleteAlarm();", ""]],
  "keep-data": [["await st.deleteAll();", ""]],
  // After delete_all the object carries on as started: init doesn't run again.
  "no-restart": [["this.arteryStarted = null;\n        if (!this.ctx.id.name", "if (!this.ctx.id.name"]],
  // R2's list leaves custom metadata out unless it's asked for.
  "list-no-metadata": [["include: [\"httpMetadata\", \"customMetadata\"]", "include: [\"httpMetadata\"]"]],
  // The object's name isn't known to the runtime (ctx.id.name), as in older ones.
  "no-id-name": [["this.ctx.id.name", "undefined"]],
};

function edited(shim, name) {
  if (!name) return shim;
  for (const [from, to] of sabotages[name] ?? (() => { throw new Error(`no sabotage ${name}`); })()) {
    if (!shim.includes(from)) throw new Error(`sabotage ${name}: the shim no longer has ${from}`);
    shim = shim.replaceAll(from, to);
  }
  return shim;
}

// Counts the calls the shim makes to the module's artery_object_atomic (asked()). Imported
// before worker.js, so it wraps every instance the shim makes.
const spy = `const Instance = WebAssembly.Instance;
globalThis.arteryAsked = 0;
WebAssembly.Instance = function (module, imports) {
  const inst = new Instance(module, imports);
  const ask = inst.exports.artery_object_atomic;
  if (!ask) return inst;
  return { exports: { ...inst.exports, artery_object_atomic: (...a) => { globalThis.arteryAsked++; return ask(...a); } } };
};
`;

// The generated classes, each with a `probe` that looks at the object's storage without Artery.
const entry = `import "./spy.js";
import * as app from "./worker.js";
import { handle } from "./worker.js";
const probed = (Base) => class extends Base {
  probe(sql) { return this.ctx.storage.sql.exec(sql).toArray(); }
  stats() { return handle.stats(); }
  asked() { return globalThis.arteryAsked; }
};
export const Atomic = probed(app.Atomic), Bucket = probed(app.Bucket), Cursor = probed(app.Cursor), Wipe = probed(app.Wipe);
export default { async fetch(request, env, ctx) {
  const { cls, name, how, args } = await request.json();
  const stub = ctx.exports[cls].getByName(name);
  try { return Response.json({ got: await stub[how](...args) }); }
  catch (e) { return Response.json({ threw: String(e?.message ?? e) }); }
} };
`;

export async function start({ sabotage = process.env.SABOTAGE, compatibilityDate = "2026-12-01" } = {}) {
  const r = spawnSync(process.execPath, [path.join(here, "..", "..", "bin", "artery.mjs"), "build"], { cwd: here, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`artery build: ${r.stdout}${r.stderr}`);
  const file = (f, enc) => fs.readFileSync(path.join(here, "build", f), enc);
  const exports = {};
  for (const cls of ["Atomic", "Bucket", "Cursor", "Wipe"]) exports[cls] = { type: "durable-object", storage: "sqlite" };
  const mf = new Miniflare({ workers: [{ config: {
    name: "wk", compatibilityDate, exports, env: { FILES: { type: "r2", name: "files" } },
    manifest: { mainModule: "index.js", modules: {
      "index.js": { type: "esm", contents: entry },
      "spy.js": { type: "esm", contents: spy },
      "worker.js": { type: "esm", contents: `${file("worker.js", "utf8")}\nexport { handle };\n` },
      "shim.mjs": { type: "esm", contents: edited(file("shim.mjs", "utf8"), sabotage) },
      "app.wasm": { type: "wasm", contents: file("app.wasm") },
    } },
  } }] });
  async function send(body) {
    const res = await mf.dispatchFetch("http://wk/", { method: "POST", body: JSON.stringify(body) });
    const out = JSON.parse(await res.text());
    if ("threw" in out) throw new Error(out.threw);
    return out.got;
  }
  // An object of class `cls`. `call` answers what the operation did, or throws its failure.
  const object = (cls, name) => ({
    async call(op, ...args) {
      const [ok, out] = await send({ cls, name, how: "artery", args: [op, args.map((x) => JSON.stringify(x)).join("\n"), name] });
      if (!ok) throw new Error(out);
      return out === "" ? undefined : JSON.parse(out);
    },
    probe: (sql) => send({ cls, name, how: "probe", args: [sql] }),
    stats: () => send({ cls, name, how: "stats", args: [] }),
    asked: () => send({ cls, name, how: "asked", args: [] }),
  });
  return { object, stop: () => mf.dispose() };
}
