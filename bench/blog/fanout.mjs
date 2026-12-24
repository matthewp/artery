// The comment fan-out alone, for any number of deployed builds side by side: the way to tell a
// change in a build from a change in where its Durable Object happens to run. Every build gets
// several comment threads (each its own object, so likely its own machine), each with the same
// number of sockets; comments then go round all the threads of all the builds in turn, each sent
// once every socket on its thread has the one before. fanout-cpu.mjs reads the CPU afterwards.
//   node fanout.mjs old=https://a.example new=https://b.example ts=https://c.example \
//        [--n 300] [--clients 100] [--threads 3] [--label run] [--out DIR]
// Appends the window to DIR/fanout.json and writes DIR/fanout-<label>.csv (one row per comment:
// when it was sent and how long until its thread's last socket had it, from this machine).
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const opt = (name, fallback) => {
	const i = args.indexOf(`--${name}`);
	return i >= 0 ? args.splice(i, 2)[1] : fallback;
};
const N = Number(opt("n", 300)); // comments per thread
const CLIENTS = Number(opt("clients", 100)); // sockets per thread
const THREADS = Number(opt("threads", 3)); // threads (objects) per build
const LABEL = opt("label", `c${CLIENTS}`);
const OUT = opt("out", path.join(path.dirname(new URL(import.meta.url).pathname), "results", `${new Date().toISOString().slice(0, 10)}-do`));
const BUILDS = args.map((a) => a.split(/=(.*)/s).slice(0, 2));
if (!BUILDS.length || BUILDS.some(([name, url]) => !name || !/^https?:/.test(url ?? ""))) {
	console.error("usage: node fanout.mjs <name>=<base URL> ... [--n 300] [--clients 100] [--threads 3] [--label run] [--out DIR]");
	process.exit(1);
}
const run = Date.now().toString(36);
fs.mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function socket(base, slug, i) {
	return new Promise((resolve, reject) => {
		// ?s= numbers the thread's sockets; the apps ignore it, and it shows in each connection's log event.
		const ws = new WebSocket(base.replace(/^http/, "ws") + `/post/${slug}/live?s=${i}`);
		const s = { ws, count: 0, onCount: null };
		ws.onmessage = () => { s.count++; s.onCount?.(); };
		ws.onerror = () => reject(new Error(`websocket to ${base} failed`));
		ws.onopen = () => resolve(s);
	});
}
const until = (s, n) => s.count >= n ? Promise.resolve() : new Promise((r) => { s.onCount = () => { if (s.count >= n) { s.onCount = null; r(); } }; });

// A thread: one object, CLIENTS sockets on it (connected ten at a time), each with the history.
const threads = [];
for (let t = 0; t < THREADS; t++) {
	for (const [build, base] of BUILDS) {
		const slug = `fanout-${run}-${LABEL}-${t}`;
		const sockets = [];
		while (sockets.length < CLIENTS) {
			const batch = Array.from({ length: Math.min(10, CLIENTS - sockets.length) }, (_, k) => socket(base, slug, sockets.length + k));
			sockets.push(...await Promise.all(batch));
		}
		await Promise.all(sockets.map((s) => until(s, 1)));
		threads.push({ build, base, slug, thread: t, sockets, sent: 1 });
	}
}
console.log(`${threads.length} threads connected (${BUILDS.length} builds x ${THREADS}), ${CLIENTS} sockets each`);

async function comment(th, text) {
	const t0 = performance.now();
	th.sockets[0].ws.send(JSON.stringify({ author: "Load Bot", text }));
	th.sent++;
	await Promise.all(th.sockets.map((s) => until(s, th.sent)));
	return performance.now() - t0;
}
for (let w = 0; w < 5; w++) for (const th of threads) await comment(th, `warm-up ${w}`); // outside the window
await sleep(2000);

const rows = ["label,build,thread,i,sent_at,total_ms"];
const start = new Date();
for (let i = 0; i < N; i++) {
	// Who goes first moves on by one each round.
	for (let k = 0; k < threads.length; k++) {
		const th = threads[(i + k) % threads.length];
		const at = new Date().toISOString();
		const ms = await comment(th, `Comment ${i} from fanout.mjs: the quick brown fox jumps over the lazy dog.`);
		rows.push(`${LABEL},${th.build},${th.thread},${i},${at},${ms.toFixed(2)}`);
	}
}
const end = new Date();
await sleep(2000);
for (const th of threads) for (const s of th.sockets) s.ws.close();

const file = path.join(OUT, "fanout.json");
const prior = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : [];
const window = {
	label: LABEL, start: start.toISOString(), end: end.toISOString(), n: N, clients: CLIENTS,
	builds: Object.fromEntries(BUILDS), threads: threads.map((th) => ({ build: th.build, thread: th.thread, slug: th.slug })),
};
fs.writeFileSync(file, JSON.stringify([...prior.filter((w) => w.label !== LABEL), window], null, 2) + "\n");
fs.writeFileSync(path.join(OUT, `fanout-${LABEL}.csv`), rows.join("\n") + "\n");
console.log(`${LABEL}: ${N} comments per thread to ${CLIENTS} sockets, ${((end - start) / 1000).toFixed(0)} s; window in ${file}`);
await sleep(500);
process.exit(0);
