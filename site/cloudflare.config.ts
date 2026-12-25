import { defineConfig } from "cf/config";

// The Artery site: an Artery app with no bindings, at https://artery.blood.gives/.
export default defineConfig({
	worker: {
		name: "artery",
		compatibilityDate: "2026-12-22",
		// Written by `artery build`: the JS shim plus build/app.wasm.
		entrypoint: "./build/worker.js",
		observability: { enabled: true },
		domains: ["artery.blood.gives"],
		// The old address stays up: npm 0.1-0.3 and older links point there.
		workersDev: true,
	},
});
