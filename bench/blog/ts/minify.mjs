// cf build doesn't minify (Wrangler's default), so a deploy here minifies the bundle it built
// and uploads that: cf build && node minify.mjs && cf deploy --prebuilt (npm run deploy).
import { transformSync } from "esbuild";
import fs from "node:fs";

const dir = new URL("./.cloudflare/output/v1/workers/default/", import.meta.url);
const file = new URL("bundle/index.js", dir);
const src = fs.readFileSync(file, "utf8");
const out = transformSync(src, { minify: true, format: "esm", target: "es2022", sourcemap: false });
fs.writeFileSync(file, out.code);
fs.rmSync(new URL("bundle/index.js.map", dir), { force: true });
const cfg = JSON.parse(fs.readFileSync(new URL("worker.config.json", dir), "utf8"));
delete cfg.manifest.modules["index.js.map"];
fs.writeFileSync(new URL("worker.config.json", dir), JSON.stringify(cfg));
console.log(`minified bundle/index.js: ${src.length} -> ${out.code.length} bytes`);
