// The tables in RESULTS.md, from a results directory: cpu.json (cpu.mjs), client.csv
// (load.mjs) and coldstart.json (coldstart.mjs), whichever are there.
//   node report.mjs [DIR]
import fs from "node:fs";
import path from "node:path";

const DIR = process.argv[2] ?? path.join(path.dirname(new URL(import.meta.url).pathname), "results", new Date().toISOString().slice(0, 10));
const read = (f) => (fs.existsSync(path.join(DIR, f)) ? fs.readFileSync(path.join(DIR, f), "utf8") : null);
const ms = (us) => (us / 1000).toFixed(2);
const ratio = (a, t) => (t > 0 ? `${(a / t).toFixed(2)}×` : "-");
const LABEL = { hello: "`GET /hello`", index: "`GET /` (50 posts from D1)", post: "`GET /post/:slug` (~20 KB Markdown)", create: "`POST /api/posts` (JSON + D1 insert)", comments: "Comments: one message to 100 sockets (in the DO)", "comments-1": "Comments: one message to 1 socket (in the DO)" };

const cpu = read("cpu.json") && JSON.parse(read("cpu.json"));
if (cpu) {
	const main = (e) => e.rows.filter((r) => r.dimensions.eventType === "fetch").sort((a, b) => b.sum.requests - a.sum.requests)[0];
	const by = {}, objects = {};
	for (const e of cpu) {
		if (e.kind === "object") (objects[e.route] ??= {})[e.app] = e;
		else (by[e.route] ??= {})[e.app] = { ...e, main: main(e) };
	}
	console.log("### CPU time per request (Cloudflare analytics)\n");
	console.log("| Route | App | Invocations | p50 ms | p90 ms | p99 ms | p99.9 ms |");
	console.log("|---|---|--:|--:|--:|--:|--:|");
	for (const [route, apps] of Object.entries(by)) {
		for (const app of ["artery", "ts"]) {
			const m = apps[app]?.main;
			if (!m) continue;
			const q = m.quantiles;
			console.log(`| ${LABEL[route] ?? route} | ${app === "ts" ? "TypeScript" : "Artery"} | ${m.sum.requests} | ${ms(q.cpuTimeP50)} | ${ms(q.cpuTimeP90)} | ${ms(q.cpuTimeP99)} | ${ms(q.cpuTimeP999)} |`);
		}
		const a = apps.artery?.main?.quantiles, t = apps.ts?.main?.quantiles;
		if (a && t) console.log(`| | **Artery ÷ TS** | | **${ratio(a.cpuTimeP50, t.cpuTimeP50)}** | ${ratio(a.cpuTimeP90, t.cpuTimeP90)} | ${ratio(a.cpuTimeP99, t.cpuTimeP99)} | ${ratio(a.cpuTimeP999, t.cpuTimeP999)} |`);
	}
	for (const [route, apps] of Object.entries(objects)) {
		console.log(`\n### ${LABEL[route] ?? route} (Workers Logs, whole milliseconds)\n`);
		console.log("| App | Messages | mean CPU ms | p50 | p90 | p99 | p99.9 | CPU ms: messages | wall p50 ms |");
		console.log("|---|--:|--:|--:|--:|--:|--:|---|--:|");
		for (const app of ["artery", "ts"]) {
			const e = apps[app];
			if (!e) continue;
			const c = e.cpuMs;
			const hist = Object.entries(c.histogram).sort((a, b) => a[0] - b[0]).map(([k, v]) => `${k}: ${v}`).join(", ");
			console.log(`| ${app === "ts" ? "TypeScript" : "Artery"} | ${e.n} | ${c.mean.toFixed(2)} | ${c.p50} | ${c.p90} | ${c.p99} | ${c.p999} | ${hist} | ${e.wallMs.p50} |`);
		}
		if (apps.artery && apps.ts) console.log(`| **Artery ÷ TS** | | **${ratio(apps.artery.cpuMs.mean, apps.ts.cpuMs.mean)}** | | | | | | |`);
	}
	console.log("\n### Wall time, memory and GC per request (Cloudflare analytics)\n");
	console.log("| Route | App | wall p50 ms | wall p99 ms | memory p50 MB | wasm memory p50 MB | GC p99 ms |");
	console.log("|---|---|--:|--:|--:|--:|--:|");
	for (const [route, apps] of Object.entries(by)) {
		for (const app of ["artery", "ts"]) {
			const m = apps[app]?.main;
			if (!m) continue;
			const q = m.quantiles;
			const mb = (b) => (b === undefined ? "-" : (b / 1e6).toFixed(1));
			console.log(`| ${LABEL[route] ?? route} | ${app === "ts" ? "TypeScript" : "Artery"} | ${ms(q.wallTimeP50)} | ${ms(q.wallTimeP99)} | ${mb(q.memoryUsageBytesP50)} | ${mb(q.wasmMemoryBytesP50)} | ${q.gcTimeUsP99 === undefined ? "-" : ms(q.gcTimeUsP99)} |`);
		}
	}
}

const csv = read("client.csv");
if (csv) {
	const rows = csv.trim().split("\n").slice(1).map((l) => l.split(","));
	const groups = {};
	for (const [route, app, , status, ttfb, total] of rows) {
		if (!total) continue;
		(groups[`${route}\t${app}`] ??= []).push(Number(route === "comments" ? total : ttfb));
	}
	const pct = (xs, f) => xs[Math.min(xs.length - 1, Math.floor(f * xs.length))];
	console.log("\n### Client time from one machine (secondary)\n");
	console.log("Time to first byte for HTTP routes; for comments, from sending to the last of the 100 sockets receiving it.\n");
	console.log("| Route | App | n | p50 ms | p90 ms | p99 ms |");
	console.log("|---|---|--:|--:|--:|--:|");
	const order = (k) => { const [r, a] = k.split("\t"); return Object.keys(LABEL).indexOf(r) * 2 + (a === "ts" ? 1 : 0); };
	for (const [k, xs] of Object.entries(groups).sort((a, b) => order(a[0]) - order(b[0]))) {
		const [route, app] = k.split("\t");
		xs.sort((a, b) => a - b);
		console.log(`| ${LABEL[route] ?? route} | ${app === "ts" ? "TypeScript" : "Artery"} | ${xs.length} | ${pct(xs, 0.5).toFixed(1)} | ${pct(xs, 0.9).toFixed(1)} | ${pct(xs, 0.99).toFixed(1)} |`);
	}
}

const cold = read("coldstart.json") && JSON.parse(read("coldstart.json"));
if (cold) {
	console.log("\n### First request after a deploy\n");
	console.log("| Round | App | Path | Deploy startup ms | Startup CPU ms | Request CPU ms | Wall ms | Client ms |");
	console.log("|--:|---|---|--:|--:|--:|--:|--:|");
	for (const p of cold.probes) {
		const row = p.analytics?.find((r) => r.dimensions.eventType === "fetch");
		const q = row?.quantiles;
		console.log(`| ${p.round} | ${p.app === "ts" ? "TypeScript" : "Artery"} | ${p.path.startsWith("/post") ? "/post/…" : p.path} | ${p.deployStartupMs} | ${q ? ms(q.startupCpuTimeUsP50) : "-"} | ${q ? ms(q.cpuTimeP50) : "-"} | ${q ? ms(q.wallTimeP50) : "-"} | ${p.clientMs} |`);
	}
}
