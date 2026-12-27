import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

// cf builds the Worker with Vite and the Cloudflare plugin.
export default defineConfig({
	plugins: [cloudflare()],
});
