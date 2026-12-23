// Load for the deployed blog apps. Each route runs as its own time window; inside a window the
// two apps take turns (one request to each at a time, two such pairs in flight), so neither gets
// a quieter minute than the other. cpu.mjs then asks Cloudflare's analytics for each window.
//   node load.mjs <artery base URL> <ts base URL> [--n 1200] [--routes hello,index,post,create,comments] [--clients 100] [--out DIR]
// Writes DIR/windows.json (each window's start and end) and DIR/client.csv (one row per request:
// client-side time to first byte and total, from this machine: secondary to the CPU numbers).
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const opt = (name, fallback) => {
	const i = args.indexOf(`--${name}`);
	return i >= 0 ? args.splice(i, 2)[1] : fallback;
};
const N = Number(opt("n", 1200));
const CLIENTS = Number(opt("clients", 100)); // sockets on the comment thread
const ROUTES = opt("routes", "hello,index,post,create,comments").split(",");
const OUT = opt("out", path.join(path.dirname(new URL(import.meta.url).pathname), "results", new Date().toISOString().slice(0, 10)));
const [A, T] = args;
if (!A || !T) { console.error("usage: node load.mjs <artery url> <ts url> [--n 1200] [--routes ...] [--out DIR]"); process.exit(1); }
const APPS = [["artery", A], ["ts", T]];
const LANES = 2;
const run = Date.now().toString(36);
fs.mkdirSync(OUT, { recursive: true });

// The seeded posts' slugs, from the index page (the same on both apps).
const index = await (await fetch(A + "/")).text();
const SLUGS = [...index.matchAll(/href="\/post\/([^"]+)"/g)].map((m) => m[1]).slice(0, 10);
const draft = (i, app) => JSON.stringify({
	title: `Load ${run} ${app} ${i}`,
	author: "Load Bot",
	summary: "A draft from load.mjs.",
	body: "# A draft\n\nSome *Markdown* with a [link](https://example.com/) and a list:\n\n- one\n- two\n",
});
const REQUESTS = {
	hello: () => ({ path: "/hello" }),
	index: () => ({ path: "/" }),
	post: (i) => ({ path: `/post/${SLUGS[i % SLUGS.length]}` }),
	create: (i, app) => ({ path: "/api/posts", init: { method: "POST", headers: { "content-type": "application/json" }, body: draft(i, app) } }),
};

const rows = ["route,app,i,status,ttfb_ms,total_ms"];
async function one(route, app, base, i) {
	const { path: p, init } = REQUESTS[route](i, app);
	const t0 = performance.now();
	try {
		const res = await fetch(base + p, init);
		const t1 = performance.now();
		await res.arrayBuffer();
		const t2 = performance.now();
		rows.push(`${route},${app},${i},${res.status},${(t1 - t0).toFixed(2)},${(t2 - t0).toFixed(2)}`);
		return res.status;
	} catch (e) {
		rows.push(`${route},${app},${i},0,,`);
		return 0;
	}
}

const windows = [];
async function httpWindow(route) {
	const okStatus = route === "create" ? 201 : 200;
	for (let i = 0; i < 10; i++) for (const [app, base] of APPS) await one(route, `${app}-warm`, base, -1 - i); // warm-up, outside the window
	rows.splice(rows.length - 20, 20);
	await sleep(2000);
	const start = new Date();
	let next = 0;
	const errors = { artery: 0, ts: 0 };
	async function lane() {
		while (next < N) {
			const i = next++;
			const order = i % 2 ? [...APPS].reverse() : APPS; // alternate who goes first
			const st = await Promise.all(order.map(([app, base]) => one(route, app, base, i).then((s) => [app, s])));
			for (const [app, s] of st) if (s !== okStatus) errors[app]++;
		}
	}
	await Promise.all(Array.from({ length: LANES }, lane));
	const end = new Date();
	windows.push({ route, kind: "http", start: start.toISOString(), end: end.toISOString(), n: N });
	console.log(`${route.padEnd(8)} ${N} requests per app, errors artery ${errors.artery} ts ${errors.ts}, ${((end - start) / 1000).toFixed(0)} s`);
}

// Comments: 100 sockets (--clients) on each app's thread; one of them sends N comments, each
// sent once every socket has the one before. The window holds only those messages'
// invocations. With --clients other than 100 the window is called comments-<clients>.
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
async function commentsWindow() {
	const slug = `bench-${run}`;
	const rooms = {};
	for (const [app, base] of APPS) {
		const list = [];
		for (let i = 0; i < CLIENTS; i++) list.push(await socket(base, slug));
		await Promise.all(list.map((s) => until(s, 1))); // each got the history
		rooms[app] = list;
	}
	// Warm-up messages, outside the window.
	let sent = 1;
	for (let w = 0; w < 5; w++, sent++) {
		for (const [app] of APPS) {
			rooms[app][0].ws.send(JSON.stringify({ author: "Load Bot", text: `warm-up ${w}` }));
			await Promise.all(rooms[app].map((s) => until(s, sent + 1)));
		}
	}
	await sleep(2000);
	const start = new Date();
	for (let i = 0; i < N; i++, sent++) {
		const order = i % 2 ? [...APPS].reverse() : APPS;
		for (const [app] of order) {
			const t0 = performance.now();
			rooms[app][0].ws.send(JSON.stringify({ author: "Load Bot", text: `Comment ${i} from load.mjs: the quick brown fox jumps over the lazy dog.` }));
			await Promise.all(rooms[app].map((s) => until(s, sent + 1)));
			rows.push(`comments,${app},${i},101,,${(performance.now() - t0).toFixed(2)}`);
		}
	}
	const end = new Date();
	await sleep(2000);
	for (const app in rooms) for (const s of rooms[app]) s.ws.close();
	const route = CLIENTS === 100 ? "comments" : `comments-${CLIENTS}`;
	rows.splice(0, rows.length, rows[0], ...rows.slice(1).map((r) => r.replace(/^comments,/, `${route},`)));
	windows.push({ route, kind: "object", start: start.toISOString(), end: end.toISOString(), n: N, clients: CLIENTS });
	console.log(`comments ${N} messages per app to ${CLIENTS} sockets, ${((end - start) / 1000).toFixed(0)} s`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
for (const route of ROUTES) {
	if (route.startsWith("comments")) await commentsWindow();
	else await httpWindow(route);
	await sleep(5000);
}
const prior = fs.existsSync(path.join(OUT, "windows.json")) ? JSON.parse(fs.readFileSync(path.join(OUT, "windows.json"), "utf8")) : [];
fs.writeFileSync(path.join(OUT, "windows.json"), JSON.stringify([...prior.filter((w) => !windows.some((x) => x.route === w.route)), ...windows], null, 2) + "\n");
// Rows from an earlier run of the same routes are replaced.
const csv = path.join(OUT, "client.csv");
const kept = fs.existsSync(csv) ? fs.readFileSync(csv, "utf8").trim().split("\n").slice(1).filter((r) => !windows.some((w) => w.route === r.split(",")[0])) : [];
fs.writeFileSync(csv, [rows[0], ...kept, ...rows.slice(1)].join("\n") + "\n");
console.log(`windows in ${path.join(OUT, "windows.json")}; run cpu.mjs once analytics catch up (a few minutes)`);
process.exit(0);
