// Writes seed/migrations/0001_seed.sql (applied with cf d1 migrations apply): the schema and 60 published posts, the same for both apps. Each post
// body is ~20 KB of Markdown made from a fixed pseudo-random sequence (no Math.random), using
// headings, paragraphs, emphasis, inline code, links, lists, fenced code and blockquotes:
// the subset both renderers (marked, Blood's md) turn into the same HTML.
//   node seed/seed.mjs [posts]      (default 60)
import fs from "node:fs";
fs.mkdirSync(new URL("./migrations/", import.meta.url), { recursive: true });

const POSTS = Number(process.argv[2] ?? 60);
let state = 0x2545f491;
const rand = () => ((state = (Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x6d2b79f5) >>> 0) / 2 ** 32);
const pick = (xs) => xs[Math.floor(rand() * xs.length)];
const int = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));

const WORDS = `river stone lantern harbor meadow copper signal garden winter orchard canyon ember
	thread compass ledger window island market bridge circuit glacier violet hollow summit
	quiet amber field marble forest runner beacon cedar delta engine fable granite heron
	inkwell juniper kettle lattice mantle north oxide pepper quarry rafter saddle timber
	umber valley willow yonder zephyr anchor basin cobalt dune echo fern grove hearth
	ivory jasper kiln loom mesa nectar opal pine quill reed slate tundra vessel wharf`.split(/\s+/);
const AUTHORS = ["Ada Byrne", "Bo Okafor", "Chen Liu", "Dara Novak", "Eli Haas", "Femi Adeyemi", "Gia Russo", "Hal Moreno"];
const LANGS = ["js", "sql", "sh", "python", "rust"];

const words = (n) => Array.from({ length: n }, () => pick(WORDS)).join(" ");
const cap = (s) => s[0].toUpperCase() + s.slice(1);
const sentence = () => {
	let parts = [];
	for (let i = 0, n = int(6, 16); i < n; i++) {
		const r = rand();
		const w = pick(WORDS);
		if (r < 0.05) parts.push(`*${w}*`);
		else if (r < 0.08) parts.push(`**${w} ${pick(WORDS)}**`);
		else if (r < 0.11) parts.push("`" + `${w}_${int(1, 99)}()` + "`");
		else if (r < 0.13) parts.push(`[${w} ${pick(WORDS)}](https://example.com/${w}/${int(1, 999)})`);
		else parts.push(w);
	}
	parts[0] = /^[a-z]/.test(parts[0]) ? cap(parts[0]) : parts[0];
	return parts.join(" ") + pick([".", ".", ".", "?", "!"]);
};
const paragraph = () => Array.from({ length: int(3, 6) }, sentence).join(" ");
const code = (lang) => {
	const lines = [];
	for (let i = 0, n = int(3, 9); i < n; i++) {
		const a = pick(WORDS), b = pick(WORDS);
		lines.push(lang === "sql" ? `SELECT ${a}, ${b} FROM ${pick(WORDS)} WHERE id < ${int(1, 500)};`
			: lang === "sh" ? `${a} --${b} ${int(1, 64)} | sort > ${pick(WORDS)}.txt`
			: lang === "python" ? `${"    ".repeat(i ? 1 : 0)}${a}_${b} = [x * ${int(2, 9)} for x in range(${int(3, 30)})]`
			: lang === "rust" ? `${"    ".repeat(i ? 1 : 0)}let ${a}: Vec<u32> = (0..${int(3, 30)}).map(|x| x + ${int(1, 9)}).collect();`
			: `${"  ".repeat(i ? 1 : 0)}const ${a} = ${b}.map((x) => x < ${int(1, 99)} && x > ${int(0, 9)});`);
	}
	return "```" + lang + "\n" + lines.join("\n") + "\n```";
};
const list = (ordered) => Array.from({ length: int(3, 6) }, (_, i) => `${ordered ? `${i + 1}.` : "-"} ${sentence()}`).join("\n");
const quote = () => Array.from({ length: int(1, 3) }, () => `> ${sentence()}`).join("\n");

function body(target) {
	const blocks = [paragraph()];
	let size = blocks[0].length;
	while (size < target) {
		const r = rand();
		let b = r < 0.12 ? `## ${cap(words(int(2, 5)))}`
			: r < 0.2 ? `### ${cap(words(int(2, 4)))}`
			: r < 0.55 ? paragraph()
			: r < 0.67 ? list(false)
			: r < 0.75 ? list(true)
			: r < 0.88 ? code(pick(LANGS))
			: quote();
		// Two lists of a kind in a row would be one loose list, which marked writes as
		// <li><p> and CommonMark as <li>\n<p>: put a paragraph between them.
		const kind = (x) => (x.startsWith("- ") ? "ul" : /^1\. /.test(x) ? "ol" : "");
		if (kind(b) && kind(b) === kind(blocks.at(-1))) b = paragraph();
		blocks.push(b);
		size += b.length + 2;
	}
	return blocks.join("\n\n") + "\n";
}

const sql = (s) => `'${s.replaceAll("'", "''")}'`;
const out = [
	"CREATE TABLE posts (id INTEGER PRIMARY KEY, slug TEXT NOT NULL UNIQUE, title TEXT NOT NULL, author TEXT NOT NULL, summary TEXT NOT NULL DEFAULT '', body TEXT NOT NULL, published_on TEXT);",
	"CREATE INDEX posts_by_date ON posts (published_on);",
];
for (let i = 1; i <= POSTS; i++) {
	// Titles and summaries carry characters the templates must escape (& < > " ').
	const title = `${cap(words(int(2, 5)))}${i % 7 === 0 ? " & the <" + pick(WORDS) + ">" : ""}${i % 5 === 0 ? `: "${pick(WORDS)}" isn't ${pick(WORDS)}` : ""}`;
	const slug = `post-${String(i).padStart(3, "0")}-${title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")}`.slice(0, 60).replace(/-+$/, "");
	const summary = `${cap(words(int(12, 30)))}${i % 3 === 0 ? " - with notes on O'Neil & co." : "."}`;
	const day = new Date(Date.UTC(2026, 0, 1) + (i - 1) * 86400000 * 5).toISOString().slice(0, 10);
	out.push(`INSERT INTO posts (id, slug, title, author, summary, body, published_on) VALUES (${i}, ${sql(slug)}, ${sql(title)}, ${sql(pick(AUTHORS))}, ${sql(summary)}, ${sql(body(20000))}, ${sql(day)});`);
}
fs.writeFileSync(new URL("./migrations/0001_seed.sql", import.meta.url), out.join("\n") + "\n");
console.log(`seed/migrations/0001_seed.sql: ${POSTS} posts, ${fs.statSync(new URL("./migrations/0001_seed.sql", import.meta.url)).size} bytes`);
