// Artery's Vite plugin. cf builds and serves an Artery app with Vite and the Cloudflare Vite
// plugin; this adds what an Artery app needs on top, so the app's vite.config.ts is just
//
//     import { cloudflare } from "@cloudflare/vite-plugin";
//     import { artery } from "artery-workers/vite";
//     import { defineConfig } from "vite";
//
//     export default defineConfig({ plugins: [artery(), cloudflare()] });
//
// The Worker's entrypoint (cloudflare.config.ts) is build/worker.js, which `artery build` writes:
// the JS shim and `import app from "./app.wasm"`, which the Cloudflare plugin bundles as a
// WebAssembly module. Static files go in public/ (Vite's publicDir), served before the Worker.

import fs from "node:fs";
import path from "node:path";

/** @returns {import("vite").Plugin} */
export function artery() {
	let root = process.cwd();
	return {
		name: "artery",
		configResolved(config) {
			root = config.root;
		},
		// The Worker's bundle is minified in production builds (Vite leaves server builds as they
		// are), unless the config says otherwise. The browser's build is Vite's business.
		configEnvironment(name, config) {
			if (name === "client") return;
			return { build: { minify: config.build?.minify ?? true } };
		},
		buildStart() {
			if (!fs.existsSync(path.join(root, "build", "worker.js"))) {
				this.error("build/worker.js isn't there: build the app first with `npx artery build` (npx artery dev and npx artery deploy build it for you)");
			}
		},
	};
}

export default artery;
