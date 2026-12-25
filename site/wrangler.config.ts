import { defineWranglerConfig } from "wrangler/experimental-config";

// Build settings for cf's Wrangler build: files in public/ (the share card, og.png) are
// served as static assets, before the Worker; every other path goes to the Artery app.
export default defineWranglerConfig({
	assetsDirectory: "./public",
});
