// Only read by `artery build`, to check the classes; harness.mjs configures Miniflare itself.
// A plain object (what defineConfig and exports.durableObject from cf/config give), so the
// tests need no packages beyond the repo's own.
export default {
	worker: {
		name: "artery-workerd-tests",
		env: {
			FILES: { type: "r2", name: "files" },
		},
		exports: {
			Atomic: { type: "durable-object", storage: "sqlite" },
			Bucket: { type: "durable-object", storage: "sqlite" },
			Cursor: { type: "durable-object", storage: "sqlite" },
			Wipe: { type: "durable-object", storage: "sqlite" },
		},
	},
};
