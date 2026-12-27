import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

// cf builds the Worker with Vite and the Cloudflare plugin. Minified like the Artery build (Vite
// leaves a Worker's bundle as it is otherwise), and without source maps.
export default defineConfig({
	plugins: [cloudflare()],
	environments: { ssr: { build: { minify: true, sourcemap: false } } },
});
