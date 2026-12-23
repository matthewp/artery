// Local only, for working on Artery itself: CPU per request of the Artery app's build
// (artery/build: app.wasm + shim.mjs) run in this Node process, outside workerd. D1 is
// node:sqlite seeded from seed/migrations (answers are promises, so D1 routes run under JSPI as on
// Cloudflare); the comment thread is a stand-in Durable Object state with 100 fake sockets. Each
// request carries the ~18 headers Cloudflare adds. Not Cloudflare's numbers: a way to see what a
// change to the shim or the module does, quickly and repeatably.
//   (cd artery && npx artery build) && node local-cpu.mjs [n] [--routes hello,index,post,create,comment] [--prof]
// --prof writes a CPU profile (local-cpu.cpuprofile) of the measured loop.
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Session } from "node:inspector/promises";
import { pathToFileURL } from "node:url";

const here = path.dirname(new URL(import.meta.url).pathname);
const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args.splice(i, 2)[1] : fallback; };
const ROUTES = opt("routes", "hello,index,post,create,comment").split(",");
const BUILD = opt("build", path.join(here, "artery", "build"));
const prof = args.includes("--prof");
const N = Number(args.find((a) => /^\d+$/.test(a)) ?? 3000);

const { blood } = await import(pathToFileURL(path.join(BUILD, "shim.mjs")).href);
const mod = new WebAssembly.Module(fs.readFileSync(path.join(BUILD, "app.wasm")));

// D1 over node:sqlite, as much of the API as the shim uses.
const db = new DatabaseSync(":memory:");
db.exec(fs.readFileSync(path.join(here, "seed", "migrations", "0001_seed.sql"), "utf8"));
const D1 = {
	prepare(sql) {
		const st = db.prepare(sql);
		let params = [];
		const stmt = {
			bind(...ps) { params = ps; return stmt; },
			async raw(o) {
				st.setReturnArrays?.(true);
				const rows = st.all(...params);
				const cols = st.columns().map((c) => c.name);
				return o?.columnNames ? [cols, ...rows] : rows;
			},
			async run() { const r = st.run(...params); return { meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } }; },
		};
		return stmt;
	},
};

// A Durable Object state with SQLite storage and `k` open sockets that count what they get.
function objectState(k) {
	const sdb = new DatabaseSync(":memory:");
	const sockets = [];
	for (let i = 0; i < k; i++) sockets.push({ readyState: 1, tags: [`sid-${i}`], att: { sid: `sid-${i}`, name: "t" }, got: 0, send() { this.got++; }, deserializeAttachment() { return this.att; } });
	const cursor = (q, ps) => {
		const st = sdb.prepare(q);
		st.setReturnArrays?.(true);
		const reader = /^\s*(select|with|pragma)|returning/i.test(q);
		const rows = reader ? st.all(...ps) : (st.run(...ps), []);
		return { columnNames: reader ? st.columns().map((c) => c.name) : [], rowsWritten: reader ? 0 : 1, raw: () => rows[Symbol.iterator](), toArray: () => rows };
	};
	return {
		id: { toString: () => "00ff", name: "t" },
		storage: { sql: { exec: (q, ...ps) => cursor(q, ps) }, kv: new Map() },
		exports: {},
		getWebSockets: (tag) => (tag ? sockets.filter((s) => s.tags.includes(tag)) : sockets.slice()),
		getTags: (ws) => ws.tags,
		blockConcurrencyWhile: (fn) => fn(),
		sockets,
	};
}

const HEADERS = {
	accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8", "accept-encoding": "gzip, br", "accept-language": "en-US,en;q=0.9",
	"cf-connecting-ip": "203.0.113.9", "cf-ipcountry": "US", "cf-ray": "8f00000000000000-EWR", "cf-visitor": '{"scheme":"https"}', connection: "Keep-Alive",
	host: "blog-bench-artery.example.workers.dev", priority: "u=0, i", "sec-ch-ua": '"Chromium";v="131"', "sec-ch-ua-mobile": "?0", "sec-fetch-dest": "document",
	"sec-fetch-mode": "navigate", "sec-fetch-site": "none", "upgrade-insecure-requests": "1", "user-agent": "Mozilla/5.0 (X11; Linux x86_64) Chrome/131.0", "x-forwarded-proto": "https",
};
const slugs = db.prepare("SELECT slug FROM posts WHERE published_on IS NOT NULL ORDER BY id LIMIT 10").all().map((r) => r.slug);
const draft = (i) => JSON.stringify({ title: `Local ${Date.now()} ${i}`, author: "Load Bot", summary: "A draft.", body: "# A draft\n\nSome *Markdown*.\n" });
const REQ = {
	hello: () => new Request("https://blog.example/hello", { headers: HEADERS }),
	index: () => new Request("https://blog.example/", { headers: HEADERS }),
	post: (i) => new Request(`https://blog.example/post/${slugs[i % slugs.length]}`, { headers: HEADERS }),
	create: (i) => new Request("https://blog.example/api/posts", { method: "POST", headers: { ...HEADERS, "content-type": "application/json" }, body: draft(i) }),
};

const handle = blood(mod, { objects: { COMMENTS: "Comments" } });
const env = { DB: D1 };
const session = prof ? new Session() : null;
if (session) { session.connect(); await session.post("Profiler.enable"); await session.post("Profiler.setSamplingInterval", { interval: 50 }); }

const results = {};
for (const route of ROUTES) {
	let run;
	if (route === "comment") {
		const state = objectState(100);
		const Base = class { constructor(ctx, env) { this.ctx = ctx; this.env = env; } };
		const Cls = handle.objectClass(Base, "COMMENTS");
		const obj = new Cls(state, env);
		const sender = state.sockets[0];
		run = (i) => obj.webSocketMessage(sender, JSON.stringify({ author: "Local", text: `Comment ${i}: the quick brown fox jumps over the lazy dog.` }));
	} else {
		run = async (i) => { const r = await handle(REQ[route](i), env, {}); await r.arrayBuffer(); if (r.status >= 500) throw new Error(`${route}: ${r.status}`); };
	}
	for (let i = 0; i < Math.min(500, N); i++) await run(i);
	if (session && route === ROUTES[0]) await session.post("Profiler.start");
	const c0 = process.cpuUsage();
	const t0 = performance.now();
	for (let i = 0; i < N; i++) await run(i);
	const c = process.cpuUsage(c0);
	results[route] = { cpuUsPerRequest: Number(((c.user + c.system) / N).toFixed(1)), wallUsPerRequest: Number(((performance.now() - t0) * 1000 / N).toFixed(1)) };
	const pool = handle.stats();
	results[route].pool = pool;
	console.log(`${route.padEnd(8)} ${results[route].cpuUsPerRequest.toFixed(1).padStart(7)} µs CPU/request  (${results[route].wallUsPerRequest} µs wall; pool ${pool.pooled}, memory ${pool.memory.map((m) => `${(m / 2 ** 20).toFixed(1)} MB`).join(" ")})`);
}
if (session) {
	const { profile } = await session.post("Profiler.stop");
	fs.writeFileSync(path.join(here, "local-cpu.cpuprofile"), JSON.stringify(profile));
	console.log("wrote local-cpu.cpuprofile");
}
