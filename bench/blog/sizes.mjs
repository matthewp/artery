// Sizes of what each app uploads, raw and gzipped (gzip -9), after a build:
// (cd artery && npx artery build && npx cf build) and (cd ts && npx cf build).
//   node sizes.mjs [DIR]      prints JSON, and writes DIR/sizes.json when DIR is given
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const here = path.dirname(new URL(import.meta.url).pathname);
const size = (f) => {
	const b = fs.readFileSync(path.join(here, f));
	return { file: f, raw: b.length, gzip: zlib.gzipSync(b, { level: 9 }).length };
};
const sum = (xs) => ({ raw: xs.reduce((a, x) => a + x.raw, 0), gzip: xs.reduce((a, x) => a + x.gzip, 0) });
// Every module in the Build Output bundle (source maps aside).
const bundle = (app) => {
	const dir = path.join(app, ".cloudflare/output/v1/workers/default/bundle");
	return fs.readdirSync(path.join(here, dir), { recursive: true }).filter((f) => /\.(m?js|wasm)$/.test(f)).sort().map((f) => size(path.join(dir, f)));
};
const artery = bundle("artery");
const ts = bundle("ts");
const out = { artery: { files: artery, total: sum(artery) }, ts: { files: ts, total: sum(ts) } };
console.log(JSON.stringify(out, null, 2));
if (process.argv[2]) fs.writeFileSync(path.join(process.argv[2], "sizes.json"), JSON.stringify(out, null, 2) + "\n");
