// Tests for the shim against a built app (build/app.wasm and build/shim.mjs from `artery build`):
//   ARTERY_TEST_BUILD=site/build node --test js/shim.test.mjs
// Without a build there, the tests are skipped.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const dir = path.resolve(process.env.ARTERY_TEST_BUILD ?? "site/build");
const built = fs.existsSync(path.join(dir, "app.wasm")) && fs.existsSync(path.join(dir, "shim.mjs"));
const load = async () => {
	const { blood } = await import(pathToFileURL(path.join(dir, "shim.mjs")).href);
	return { blood, module: new WebAssembly.Module(fs.readFileSync(path.join(dir, "app.wasm"))) };
};

test("the warm-up leaves its instance in the pool", { skip: !built }, async () => {
	const { blood, module } = await load();
	const handle = blood(module);
	assert.equal(handle.stats().pooled, 1);
	const res = await handle(new Request("https://example.test/"), {}, {});
	assert.equal(res.status, 200);
	assert.equal(handle.stats().pooled, 1, "the first request ran on the warmed instance");
});

// Workers refuse `new Response(body)` while a module loads ("Disallowed operation called within
// global scope"); the warm-up must keep its instance all the same.
test("the warm-up works where a Response with a body can't be made at load", { skip: !built }, async () => {
	const { blood, module } = await load();
	const Real = globalThis.Response;
	globalThis.Response = class extends Real {
		constructor(body, init) {
			if (body !== null && body !== undefined) throw new Error("Disallowed operation called within global scope.");
			super(body, init);
		}
	};
	let handle;
	try { handle = blood(module); } finally { globalThis.Response = Real; }
	assert.equal(handle.stats().pooled, 1);
});

test("no warm-up, no instance until the first request", { skip: !built }, async () => {
	const { blood, module } = await load();
	const handle = blood(module, { warm: 0 });
	assert.equal(handle.stats().pooled, 0);
	await handle(new Request("https://example.test/"), {}, {});
	assert.equal(handle.stats().pooled, 1);
});
