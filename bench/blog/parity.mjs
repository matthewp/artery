// Checks that the two apps answer alike: same status, same content type (ignoring case and
// spaces: Hono writes charset=UTF-8, Artery charset=utf-8) and the same body bytes, for every route.
//   node parity.mjs <artery base URL> <ts base URL>
// Covers /hello, /, every post on the index page, a missing post, POST /api/posts (one new
// draft, a duplicate and four invalid bodies), and a comment thread over WebSockets (history,
// a comment fanned out to two sockets, a refused comment). Exits 1 on any difference.
const [A, T] = process.argv.slice(2);
if (!A || !T) { console.error("usage: node parity.mjs <artery url> <ts url>"); process.exit(1); }
const run = Date.now().toString(36);
let bad = 0, checked = 0;

async function http(base, path, init) {
	const res = await fetch(base + path, init);
	return { status: res.status, type: (res.headers.get("content-type") ?? "").toLowerCase().replaceAll(" ", ""), body: Buffer.from(await res.arrayBuffer()) };
}
function firstDiff(a, b) {
	let i = 0;
	while (i < a.length && i < b.length && a[i] === b[i]) i++;
	return i;
}
async function same(label, path, init) {
	const [a, t] = await Promise.all([http(A, path, init), http(T, path, init)]);
	checked++;
	if (a.status === t.status && a.type === t.type && a.body.equals(t.body)) return a;
	bad++;
	console.log(`DIFFERENT ${label}: artery ${a.status} ${a.type} ${a.body.length} B | ts ${t.status} ${t.type} ${t.body.length} B`);
	const i = firstDiff(a.body, t.body);
	console.log(`  first difference at byte ${i}:\n  artery: ${JSON.stringify(a.body.subarray(Math.max(0, i - 80), i + 80).toString())}\n  ts:     ${JSON.stringify(t.body.subarray(Math.max(0, i - 80), i + 80).toString())}`);
	return a;
}

await same("GET /hello", "/hello");
const index = await same("GET /", "/");
const slugs = [...index.body.toString().matchAll(/href="\/post\/([^"]+)"/g)].map((m) => m[1]);
if (slugs.length !== 50) { bad++; console.log(`index page lists ${slugs.length} posts, not 50`); }
for (const s of slugs) await same(`GET /post/${s}`, `/post/${s}`);
await same("GET /post/no-such-post", "/post/no-such-post");

const post = (body) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const ok = { title: `Parity check ${run}`, author: "Parity Bot", summary: "Made by parity.mjs.", body: "# Hello\n\nA *draft*.\n" };
await same("POST /api/posts (new)", "/api/posts", post(ok));
await same("POST /api/posts (duplicate)", "/api/posts", post(ok));
await same("POST /api/posts (blank title)", "/api/posts", post({ ...ok, title: "   " }));
await same("POST /api/posts (long author)", "/api/posts", post({ ...ok, title: `x ${run}`, author: "a".repeat(61) }));
await same("POST /api/posts (no slug)", "/api/posts", post({ ...ok, title: "!!!" }));
await same("POST /api/posts (empty body)", "/api/posts", post({ ...ok, title: `y ${run}`, body: "" }));

// Comments: two sockets on a fresh thread. Each collects what it's sent.
function open(base, slug) {
	return new Promise((resolve, reject) => {
		const ws = new WebSocket(base.replace(/^http/, "ws") + `/post/${slug}/live`);
		const got = [];
		const waiters = [];
		ws.onmessage = (e) => { got.push(String(e.data)); while (waiters.length && waiters[0].n <= got.length) waiters.shift().resolve(); };
		ws.onerror = (e) => reject(new Error(`websocket to ${base}: ${e.message ?? "error"}`));
		ws.onopen = () => resolve({
			ws, got,
			wait: (n) => n <= got.length ? Promise.resolve() : Promise.race([
				new Promise((r) => waiters.push({ n, resolve: r })),
				new Promise((_, rej) => setTimeout(() => rej(new Error(`timed out waiting for message ${n} from ${base}`)), 5000)),
			]),
		});
	});
}
async function thread(base) {
	const slug = `parity-${run}`;
	const x = await open(base, slug), y = await open(base, slug);
	await x.wait(1); await y.wait(1);
	x.ws.send(JSON.stringify({ author: "Ada", text: "First <b>comment</b> & \"quotes\"" }));
	await x.wait(2); await y.wait(2);
	y.ws.send(JSON.stringify({ author: "", text: "nobody" }));
	y.ws.send("not json");
	await y.wait(4);
	x.ws.close(); y.ws.close();
	const z = await open(base, slug);
	await z.wait(1);
	z.ws.close();
	return { x: x.got, y: y.got, z: z.got };
}
const [ta, tt] = await Promise.all([thread(A), thread(T)]);
checked++;
if (JSON.stringify(ta) !== JSON.stringify(tt)) {
	bad++;
	console.log(`DIFFERENT comments:\n  artery: ${JSON.stringify(ta)}\n  ts:     ${JSON.stringify(tt)}`);
}
console.log(`${checked - bad}/${checked} checks the same${bad ? `, ${bad} DIFFERENT` : ""}`);
process.exit(bad ? 1 : 0);
