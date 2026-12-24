import { bindings, defineConfig, exports } from "cf/config";

// The Artery half of the blog benchmark. Same name prefix, compatibility date, placement and
// observability as ../ts/cloudflare.config.ts. BLOG_D1_ID is the database a deploy uses
// (cf d1 databases create blog-bench-artery); under cf dev it's simulated.
export default defineConfig({
	worker: {
		name: process.env.BLOG_NAME ?? "blog-bench-artery",
		compatibilityDate: "2026-12-22",
		entrypoint: "./build/worker.js",
		observability: { enabled: true },
		env: {
			DB: bindings.d1({ name: process.env.BLOG_D1_NAME ?? "blog-bench-artery", id: process.env.BLOG_D1_ID ?? "00000000-0000-4000-8000-000000000000" }),
		},
		// The class artery build exports for @derive(artery.DurableObject) blog.Comments.
		exports: {
			Comments: exports.durableObject({ storage: "sqlite" }),
		},
	},
});
