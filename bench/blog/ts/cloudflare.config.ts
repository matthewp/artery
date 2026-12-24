import { bindings, defineConfig, exports } from "cf/config";

// The TypeScript half of the blog benchmark. Same compatibility date, placement and
// observability as ../artery/cloudflare.config.ts. BLOG_D1_ID is the database a deploy uses
// (cf d1 databases create blog-bench-ts); under cf dev it's simulated.
export default defineConfig({
	worker: {
		name: process.env.BLOG_NAME ?? "blog-bench-ts",
		compatibilityDate: "2026-12-22",
		entrypoint: "./src/index.ts",
		observability: { enabled: true },
		env: {
			DB: bindings.d1({ name: process.env.BLOG_D1_NAME ?? "blog-bench-ts", id: process.env.BLOG_D1_ID ?? "00000000-0000-4000-8000-000000000000" }),
		},
		exports: {
			Comments: exports.durableObject({ storage: "sqlite" }),
		},
	},
});
