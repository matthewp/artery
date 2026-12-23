// The TypeScript half of the blog benchmark (bench/blog): the same blog as ../artery, written
// the way Workers usually are. Hono for routing, its html`` helper for templates, marked for
// Markdown, zod for validating JSON, and a Durable Object with the WebSocket hibernation API
// for each post's comments. Every route answers with the same bytes as the Artery version.
import { DurableObject } from "cloudflare:workers";
import { zValidator } from "@hono/zod-validator";
import { Hono } from "hono";
import { html, raw } from "hono/html";
import { marked } from "marked";
import { z } from "zod";

type Env = { DB: D1Database };
// The Worker's own Durable Object class, reached through ctx.exports (no binding needed).
type Exports = { Comments: DurableObjectNamespace<Comments> };

const app = new Hono<{ Bindings: Env }>();

// --- Templates ---------------------------------------------------------------------------

const layout = (title: string, content: unknown) =>
	html`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${title} - Field Notes</title></head><body><header><a href="/">Field Notes</a></header>${content}</body></html>`;

type Item = { slug: string; title: string; author: string; published_on: string; summary: string };

const indexPage = (posts: Item[]) => html`<main>
  <h1>Latest posts</h1>
  <ul class="posts">${posts.map((p) => html`<li><a href="/post/${p.slug}">${p.title}</a> <span class="by">by ${p.author}, ${p.published_on}</span><p>${p.summary}</p></li>`)}</ul>
</main>`;

const postPage = (p: { title: string; author: string; published_on: string }, body: string) => html`<main>
  <article>
    <h1>${p.title}</h1>
    <p class="by">by ${p.author}, ${p.published_on}</p>
    ${raw(body)}
  </article>
  <section id="comments"><h2>Comments</h2><ol id="log"></ol></section>
</main>
<script>
  const ws = new WebSocket(location.href.replace(/^http/, "ws") + "/live");
  ws.onmessage = (e) => { const li = document.createElement("li"); li.textContent = e.data; document.getElementById("log").append(li); };
</script>`;

const missingPage = (slug: string) => html`<main><h1>Not found</h1><p>No post is called ${slug}.</p></main>`;

// --- Routes ------------------------------------------------------------------------------

app.get("/hello", (c) => c.text("Hello, world!\n"));

app.get("/", async (c) => {
	const { results } = await c.env.DB.prepare(
		"SELECT slug, title, author, published_on, summary FROM posts WHERE published_on IS NOT NULL ORDER BY published_on DESC, id DESC LIMIT 50",
	).all<Item>();
	return c.html(layout("Latest posts", indexPage(results)));
});

app.get("/post/:slug", async (c) => {
	const slug = c.req.param("slug");
	const post = await c.env.DB.prepare(
		"SELECT title, author, published_on, body FROM posts WHERE slug = ? AND published_on IS NOT NULL",
	).bind(slug).first<{ title: string; author: string; published_on: string; body: string }>();
	if (!post) return c.html(layout("Not found", missingPage(slug)), 404);
	const body = await marked.parse(post.body);
	return c.html(layout(post.title, postPage(post, body)));
});

app.get("/post/:slug/live", (c) => {
	if (c.req.header("upgrade")?.toLowerCase() !== "websocket") return c.text("Upgrade Required\n", 426);
	return (c.executionCtx.exports as Exports).Comments.getByName(c.req.param("slug")).fetch(c.req.raw);
});

const NewPost = z.object({
	title: z.string().trim().min(1, "title must be 1-120 characters").max(120, "title must be 1-120 characters"),
	author: z.string().trim().min(1, "author must be 1-60 characters").max(60, "author must be 1-60 characters"),
	summary: z.string().trim().max(300, "summary must be at most 300 characters"),
	body: z.string().min(1, "body must be 1-100000 characters").max(100000, "body must be 1-100000 characters"),
});

/** A title as a URL slug: lowercase letters and digits, other runs one "-", at most 60. */
const slugify = (title: string) =>
	title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60).replace(/-+$/, "");

app.post(
	"/api/posts",
	zValidator("json", NewPost, (result, c) => {
		if (!result.success) return c.json({ error: result.error.issues[0].message }, 400);
	}),
	async (c) => {
		const input = c.req.valid("json");
		const slug = slugify(input.title);
		if (!slug) return c.json({ error: "title needs a letter or a digit" }, 400);
		const r = await c.env.DB.prepare(
			"INSERT INTO posts (slug, title, author, summary, body) VALUES (?, ?, ?, ?, ?) ON CONFLICT (slug) DO NOTHING",
		).bind(slug, input.title, input.author, input.summary, input.body).run();
		if (r.meta.changes === 0) return c.json({ error: `a post called ${slug} already exists` }, 409);
		return c.json({ id: r.meta.last_row_id, slug, status: "draft" }, 201);
	},
);

export default app;

// --- Comments ----------------------------------------------------------------------------

const CommentIn = z.object({ author: z.string().trim(), text: z.string().trim() });

/** One post's comment thread: comments in SQLite, each new one sent to every socket. */
export class Comments extends DurableObject<Env> {
	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS comments (id INTEGER PRIMARY KEY, author TEXT NOT NULL, text TEXT NOT NULL)");
	}

	async fetch(request: Request) {
		const [client, server] = Object.values(new WebSocketPair());
		this.ctx.acceptWebSocket(server);
		const recent = this.ctx.storage.sql
			.exec("SELECT id, author, text FROM (SELECT id, author, text FROM comments ORDER BY id DESC LIMIT 20) ORDER BY id")
			.toArray();
		server.send(JSON.stringify(recent));
		return new Response(null, { status: 101, webSocket: client });
	}

	async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
		let input;
		try {
			input = CommentIn.parse(JSON.parse(typeof message === "string" ? message : new TextDecoder().decode(message)));
		} catch {
			ws.send(JSON.stringify({ error: 'a comment is {"author", "text"}' }));
			return;
		}
		const { author, text } = input;
		if (!author || author.length > 60 || !text || text.length > 2000) {
			ws.send(JSON.stringify({ error: "author must be 1-60 characters and text 1-2000" }));
			return;
		}
		const { id } = this.ctx.storage.sql.exec<{ id: number }>("INSERT INTO comments (author, text) VALUES (?, ?) RETURNING id", author, text).one();
		const out = JSON.stringify({ id, author, text });
		for (const socket of this.ctx.getWebSockets()) socket.send(out);
	}

	async webSocketClose(ws: WebSocket, code: number, reason: string) {
		ws.close(code, reason);
	}
}
