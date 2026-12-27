import { cloudflare } from "@cloudflare/vite-plugin";
import { artery } from "artery-workers/vite";
import { defineConfig } from "vite";

// How cf builds and serves the Worker: with Vite, the Cloudflare plugin (which reads
// cloudflare.config.ts) and Artery's. Nothing to change here; static files go in public/.
export default defineConfig({
	plugins: [artery(), cloudflare()],
});
