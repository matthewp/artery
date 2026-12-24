// CPU per comment for each window fanout.mjs ran, per build and per object, from two places:
// - Workers Logs: one event per WebSocket message a Durable Object handled, with its CPU in
//   whole milliseconds (rounded down) and the object's id.
// - GraphQL analytics, durableObjectsPeriodicGroups: each object's CPU in microseconds and the
//   messages it sent, summed per minute, with the data center it ran in. Only the whole minutes
//   inside the window count, so nothing but comments is in them. It lags: a new Worker's
//   objects can take half an hour to all appear.
//   node fanout-cpu.mjs [DIR] [--label run]
// Needs CLOUDFLARE_ACCOUNT_ID, and CLOUDFLARE_API_TOKEN (Account Analytics and Workers
// Observability read) or a cf login (it reads cf's OAuth token; run any cf command first to
// refresh it). A build's Worker is named by the first label of its URL. Writes
// DIR/fanout-cpu.json (a summary per build and per object) and DIR/fanout-events-<label>.csv
// (every log event).
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const args = process.argv.slice(2);
const opt = (name, fallback) => {
	const i = args.indexOf(`--${name}`);
	return i >= 0 ? args.splice(i, 2)[1] : fallback;
};
const ONLY = opt("label", null);
const DIR = args[0] ?? path.join(path.dirname(new URL(import.meta.url).pathname), "results", `${new Date().toISOString().slice(0, 10)}-do`);
const account = process.env.CLOUDFLARE_ACCOUNT_ID;
if (!account) { console.error("set CLOUDFLARE_ACCOUNT_ID"); process.exit(1); }
const token = process.env.CLOUDFLARE_API_TOKEN
	?? JSON.parse(fs.readFileSync(path.join(os.homedir(), ".config/cloudflare/config/default.json"), "utf8")).oauth_token;

// Every WebSocket message event for `worker` between two times. The API answers at most 2,000
// events a query, so the range is split until each piece fits.
async function query(worker, from, to) {
	const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/workers/observability/telemetry/query`, {
		method: "POST",
		headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
		body: JSON.stringify({
			queryId: "blog-bench-fanout", view: "events", limit: 2000, timeframe: { from, to },
			parameters: { datasets: ["cloudflare-workers"], filters: [
				{ key: "$workers.scriptName", operation: "eq", type: "string", value: worker },
				{ key: "$workers.eventType", operation: "eq", type: "string", value: "hibernatableWebSocket" },
			] },
		}),
	});
	const body = await res.json();
	if (!body.success) throw new Error(JSON.stringify(body.errors ?? body));
	return body.result.events.events;
}
async function messageEvents(worker, from, to) {
	const page = await query(worker, from, to);
	if (page.length < 2000 || to - from < 2) {
		// An invocation's own event has its CPU time; lines it logged come as events without one.
		return page.filter((e) => e.$workers?.event?.webSocketEventType === "message" && typeof e.$workers.cpuTimeMs === "number"
			&& e.timestamp >= from && e.timestamp < to);
	}
	const mid = Math.floor((from + to) / 2);
	return [...await messageEvents(worker, from, mid), ...await messageEvents(worker, mid, to)];
}

// Each object's CPU (µs), messages sent and data center over the whole minutes inside a window,
// by object id. Every object of the account in those minutes comes back; the caller keeps its own.
async function periodic(start, end) {
	const since = new Date(Math.ceil(Date.parse(start) / 60000) * 60000);
	const until = new Date(Math.floor(Date.parse(end) / 60000) * 60000 - 1000);
	const objects = new Map();
	if (until <= since) return objects;
	const res = await fetch("https://api.cloudflare.com/client/v4/graphql", {
		method: "POST",
		headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
		body: JSON.stringify({
			query: `query ($account: String!, $since: Time!, $until: Time!) { viewer { accounts(filter: { accountTag: $account }) {
				rows: durableObjectsPeriodicGroups(limit: 10000, filter: { datetime_geq: $since, datetime_leq: $until }) {
					dimensions { objectId coloCode }
					sum { cpuTime outboundWebsocketMsgCount }
				}
			} } }`,
			variables: { account, since: since.toISOString(), until: until.toISOString() },
		}),
	});
	const body = await res.json();
	if (body.errors?.length) throw new Error(JSON.stringify(body.errors));
	for (const r of body.data.viewer.accounts[0].rows) {
		const o = objects.get(r.dimensions.objectId) ?? { colo: r.dimensions.coloCode, cpuUs: 0, sent: 0 };
		o.cpuUs += r.sum.cpuTime;
		o.sent += r.sum.outboundWebsocketMsgCount;
		objects.set(r.dimensions.objectId, o);
	}
	return objects;
}

function summarize(xs) {
	xs = [...xs].sort((a, b) => a - b);
	const q = (f) => xs[Math.min(xs.length - 1, Math.floor(f * xs.length))];
	const histogram = {};
	for (const x of xs) histogram[x] = (histogram[x] ?? 0) + 1;
	const mean = xs.reduce((a, b) => a + b, 0) / (xs.length || 1);
	return { n: xs.length, mean, p50: q(0.5), p90: q(0.9), p99: q(0.99), histogram };
}
const median = (xs) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] : null);

const windows = JSON.parse(fs.readFileSync(path.join(DIR, "fanout.json"), "utf8")).filter((w) => !ONLY || w.label === ONLY);
const file = path.join(DIR, "fanout-cpu.json");
const out = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")).filter((r) => !windows.some((w) => w.label === r.label)) : [];
for (const w of windows) {
	console.log(`${w.label}: ${w.n} comments per thread, ${w.clients} sockets, ${w.start} to ${w.end}`);
	const minutes = await periodic(w.start, w.end);
	const rows = ["build,object,timestamp,cpu_ms,wall_ms,outcome"];
	for (const [build, url] of Object.entries(w.builds)) {
		const worker = new URL(url).hostname.split(".")[0];
		const events = await messageEvents(worker, new Date(w.start).getTime(), new Date(w.end).getTime() + 1);
		const byObject = new Map();
		for (const e of events) {
			const id = e.$workers.durableObjectId ?? "";
			if (!byObject.has(id)) byObject.set(id, []);
			byObject.get(id).push(e);
			rows.push(`${build},${id.slice(0, 12)},${new Date(e.timestamp).toISOString()},${e.$workers.cpuTimeMs},${e.$workers.wallTimeMs},${e.$workers.outcome}`);
		}
		const all = summarize(events.map((e) => e.$workers.cpuTimeMs));
		const objects = [...byObject].map(([id, es]) => {
			const m = minutes.get(id);
			const comments = m ? m.sent / w.clients : 0;
			return {
				object: id.slice(0, 12), colo: m?.colo ?? null, ...summarize(es.map((e) => e.$workers.cpuTimeMs)),
				// From the per-minute sums: comments in the whole minutes, and CPU per comment in µs.
				minuteComments: comments, cpuUsPerComment: comments ? Math.round(m.cpuUs / comments) : null,
			};
		}).sort((a, b) => (a.cpuUsPerComment ?? a.mean * 1000) - (b.cpuUsPerComment ?? b.mean * 1000));
		const us = objects.map((o) => o.cpuUsPerComment).filter((x) => x !== null);
		out.push({
			label: w.label, build, worker, clients: w.clients, sent: w.n * w.threads.filter((t) => t.build === build).length,
			errors: events.filter((e) => e.$workers.outcome !== "ok").length, cpuMs: all,
			medianObjectMeanMs: median(objects.map((o) => o.mean)), medianObjectUsPerComment: median(us),
			wallMs: summarize(events.map((e) => e.$workers.wallTimeMs)), objects,
		});
		console.log(`  ${build}: ${objects.length} objects, ${all.n} messages; log events (whole ms, rounded down): mean ${all.mean.toFixed(2)}, median object ${median(objects.map((o) => o.mean))?.toFixed(2)}`
			+ (us.length ? `; per-minute sums: median object ${(median(us) / 1000).toFixed(2)} ms per comment` : "; no per-minute sums yet"));
		console.log(`    each object, mean ms (log events): ${objects.map((o) => o.mean.toFixed(2)).join(" ")}`);
		if (us.length) console.log(`    each object, ms per comment (per-minute sums) and data center: ${objects.map((o) => (o.cpuUsPerComment === null ? "-" : `${(o.cpuUsPerComment / 1000).toFixed(2)} ${o.colo}`)).join(", ")}`);
	}
	fs.writeFileSync(path.join(DIR, `fanout-events-${w.label}.csv`), rows.join("\n") + "\n");
}
fs.writeFileSync(file, JSON.stringify(out, null, 2) + "\n");
console.log(`summaries in ${file}`);
