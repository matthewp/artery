// First requests after a deploy. Each round redeploys both apps (a new version each time, so
// no isolate is warm for it), waits for the version to spread, then sends one request to each
// and times it here. Once analytics catch up, `--read` looks up each probe's own invocation by
// its version: CPU, wall time and startup CPU as Cloudflare saw them.
//   node coldstart.mjs <artery url> <ts url> [--rounds 10] [--out DIR]     deploy and probe
//   node coldstart.mjs --read [--out DIR]                                   read analytics
// Odd rounds probe /hello, even rounds the first post (Markdown). Writes DIR/coldstart.json.
// Deploys need the same environment as README's deploy step (BLOG_D1_ID_ARTERY, BLOG_D1_ID_TS).
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const here = path.dirname(new URL(import.meta.url).pathname);
const args = process.argv.slice(2);
const opt = (name, fallback) => {
	const i = args.indexOf(`--${name}`);
	return i >= 0 ? args.splice(i, 2)[1] : fallback;
};
const flag = (name) => {
	const i = args.indexOf(`--${name}`);
	return i >= 0 ? (args.splice(i, 1), true) : false;
};
const OUT = opt("out", path.join(here, "results", new Date().toISOString().slice(0, 10)));
const ROUNDS = Number(opt("rounds", 10));
const READ = flag("read");
const file = path.join(OUT, "coldstart.json");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

if (!READ) {
	const [A, T] = args;
	if (!A || !T) { console.error("usage: node coldstart.mjs <artery url> <ts url> [--rounds N] [--out DIR]"); process.exit(1); }
	const index = await (await fetch(A + "/")).text();
	const slug = index.match(/href="\/post\/([^"]+)"/)[1];
	const apps = {
		artery: { base: A, dir: "artery", cmd: ["npx", "artery", "deploy"], env: { BLOG_D1_ID: process.env.BLOG_D1_ID_ARTERY } },
		ts: { base: T, dir: "ts", cmd: ["npm", "run", "deploy"], env: { BLOG_D1_ID: process.env.BLOG_D1_ID_TS } },
	};
	const probes = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")).probes : [];
	for (let round = 1; round <= ROUNDS; round++) {
		const p = round % 2 ? "/hello" : `/post/${slug}`;
		const order = round % 2 ? ["artery", "ts"] : ["ts", "artery"];
		const deployed = {};
		for (const app of order) {
			const a = apps[app];
			const r = spawnSync(a.cmd[0], a.cmd.slice(1), { cwd: path.join(here, a.dir), env: { ...process.env, ...a.env }, encoding: "utf8" });
			const text = r.stdout + r.stderr;
			const version = text.match(/Current Version ID: ([0-9a-f-]+)/)?.[1];
			const startup = Number(text.match(/Worker Startup Time: (\d+) ms/)?.[1]);
			if (r.status !== 0 || !version) { console.error(text); process.exit(1); }
			deployed[app] = { version, deployStartupMs: startup };
		}
		await sleep(30000); // let the new versions reach the edge
		for (const app of order) {
			const t0 = performance.now();
			const at = new Date().toISOString();
			const res = await fetch(apps[app].base + p);
			await res.arrayBuffer();
			const ms = performance.now() - t0;
			probes.push({ round, app, path: p, at, status: res.status, clientMs: Number(ms.toFixed(1)), ...deployed[app] });
			console.log(`round ${round} ${app.padEnd(6)} ${p.slice(0, 20).padEnd(20)} ${res.status} ${ms.toFixed(0)} ms here, version ${deployed[app].version}, deploy says startup ${deployed[app].deployStartupMs} ms`);
		}
	}
	fs.mkdirSync(OUT, { recursive: true });
	fs.writeFileSync(file, JSON.stringify({ probes }, null, 2) + "\n");
	console.log(`probes in ${file}; run with --read once analytics catch up`);
	process.exit(0);
}

// --read: each probe's invocation, found by version and time.
const account = process.env.CLOUDFLARE_ACCOUNT_ID;
if (!account) { console.error("set CLOUDFLARE_ACCOUNT_ID"); process.exit(1); }
const token = process.env.CLOUDFLARE_API_TOKEN
	?? JSON.parse(fs.readFileSync(path.join(os.homedir(), ".config/cloudflare/config/default.json"), "utf8")).oauth_token;
const query = `query ($account: String!, $version: String!, $since: Time!, $until: Time!) {
	viewer { accounts(filter: { accountTag: $account }) {
		rows: workersInvocationsAdaptive(limit: 10, filter: { scriptVersion: $version, datetime_geq: $since, datetime_leq: $until }) {
			dimensions { scriptName eventType }
			sum { requests }
			quantiles { cpuTimeP50 wallTimeP50 startupCpuTimeUsP50 memoryUsageBytesP50 wasmMemoryBytesP50 }
		}
	} }
}`;
const data = JSON.parse(fs.readFileSync(file, "utf8"));
for (const p of data.probes) {
	const t = new Date(p.at).getTime();
	const iso = (ms) => new Date(ms).toISOString().replace(/\.\d+Z$/, "Z");
	const res = await fetch("https://api.cloudflare.com/client/v4/graphql", {
		method: "POST",
		headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
		body: JSON.stringify({ query, variables: { account, version: p.version, since: iso(t - 5000), until: iso(t + 15000) } }),
	});
	const body = await res.json();
	if (body.errors?.length) throw new Error(JSON.stringify(body.errors));
	p.analytics = body.data.viewer.accounts[0].rows;
	const row = p.analytics.find((r) => r.dimensions.eventType === "fetch");
	const q = row?.quantiles;
	console.log(`round ${String(p.round).padStart(2)} ${p.app.padEnd(6)} ${p.path.slice(0, 12).padEnd(12)}`,
		row ? `requests ${row.sum.requests}, CPU ${(q.cpuTimeP50 / 1000).toFixed(2)} ms, startup CPU ${(q.startupCpuTimeUsP50 / 1000).toFixed(2)} ms, wall ${(q.wallTimeP50 / 1000).toFixed(2)} ms` : "no data yet",
		`| here ${p.clientMs} ms`);
}
fs.writeFileSync(file, JSON.stringify(data, null, 2) + "\n");
