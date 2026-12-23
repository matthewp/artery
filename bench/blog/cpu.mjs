// CPU time (and wall time, memory, GC) per invocation for each window load.mjs ran, as
// Cloudflare reports it. HTTP routes come from Workers analytics (GraphQL
// workersInvocationsAdaptive, microseconds). The comments fan-out (the Durable Object's own
// invocations, one per WebSocket message) comes from Workers Logs (the observability telemetry
// query API), one event per invocation, CPU in whole milliseconds: the GraphQL Durable Object
// datasets had no rows for these objects.
//   node cpu.mjs [DIR] [--artery blog-bench-artery] [--ts blog-bench-ts]
// Needs CLOUDFLARE_ACCOUNT_ID, and CLOUDFLARE_API_TOKEN (Account Analytics read) or a cf login
// (it reads cf's OAuth token; run any cf command first to refresh it). Writes DIR/cpu.json.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const args = process.argv.slice(2);
const opt = (name, fallback) => {
	const i = args.indexOf(`--${name}`);
	return i >= 0 ? args.splice(i, 2)[1] : fallback;
};
const NAMES = { artery: opt("artery", "blog-bench-artery"), ts: opt("ts", "blog-bench-ts") };
const DIR = args[0] ?? path.join(path.dirname(new URL(import.meta.url).pathname), "results", new Date().toISOString().slice(0, 10));
const account = process.env.CLOUDFLARE_ACCOUNT_ID;
if (!account) { console.error("set CLOUDFLARE_ACCOUNT_ID"); process.exit(1); }
const token = process.env.CLOUDFLARE_API_TOKEN
	?? JSON.parse(fs.readFileSync(path.join(os.homedir(), ".config/cloudflare/config/default.json"), "utf8")).oauth_token;

const Q = ["P50", "P90", "P99", "P999"];
const workerQuery = `query ($account: String!, $worker: String!, $since: Time!, $until: Time!) {
	viewer { accounts(filter: { accountTag: $account }) {
		rows: workersInvocationsAdaptive(limit: 10, filter: { scriptName: $worker, datetime_geq: $since, datetime_leq: $until }) {
			dimensions { eventType status }
			sum { requests errors subrequests }
			quantiles {
				${Q.map((q) => `cpuTime${q} wallTime${q}`).join(" ")}
				memoryUsageBytesP50 memoryUsageBytesP99 wasmMemoryBytesP50 wasmMemoryBytesP99
				gcTimeUsP50 gcTimeUsP99 startupCpuTimeUsP50 startupCpuTimeUsP99
			}
		}
	} }
}`;
async function graphql(query, variables) {
	const res = await fetch("https://api.cloudflare.com/client/v4/graphql", {
		method: "POST",
		headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
		body: JSON.stringify({ query, variables }),
	});
	const body = await res.json();
	if (body.errors?.length) throw new Error(JSON.stringify(body.errors));
	return body.data.viewer.accounts[0].rows;
}

// Every Workers Logs event for `worker` between two ISO times (paged by the last event's id).
async function logEvents(worker, start, end) {
	const events = [];
	let offset;
	for (;;) {
		const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/workers/observability/telemetry/query`, {
			method: "POST",
			headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
			body: JSON.stringify({
				queryId: "blog-bench-cpu", view: "events", limit: 2000, ...(offset ? { offset } : {}),
				timeframe: { from: new Date(start).getTime(), to: new Date(end).getTime() },
				parameters: { datasets: ["cloudflare-workers"], filters: [
					{ key: "$workers.scriptName", operation: "eq", type: "string", value: worker },
					{ key: "$workers.eventType", operation: "eq", type: "string", value: "hibernatableWebSocket" },
				] },
			}),
		});
		const body = await res.json();
		if (!body.success) throw new Error(JSON.stringify(body.errors ?? body));
		const page = body.result.events.events;
		events.push(...page);
		if (page.length < 2000) break;
		offset = page.at(-1).$metadata.id;
	}
	return events.filter((e) => e.$workers?.event?.webSocketEventType === "message");
}
function summarize(events) {
	const pick = (key) => {
		const xs = events.map((e) => e.$workers[key]).sort((a, b) => a - b);
		const q = (f) => xs[Math.min(xs.length - 1, Math.floor(f * xs.length))];
		const histogram = {};
		for (const x of xs) histogram[x] = (histogram[x] ?? 0) + 1;
		return { p50: q(0.5), p90: q(0.9), p99: q(0.99), p999: q(0.999), mean: xs.reduce((a, b) => a + b, 0) / xs.length, histogram };
	};
	return { n: events.length, errors: events.filter((e) => e.$workers.outcome !== "ok").length, cpuMs: pick("cpuTimeMs"), wallMs: pick("wallTimeMs") };
}

const windows = JSON.parse(fs.readFileSync(path.join(DIR, "windows.json"), "utf8"));
const out = [];
const ms = (us) => (us === undefined || us === null ? "-" : (us / 1000).toFixed(3));
console.log("route     app     invocations err | CPU p50    p90     p99    p99.9 ms | wall p50 ms | mem p50 MB");
for (const w of windows) {
	const since = w.start.replace(/\.\d+Z$/, "Z"), until = w.end.replace(/\.\d+Z$/, "Z");
	for (const [app, worker] of Object.entries(NAMES)) {
		if (w.kind === "object") {
			const events = await logEvents(worker, w.start, w.end);
			const s = summarize(events);
			out.push({ route: w.route, kind: w.kind, app, worker, since, until, sent: w.n, source: "workers-logs", ...s });
			console.log(w.route.padEnd(9), app.padEnd(7), String(s.n).padStart(11), String(s.errors).padStart(3), "|",
				...["p50", "p90", "p99", "p999"].map((x) => String(s.cpuMs[x]).padStart(7)), "   |", String(s.wallMs.p50).padStart(8),
				`   | mean CPU ${s.cpuMs.mean.toFixed(3)} ms (whole-ms events)`);
			continue;
		}
		const rows = await graphql(workerQuery, { account, worker, since, until });
		out.push({ route: w.route, kind: w.kind, app, worker, since, until, sent: w.n, rows });
		// The main row: fetch events.
		const main = rows.filter((r) => r.dimensions.eventType === "fetch")
			.sort((a, b) => b.sum.requests - a.sum.requests)[0];
		if (!main) { console.log(w.route.padEnd(9), app.padEnd(7), "no data yet"); continue; }
		const q = main.quantiles;
		const mem = q.memoryUsageBytesP50 ? (q.memoryUsageBytesP50 / 1e6).toFixed(1) : "-";
		console.log(w.route.padEnd(9), app.padEnd(7), String(main.sum.requests).padStart(11), String(main.sum.errors).padStart(3), "|",
			...Q.map((x) => ms(q[`cpuTime${x}`]).padStart(7)), "   |", ms(q.wallTimeP50).padStart(8), "   |", mem.padStart(6),
			rows.length > 1 ? `  (+${rows.length - 1} other rows)` : "");
	}
}
fs.writeFileSync(path.join(DIR, "cpu.json"), JSON.stringify(out, null, 2) + "\n");
console.log(`raw rows in ${path.join(DIR, "cpu.json")}`);
