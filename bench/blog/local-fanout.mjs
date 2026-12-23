// Local only: how the comment thread's CPU splits into a fixed cost per message and a cost per
// connected socket. Cloudflare reports a Durable Object's CPU in whole milliseconds, too coarse
// to see that. Runs against both apps under ./local.sh and reads the CPU time of each app's
// workerd process (/proc/<pid>/task/*/schedstat) around a batch of comments, once with 1
// socket on the thread and once with 100.
//   ./local.sh && node local-fanout.mjs [messages]       (default 400)
import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const M = Number(process.argv[2] ?? 400);
const here = path.dirname(new URL(import.meta.url).pathname);
const APPS = [["artery", "http://localhost:8852", 8852], ["ts", "http://localhost:8851", 8851]];

// The workerd serving `port` from this checkout.
function workerd(port) {
	const ps = execSync("ps -eo pid,args", { encoding: "utf8" }).split("\n");
	const row = ps.find((l) => l.includes(path.join(here, "")) && l.includes("workerd serve") && l.includes(`localhost:${port}`));
	if (!row) throw new Error(`no workerd on :${port} from ${here} (run ./local.sh)`);
	return Number(row.trim().split(/\s+/)[0]);
}
const cpuNs = (pid) => fs.readdirSync(`/proc/${pid}/task`)
	.reduce((sum, t) => sum + Number(fs.readFileSync(`/proc/${pid}/task/${t}/schedstat`, "utf8").split(" ")[0]), 0);

function socket(base, slug) {
	return new Promise((resolve, reject) => {
		const ws = new WebSocket(base.replace(/^http/, "ws") + `/post/${slug}/live`);
		const s = { ws, count: 0, onCount: null };
		ws.onmessage = () => { s.count++; s.onCount?.(); };
		ws.onerror = () => reject(new Error(`websocket to ${base} failed`));
		ws.onopen = () => resolve(s);
	});
}
const until = (s, n) => s.count >= n ? Promise.resolve() : new Promise((r) => { s.onCount = () => { if (s.count >= n) { s.onCount = null; r(); } }; });

const results = [];
for (const k of [1, 100]) {
	for (const [app, base, port] of APPS) {
		const pid = workerd(port);
		const slug = `fanout-${k}-${Date.now().toString(36)}`;
		const list = [];
		for (let i = 0; i < k; i++) list.push(await socket(base, slug));
		await Promise.all(list.map((s) => until(s, 1)));
		let sent = 1;
		const send = async (text) => {
			list[0].ws.send(JSON.stringify({ author: "Local", text }));
			sent++;
			await Promise.all(list.map((s) => until(s, sent)));
		};
		for (let i = 0; i < 50; i++) await send(`warm-up ${i}`);
		const c0 = cpuNs(pid), t0 = performance.now();
		for (let i = 0; i < M; i++) await send(`Comment ${i}: the quick brown fox jumps over the lazy dog.`);
		const perMessageUs = (cpuNs(pid) - c0) / M / 1000;
		const wallMs = (performance.now() - t0) / M;
		for (const s of list) s.ws.close();
		results.push({ app, sockets: k, messages: M, workerdCpuUsPerMessage: Number(perMessageUs.toFixed(1)), clientMsPerMessage: Number(wallMs.toFixed(2)) });
		console.log(`${app.padEnd(6)} ${String(k).padStart(3)} sockets: ${perMessageUs.toFixed(0)} µs workerd CPU per message`);
		await new Promise((r) => setTimeout(r, 1000));
	}
}
for (const [app] of APPS) {
	const [one, many] = [1, 100].map((k) => results.find((r) => r.app === app && r.sockets === k).workerdCpuUsPerMessage);
	console.log(`${app.padEnd(6)} fixed ~${(one - (many - one) / 99).toFixed(0)} µs per message, ~${((many - one) / 99).toFixed(1)} µs per socket`);
}
console.log(JSON.stringify(results));
