// The JavaScript side of an Artery Worker. It runs a Blood module built with
// `--target wasm32-unknown-unknown --emit cdylib` that exports `artery_handle(req: [u8]) -> u32`
// (which asks `artery_go` whether to go on once it knows the route) and imports `env.artery_*` (artery_host/host.blood).
// The module gets a request's method, URL and (for routes that read it) body; its headers stay
// here, and the module asks for one when it reads it (artery_req_header, synchronous), as do
// `request.cf` values (artery_req_cf).
// Each request gets an instance to itself; the instance goes back to a small pool afterwards.
// Imports that wait on the Worker (KV, D1, R2, fetch) are JSPI-suspending, so a route that may
// wait runs the export through WebAssembly.promising; one known not to wait calls it directly.
// Costs measured on Cloudflare and workerd are in DESIGN.md ("The Worker side").

const enc = new TextEncoder();
const dec = new TextDecoder();
const POOL_MAX = 16;
const MEMORY_MAX = 16 * 1024 * 1024;
const WARM_TIMES = 1;
const SYNC_AFTER = 2;
const NEVER_SYNC = -1;
const NEEDS_JSPI = new Error("artery: this request waits on the Worker; running it again under JSPI");
const RETRY = Symbol("retry under JSPI");
const waited = (e) => e === NEEDS_JSPI || (WebAssembly.SuspendError && e instanceof WebAssembly.SuspendError);
const EMPTY = new Uint8Array(0);
const HANDLE_MAX = 0x7fffffff;
const ATOMIC_KEPT = 1024;
const WARM_HEADERS = [["accept", "*/*"], ["accept-encoding", "gzip, br"], ["cf-connecting-ip", "192.0.2.1"], ["cf-ray", "0000000000000000"], ["host", "artery.invalid"], ["user-agent", "artery-warm-up"]];

// The request, in artery/wire.blood's format (method, URL, no headers: the module asks for
// those, the body when the route reads it, the handle), written straight into the instance's
// memory: one allocation sized for the worst case (3 UTF-8 bytes per UTF-16 unit), every
// string encoded in place. Leaves its pointer, allocated and used size in it.p/size/used. This
// runs on every request, mostly in isolates whose JavaScript isn't optimized yet, so it makes
// no garbage: the views of memory are kept on the instance until the memory grows.
function writeRequest(it, method, url, body, handle) {
  const ex = it.inst.exports;
  const size = 20 + 3 * (method.length + url.length) + body.length;
  const p = ex.blood_alloc(size, 16) >>> 0;
  if (!p) throw new Error("blood_alloc failed");
  const buf = ex.memory.buffer;
  if (it.buf !== buf) { it.buf = buf; it.u8 = new Uint8Array(buf); it.dv = new DataView(buf); }
  const u8 = it.u8, dv = it.dv;
  let at = p;
  let n = method === "GET" ? 3 : enc.encodeInto(method, u8.subarray(at + 4, at + 4 + 3 * method.length)).written;
  if (method === "GET") { u8[at + 4] = 71; u8[at + 5] = 69; u8[at + 6] = 84; }
  dv.setUint32(at, n, true); at += 4 + n;
  n = url.length ? enc.encodeInto(url, u8.subarray(at + 4, at + 4 + 3 * url.length)).written : 0;
  dv.setUint32(at, n, true); at += 4 + n;
  dv.setUint32(at, 0, true); at += 4;
  dv.setUint32(at, body.length, true); at += 4;
  if (body.length) { u8.set(body, at); at += body.length; }
  dv.setUint32(at, handle, true); at += 4;
  it.p = p; it.size = size; it.used = at - p;
}

// Strings, each u32 length + UTF-8, written into the instance's memory (a Durable Object call:
// binding, name, id, op, args). Answers [pointer, allocated size, used size].
function writeStrings(exports, parts) {
  let size = 0;
  for (const s of parts) size += 4 + 3 * s.length;
  const p = exports.blood_alloc(size || 4, 16) >>> 0;
  if (!p) throw new Error("blood_alloc failed");
  const bytes = new Uint8Array(exports.memory.buffer, p, size || 4);
  const view = new DataView(exports.memory.buffer, p, size || 4);
  let at = 0;
  for (const s of parts) {
    const n = s.length ? enc.encodeInto(s, bytes.subarray(at + 4)).written : 0;
    view.setUint32(at, n, true);
    at += 4 + n;
  }
  return [p, size || 4, at];
}

// A growing little-endian byte writer for what imports hand back to the module: one buffer
// instead of a small array per field.
class Out {
  constructor(n = 256) { this.b = new Uint8Array(n); this.v = new DataView(this.b.buffer); this.n = 0; }
  room(k) {
    if (this.n + k <= this.b.length) return;
    const b = new Uint8Array(Math.max(this.b.length * 2, this.n + k));
    b.set(this.b.subarray(0, this.n));
    this.b = b;
    this.v = new DataView(b.buffer);
  }
  u8(x) { this.room(1); this.b[this.n++] = x; return this; }
  u32(x) { this.room(4); this.v.setUint32(this.n, x, true); this.n += 4; return this; }
  i64(x) { this.room(8); this.v.setBigInt64(this.n, BigInt(x), true); this.n += 8; return this; }
  u64(x) { this.room(8); this.v.setBigUint64(this.n, BigInt(x), true); this.n += 8; return this; }
  f64(x) { this.room(8); this.v.setFloat64(this.n, x, true); this.n += 8; return this; }
  raw(x) { this.room(x.length); this.b.set(x, this.n); this.n += x.length; return this; }
  // Length-prefixed bytes or text.
  bytes(x) { this.u32(x.length); this.room(x.length); this.b.set(x, this.n); this.n += x.length; return this; }
  str(s) {
    this.room(4 + 3 * s.length);
    const w = s.length ? enc.encodeInto(s, this.b.subarray(this.n + 4)).written : 0;
    this.v.setUint32(this.n, w, true);
    this.n += 4 + w;
    return this;
  }
  done() { return this.b.subarray(0, this.n); }
}

// D1 values (artery/d1.blood): tag byte, then 1 i64 / 2 f64 / 3 text / 4 blob payloads.
function decodeValues(b) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let at = 0;
  const n = v.getUint32(at, true); at += 4;
  const out = [];
  for (let i = 0; i < n; i++) {
    const tag = b[at++];
    if (tag === 0) out.push(null);
    else if (tag === 1) { out.push(Number(v.getBigInt64(at, true))); at += 8; }
    else if (tag === 2) { out.push(v.getFloat64(at, true)); at += 8; }
    else {
      const len = v.getUint32(at, true); at += 4;
      const bytes = b.slice(at, at + len); at += len;
      out.push(tag === 3 ? dec.decode(bytes) : bytes);
    }
  }
  return out;
}

function encodeValue(o, x) {
  if (x === null || x === undefined) o.u8(0);
  else if (typeof x === "bigint" || (typeof x === "number" && Number.isInteger(x))) o.u8(1).i64(x);
  else if (typeof x === "number") o.u8(2).f64(x);
  else if (typeof x === "string") o.u8(3).str(x);
  else o.u8(4).bytes(x instanceof ArrayBuffer ? new Uint8Array(x) : new Uint8Array(x.buffer ?? x, x.byteOffset ?? 0, x.byteLength ?? x.length));
}

// Rows (artery/rows.blood): the columns once, then each value's tag and payload (a text or
// blob only its length), then every text and blob back to back. All the text is encoded in one
// encodeInto: when it's ASCII (written === length), the UTF-16 lengths already written are the
// byte lengths; otherwise they are worked out again.
// `exact` is for cursors: see cellIsInt.
function utf8Length(s) {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length && (s.charCodeAt(i + 1) & 0xfc00) === 0xdc00) { n += 4; i++; }
    else n += 3;
  }
  return n;
}
const asBytes = (x) => (x instanceof Uint8Array ? x : x instanceof ArrayBuffer ? new Uint8Array(x) : new Uint8Array(x.buffer ?? x, x.byteOffset ?? 0, x.byteLength ?? x.length));
function encodeRows(columns, rows) { return writeRows(new Out(512), columns, rows, false).done(); }
function writeRows(o, columns, rows, exact) {
  o.u32(columns.length);
  for (const c of columns) o.str(c);
  o.u32(rows.length);
  const texts = [], at = [];
  let blobs = null, units = 0;
  for (const r of rows) {
    for (let j = 0; j < r.length; j++) {
      const x = r[j];
      if (typeof x === "string") { o.u8(3); at.push(o.n); o.u32(x.length); texts.push(x); units += x.length; }
      else if (typeof x === "number") {
        const int = exact ? cellIsInt(x) : Number.isInteger(x);
        if (int && x >= 0 && x <= 0xffffffff) { o.room(9); o.b[o.n] = 1; o.v.setUint32(o.n + 1, x, true); o.v.setUint32(o.n + 5, 0, true); o.n += 9; }
        else if (int) o.u8(1).i64(x);
        else o.u8(2).f64(x);
      }
      else if (x === null || x === undefined) o.u8(0);
      else if (typeof x === "bigint") o.u8(1).i64(x);
      else { const b = asBytes(x); o.u8(4); at.push(o.n); o.u32(b.length); texts.push(b); (blobs ??= new Set()).add(texts.length - 1); }
    }
  }
  if (!texts.length) return o;
  if (!blobs) {
    const all = texts.length === 1 ? texts[0] : texts.join("");
    o.room(3 * all.length);
    const w = enc.encodeInto(all, o.b.subarray(o.n)).written;
    o.n += w;
    if (w !== units) for (let k = 0; k < texts.length; k++) o.v.setUint32(at[k], utf8Length(texts[k]), true);
    return o;
  }
  for (let k = 0; k < texts.length; k++) {
    const t = texts[k];
    if (blobs.has(k)) { o.room(t.length); o.b.set(t, o.n); o.n += t.length; continue; }
    o.room(3 * t.length);
    const w = t.length ? enc.encodeInto(t, o.b.subarray(o.n)).written : 0;
    o.v.setUint32(at[k], w, true);
    o.n += w;
  }
  return o;
}

// A cursor's numbers. sql.exec answers every number as a JS number, so an integer past 2^53 has
// already been rounded, and an integer-valued REAL looks like an integer. Only a safe integer
// goes as an int; the rest (Infinity, -0, 1e300, a rounded id) goes as the exact double it is.
const cellIsInt = (x) => Number.isSafeInteger(x) && !Object.is(x, -0);

// What a cursor row counts for against max_bytes (artery.row_size): the bytes its values take in
// the rows format, a tag and 8 for a number, a tag, a length and the bytes for a text or blob.
function rowSize(r) {
  let n = 0;
  for (let j = 0; j < r.length; j++) {
    const x = r[j];
    if (typeof x === "string") n += 5 + utf8Length(x);
    else if (typeof x === "number" || typeof x === "bigint") n += 9;
    else if (x === null || x === undefined) n += 1;
    else n += 5 + asBytes(x).length;
  }
  return n;
}

const encodeRun = (changes, last) => new Out(16).u64(changes).i64(last).done();

// R2 object info (artery/r2.blood): key, etag, content type, size (u64), uploaded (u64 ms).
function encodeInfo(o, x) {
  return o.str(x.key).str(x.etag ?? "").str(x.httpMetadata?.contentType ?? "application/octet-stream").u64(x.size ?? 0).u64(x.uploaded ? x.uploaded.getTime() : 0);
}

// R2 serve (artery.r2_serve_marker): the module answered with a marker instead of a body; the
// object streams from R2 into the response without passing through the module. R2 handles
// If-None-Match etc. (onlyIf) and Range from the request's own headers, as cgull's shim does.
async function serveR2(request, out, env) {
  const headers = new Headers(out.headers);
  const bucket = headers.get("x-artery-r2-bucket"), key = decodeURIComponent(headers.get("x-artery-r2-key") ?? "");
  headers.delete("x-artery-r2-bucket");
  headers.delete("x-artery-r2-key");
  const b = env?.[bucket];
  if (!b || typeof b.head !== "function") {
    console.error(`artery: no R2 bucket bound as ${bucket}`);
    return new Response("Internal Server Error\n", { status: 500 });
  }
  let obj;
  try {
    obj = await b.get(key, { onlyIf: request.headers, range: request.headers });
  } catch (e) {
    const msg = String(e?.message ?? e);
    if (/range/i.test(msg)) {
      const h = await b.head(key).catch(() => null);
      return new Response(null, { status: 416, headers: h ? { "Content-Range": `bytes */${h.size}` } : {} });
    }
    console.error(`artery: R2 ${bucket} get ${key}: ${msg}`);
    return new Response("Internal Server Error\n", { status: 500 });
  }
  if (!obj) return new Response("Not Found\n", { status: 404, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  obj.writeHttpMetadata(headers);
  headers.set("ETag", obj.httpEtag);
  headers.set("Accept-Ranges", "bytes");
  if (!("body" in obj) || !obj.body) return new Response(null, { status: 304, headers });
  let status = 200;
  // A range that starts past the end is 416 (Miniflare clamps it instead of refusing).
  const asked = /^\s*bytes=\s*(\d+)\s*-/.exec(request.headers.get("range") ?? "");
  if (asked && Number(asked[1]) >= obj.size) {
    obj.body.cancel?.();
    return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${obj.size}` } });
  }
  if (obj.range && request.headers.has("range")) {
    const offset = obj.range.offset ?? (obj.range.suffix != null ? Math.max(0, obj.size - obj.range.suffix) : 0);
    const length = obj.range.length ?? (obj.range.suffix != null ? Math.min(obj.range.suffix, obj.size) : obj.size - offset);
    status = 206;
    headers.set("Content-Range", `bytes ${offset}-${offset + length - 1}/${obj.size}`);
    headers.set("Content-Length", String(length));
  } else {
    headers.set("Content-Length", String(obj.size));
  }
  if (request.method === "HEAD") { obj.body.cancel?.(); return new Response(null, { status, headers }); }
  return new Response(obj.body, { status, headers });
}

// The request format of artery/wire.blood, for outgoing fetches.
function decodeRequest(b) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let at = 0;
  const bytes = () => { const n = v.getUint32(at, true); at += 4; const s = b.slice(at, at + n); at += n; return s; };
  const str = () => dec.decode(bytes());
  const method = str(), url = str();
  const n = v.getUint32(at, true); at += 4;
  const headers = [];
  for (let i = 0; i < n; i++) headers.push([str(), str()]);
  return { method, url, headers, body: bytes() };
}

// `request.cf[name]` as the module reads it: a string as it is (so "UNK" stays "UNK"), a finite
// number or a boolean as String() writes it, anything else (missing, null, an object or array,
// no `cf` at all) null. Only the object's own keys count, so "toString" finds nothing.
// A socket's own tags from artery.websocket_tagged (comma-separated, each URL-encoded), or null
// when there are too many or one is too long. Cloudflare allows 10 per socket; the first is its id.
const TAGS_MAX = 9;
function socketTags(list) {
  if (!list) return [];
  const tags = list.split(",").map((t) => decodeURIComponent(t)).filter(Boolean);
  if (tags.length > TAGS_MAX || tags.some((t) => enc.encode(t).length > 256)) return null;
  return tags;
}

export function cfText(cf, name) {
  if (cf === null || typeof cf !== "object" || !Object.prototype.hasOwnProperty.call(cf, name)) return null;
  const v = cf[name];
  if (typeof v === "string") return v;
  if (typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v))) return String(v);
  return null;
}

export function blood(module, options = {}) {
  const pool = [];
  const respondCache = new Map();
  const reuse = options.pool !== false;

  function instantiate() {
    const ctx = { env: null, exec: null, pending: null, out: null, warming: false, sync: false, io: 0, req: null, reqId: 0, info: -1, body: false, object: null, reply: null, atomic: false, rollback: false, cursors: null };
    let inst;
    // An import that waits on the Worker. Under a sync run (no JSPI) it refuses before doing
    // anything, so the request can be run again under JSPI without having started any I/O.
    const io = (fn) => new WebAssembly.Suspending((...args) => {
      if (ctx.sync) throw NEEDS_JSPI;
      // The runtime commits while a call waits, which an unfinished write would break.
      if (writing(ctx)) { hold("a SQL cursor whose statement wrote rows (INSERT .. RETURNING) must be closed before a call that waits"); return -2; }
      ctx.io++;
      return fn(...args);
    });
    const mem = () => new Uint8Array(inst.exports.memory.buffer);
    const read = (p, n) => mem().slice(p >>> 0, (p >>> 0) + (n >>> 0));
    const view = (p, n) => new Uint8Array(inst.exports.memory.buffer, p >>> 0, n >>> 0);
    const text = (p, n) => (n >>> 0 ? dec.decode(view(p, n)) : "");
    const hold = (s) => { ctx.pending = typeof s === "string" ? enc.encode(s) : s; return ctx.pending.length; };
    const kv = (name) => {
      const ns = ctx.env?.[name];
      return ns && typeof ns.get === "function" && typeof ns.put === "function" ? ns : null;
    };
    const failKv = (name, err) => { hold(err ? String(err) : `no KV namespace bound as ${name}`); return -2; };
    const r2 = (name) => {
      const b = ctx.env?.[name];
      return b && typeof b.head === "function" && typeof b.put === "function" ? b : null;
    };
    // The request being served, if `h` is its handle: a Request kept from an earlier request
    // (the instance serves many) finds nothing.
    const current = (h) => (ctx.reqId !== 0 && (h >>> 0) === ctx.reqId ? ctx.req : null);
    const failR2 = (name, err) => { hold(err ? String(err) : `no R2 bucket bound as ${name}`); return -2; };
    const imports = { env: {
      artery_kv_get: io(async (bp, bn, kp, kn) => {
        const name = text(bp, bn), ns = kv(name);
        if (!ns) return failKv(name);
        try {
          const v = await ns.get(text(kp, kn));
          return v === null ? -1 : hold(v);
        } catch (e) { return failKv(name, e); }
      }),
      artery_kv_put: io(async (bp, bn, kp, kn, vp, vn, ttl, exp) => {
        const name = text(bp, bn), ns = kv(name);
        if (!ns) return failKv(name);
        const opts = {};
        if (ttl >>> 0) opts.expirationTtl = ttl >>> 0;
        if (exp >>> 0) opts.expiration = exp >>> 0;
        try { await ns.put(text(kp, kn), text(vp, vn), opts); return 0; } catch (e) { return failKv(name, e); }
      }),
      artery_kv_delete: io(async (bp, bn, kp, kn) => {
        const name = text(bp, bn), ns = kv(name);
        if (!ns) return failKv(name);
        try { await ns.delete(text(kp, kn)); return 0; } catch (e) { return failKv(name, e); }
      }),
      // A page: complete (u8), cursor, key count, keys.
      artery_kv_list: io(async (bp, bn, pp, pn, cp, cn, limit) => {
        const name = text(bp, bn), ns = kv(name);
        if (!ns) return failKv(name);
        const opts = {};
        const prefix = text(pp, pn), cursor = text(cp, cn);
        if (prefix) opts.prefix = prefix;
        if (cursor) opts.cursor = cursor;
        if (limit >>> 0) opts.limit = limit >>> 0;
        try {
          const r = await ns.list(opts);
          const o = new Out().u8(r.list_complete ? 1 : 0).str(r.cursor ?? "").u32(r.keys.length);
          for (const k of r.keys) o.str(k.name);
          return hold(o.done());
        } catch (e) { return failKv(name, e); }
      }),
      artery_var: (np, nn) => {
        const v = ctx.env?.[text(np, nn)];
        return typeof v === "string" ? hold(v) : -1;
      },
      artery_d1: io(async (bp, bn, sp, sn, pp, pn, rows) => {
        const name = text(bp, bn), db = ctx.env?.[name];
        if (!db || typeof db.prepare !== "function") { hold(`no D1 database bound as ${name}`); return -2; }
        try {
          const stmt = db.prepare(text(sp, sn)).bind(...decodeValues(view(pp, pn)));
          if (rows) {
            const r = await stmt.raw({ columnNames: true });
            return hold(encodeRows(r[0] ?? [], r.slice(1)));
          }
          const r = await stmt.run();
          return hold(encodeRun(r.meta?.changes ?? 0, r.meta?.last_row_id ?? 0));
        } catch (e) { hold(String(e?.message ?? e)); return -2; }
      }),
      artery_fetch: io(async (rp, rn) => {
        try {
          const r = decodeRequest(read(rp, rn));
          const res = await globalThis.fetch(r.url, { method: r.method, headers: r.headers, body: r.body.length ? r.body : undefined });
          const lines = [...res.headers].map(([k, v]) => `${k}: ${v}\n`).join("");
          return hold(new Out().u32(res.status).str(lines).bytes(new Uint8Array(await res.arrayBuffer())).done());
        } catch (e) { hold(String(e?.message ?? e)); return -2; }
      }),
      artery_r2_get: io(async (bp, bn, kp, kn) => {
        const name = text(bp, bn), b = r2(name);
        if (!b) return failR2(name);
        try {
          const o = await b.get(text(kp, kn));
          if (o === null) return -1;
          return hold(encodeInfo(new Out(), o).bytes(new Uint8Array(await o.arrayBuffer())).done());
        } catch (e) { return failR2(name, e); }
      }),
      artery_r2_head: io(async (bp, bn, kp, kn) => {
        const name = text(bp, bn), b = r2(name);
        if (!b) return failR2(name);
        try {
          const o = await b.head(text(kp, kn));
          return o === null ? -1 : hold(encodeInfo(new Out(), o).done());
        } catch (e) { return failR2(name, e); }
      }),
      artery_r2_put: io(async (bp, bn, kp, kn, vp, vn, cp, cn) => {
        const name = text(bp, bn), b = r2(name);
        if (!b) return failR2(name);
        try {
          const o = await b.put(text(kp, kn), read(vp, vn), { httpMetadata: { contentType: text(cp, cn) } });
          return hold(encodeInfo(new Out(), o).done());
        } catch (e) { return failR2(name, e); }
      }),
      artery_r2_delete: io(async (bp, bn, kp, kn) => {
        const name = text(bp, bn), b = r2(name);
        if (!b) return failR2(name);
        try { await b.delete(text(kp, kn)); return 0; } catch (e) { return failR2(name, e); }
      }),
      // A page: truncated (u8), cursor, object count, infos, prefix count, prefixes.
      artery_r2_list: io(async (bp, bn, pp, pn, cp, cn, dp, dn, limit) => {
        const name = text(bp, bn), b = r2(name);
        if (!b) return failR2(name);
        const opts = { include: ["httpMetadata"] };
        const prefix = text(pp, pn), cursor = text(cp, cn), delimiter = text(dp, dn);
        if (prefix) opts.prefix = prefix;
        if (cursor) opts.cursor = cursor;
        if (delimiter) opts.delimiter = delimiter;
        if (limit >>> 0) opts.limit = limit >>> 0;
        try {
          const r = await b.list(opts);
          const prefixes = r.delimitedPrefixes ?? [];
          const o = new Out().u8(r.truncated ? 1 : 0).str(r.truncated ? r.cursor ?? "" : "").u32(r.objects.length);
          for (const x of r.objects) encodeInfo(o, x);
          o.u32(prefixes.length);
          for (const x of prefixes) o.str(x);
          return hold(o.done());
        } catch (e) { return failR2(name, e); }
      }),
      // An image's bytes made into another's, as the JSON of an artery.ImageOptions says.
      artery_images_transform: io(async (bp, bn, dp, dn, op, on) => {
        const name = text(bp, bn), images = ctx.env?.[name];
        if (typeof images?.input !== "function") { hold(`no Images binding bound as ${name}`); return -2; }
        try {
          // 0 and "" are what the app left out.
          const { width, height, fit, format, quality, background } = JSON.parse(text(op, on));
          const input = images.input(new Blob([read(dp, dn)]).stream());
          const sized = width || height ? input.transform({ width: width || undefined, height: height || undefined, fit }) : input;
          const made = await sized.output({ format, quality: quality || undefined, background: background || undefined });
          return hold(new Uint8Array(await made.response().arrayBuffer()));
        } catch (e) { hold(String(e?.message ?? e)); return -2; }
      }),
      artery_pending: () => (ctx.pending ? ctx.pending.length : 0),
      artery_take: (p, n) => {
        if (!ctx.pending) return 0;
        const len = Math.min(n >>> 0, ctx.pending.length);
        mem().set(ctx.pending.subarray(0, len), p >>> 0);
        ctx.pending = null;
        return len;
      },
      // The response: headers as a plain object (workerd builds a Response from one in about
      // half the time of [name, value] pairs), or a Headers when a name repeats; the body is
      // copied out, since the instance's memory is reused. Marker headers (x-artery-r2-*,
      // x-artery-ws-*) also keep the pairs, for serveR2 and connect.
      artery_respond: (status, hp, hn, bp, bn) => {
        const buf = inst.exports.memory.buffer;
        const lines = hn ? dec.decode(new Uint8Array(buf, hp >>> 0, hn >>> 0)) : "";
        const n = bn >>> 0;
        const body = n ? new Uint8Array(buf, bp >>> 0, n).slice() : null;
        // Most responses repeat a few header sets; a Response only reads the object, so the
        // parsed one is shared.
        const known = respondCache.get(lines);
        if (known) { ctx.out = { status, headers: known, pairs: null, r2: false, ws: false, body }; return; }
        let headers = {}, pairs = null, many = null;
        let r2 = false, ws = false;
        let at = 0;
        while (at < lines.length) {
          let end = lines.indexOf("\n", at);
          if (end < 0) end = lines.length;
          const i = lines.indexOf(": ", at);
          if (i > at && i < end) {
            const name = lines.slice(at, i), value = lines.slice(i + 2, end);
            if (name.length > 9 && (name.charCodeAt(0) | 32) === 120 && name.slice(0, 9).toLowerCase() === "x-artery-") {
              const lower = name.toLowerCase();
              if (lower === "x-artery-r2-bucket") r2 = true;
              else if (lower === "x-artery-ws-binding") ws = true;
              (pairs ??= []).push([name, value]);
            }
            if (many) many.append(name, value);
            else if (Object.prototype.hasOwnProperty.call(headers, name) || name === "__proto__") {
              many = new Headers(headers);
              many.append(name, value);
            } else headers[name] = value;
          }
          at = end + 1;
        }
        if (!pairs && !many && lines.length < 512) {
          if (respondCache.size >= 32) respondCache.clear();
          respondCache.set(lines, headers);
        }
        ctx.out = { status, headers: many ?? headers, pairs, r2, ws, body };
      },
      // Whether to run the request now (artery_handle asks once it knows the route): not when
      // it reads a body the shim hasn't read yet, nor, in a sync run, when the route isn't known
      // to never wait. Then the module stops and the shim runs it again.
      artery_go: (info) => {
        ctx.info = info >>> 0;
        if (ctx.warming) return 1;
        if ((info & 1) && !ctx.body) return 0;
        if (!ctx.sync) return 1;
        const route = info >>> 1;
        return route === 0 || (seen.get(route) ?? 0) >= SYNC_AFTER ? 1 : 0;
      },
      artery_log: (level, p, n) => { if (!ctx.warming) (level ? console.error : console.log)(text(p, n)); },
      artery_req_header: (h, np, nn) => {
        const r = current(h);
        if (!r) return -1;
        try {
          const v = r.headers.get(text(np, nn));
          return v === null ? -1 : hold(v);
        } catch { return -1; }
      },
      artery_req_cf: (h, np, nn) => {
        const r = current(h);
        if (!r) return -1;
        try {
          const v = cfText(r.cf, text(np, nn));
          return v === null ? -1 : hold(v);
        } catch { return -1; }
      },
      artery_req_headers: (h) => {
        const r = current(h);
        if (!r) return -1;
        let lines = "";
        for (const [k, v] of r.headers) lines += `${k}: ${v}\n`;
        return hold(lines);
      },
      // A call to a Durable Object, through its binding (or ctx.exports): RPC to the class's
      // artery() method, which answers [ok, JSON text or reason].
      artery_do_call: io(async (bp, bn, np, nn, ip, in_, op, on, ap, an) => {
        const binding = text(bp, bn), name = text(np, nn), id = text(ip, in_);
        const ns = namespace(ctx.env, ctx.object?.state?.exports ?? ctx.exec?.exports, binding);
        if (!ns) { hold(`no Durable Object namespace bound as ${binding}`); return -2; }
        try {
          const stub = id ? ns.get(ns.idFromString(id)) : ns.get(ns.idFromName(name));
          const [ok, out] = await stub.artery(text(op, on), text(ap, an), name);
          if (!ok) { hold(out); return -2; }
          return hold(out);
        } catch (e) { hold(String(e?.message ?? e)); return -2; }
      }),
      // The object's own storage: SQLite-backed, so ctx.storage.kv and ctx.storage.sql are
      // synchronous and these need no JSPI.
      artery_st_get: (wp, wn, kp, kn) => {
        const st = storage(ctx, text(wp, wn));
        if (typeof st === "string") { hold(st); return -2; }
        try {
          const v = st.kv.get(text(kp, kn));
          return v === undefined || v === null ? -1 : hold(typeof v === "string" ? v : JSON.stringify(v));
        } catch (e) { hold(String(e?.message ?? e)); return -2; }
      },
      artery_st_put: (wp, wn, kp, kn, vp, vn) => {
        const st = storage(ctx, text(wp, wn));
        if (typeof st === "string") { hold(st); return -2; }
        try { st.kv.put(text(kp, kn), text(vp, vn)); return 0; } catch (e) { hold(String(e?.message ?? e)); return -2; }
      },
      artery_st_delete: (wp, wn, kp, kn) => {
        const st = storage(ctx, text(wp, wn));
        if (typeof st === "string") { hold(st); return -2; }
        try { return st.kv.delete(text(kp, kn)) ? 1 : 0; } catch (e) { hold(String(e?.message ?? e)); return -2; }
      },
      // count, then key and value each.
      artery_st_list: (wp, wn, pp, pn, sp, sn, limit) => {
        const st = storage(ctx, text(wp, wn));
        if (typeof st === "string") { hold(st); return -2; }
        try {
          const opts = {};
          const prefix = text(pp, pn), start = text(sp, sn);
          if (prefix) opts.prefix = prefix;
          if (start) opts.start = start;
          if (limit >>> 0) opts.limit = limit >>> 0;
          const items = [...st.kv.list(opts)];
          const o = new Out().u32(items.length);
          for (const [k, v] of items) o.str(k).str(typeof v === "string" ? v : JSON.stringify(v));
          return hold(o.done());
        } catch (e) { hold(String(e?.message ?? e)); return -2; }
      },
      artery_st_sql: (wp, wn, qp, qn, pp, pn, rows) => {
        const st = storage(ctx, text(wp, wn));
        if (typeof st === "string") { hold(st); return -2; }
        try {
          const cur = st.sql.exec(text(qp, qn), ...decodeValues(view(pp, pn)));
          if (rows) return hold(encodeRows(cur.columnNames, [...cur.raw()]));
          for (const _ of cur.raw());
          // The last rowid only means something after a write (CREATE TABLE IF NOT EXISTS skips it).
          const written = cur.rowsWritten ?? 0;
          const last = written ? st.sql.exec("SELECT last_insert_rowid()").raw().next().value?.[0] ?? 0 : 0;
          return hold(encodeRun(written, last));
        } catch (e) { hold(String(e?.message ?? e)); return -2; }
      },
      artery_st_size: (wp, wn) => {
        const st = storage(ctx, text(wp, wn));
        if (typeof st === "string") { hold(st); return -2; }
        try { return hold(String(st.sql.databaseSize)); } catch (e) { hold(String(e?.message ?? e)); return -2; }
      },
      // Only a mark: the transaction is rolled back once the operation has answered.
      artery_st_rollback: (wp, wn) => {
        const st = storage(ctx, text(wp, wn));
        if (typeof st === "string") { hold(st); return -2; }
        if (!ctx.atomic) { hold("rollback() only works inside an @artery.atomic operation"); return -2; }
        ctx.rollback = true;
        return 0;
      },
      // A statement read page by page: its id (u32), then its column names.
      artery_st_cursor_open: (wp, wn, qp, qn, pp, pn) => {
        const st = storage(ctx, text(wp, wn));
        if (typeof st === "string") { hold(st); return -2; }
        try {
          const cur = st.sql.exec(text(qp, qn), ...decodeValues(view(pp, pn)));
          const columns = cur.columnNames;
          const id = nextCursor();
          (ctx.cursors ??= new Map()).set(id, { cur, rows: cur.raw(), columns, held: null, size: 0, done: false, error: null, stats: null });
          const o = new Out().u32(id).u32(columns.length);
          for (const c of columns) o.str(c);
          return hold(o.done());
        } catch (e) { hold(String(e?.message ?? e)); return -2; }
      },
      // A page: its rows (as rows() sends them, with the cursor's columns), then done (u8) and
      // the size of the row held back by max_bytes (u32, 0 for none). A row is stepped and sized
      // here before it is known to fit, and one that doesn't waits in `held` for the next page.
      // So a page reads one row past its own (and workerd steps one past that). An error met
      // after some rows waits too: those rows are answered, and the next page fails.
      artery_st_cursor_next: (wp, wn, id, maxRows, maxBytes) => {
        const st = storage(ctx, text(wp, wn));
        if (typeof st === "string") { hold(st); return -2; }
        const c = ctx.cursors?.get(id >>> 0);
        if (!c || c.stats) { hold("that SQL cursor isn't open (a cursor ends with sql_close, delete_all, or the call that opened it)"); return -2; }
        if (c.error !== null) { hold(c.error); return -2; }
        const rowCap = maxRows >>> 0, byteCap = maxBytes >>> 0;
        if (!rowCap || !byteCap) { hold("sql_next needs max_rows and max_bytes of at least 1"); return -2; }
        try {
          const page = [];
          let n = 0, bytes = 0, cut = 0;
          for (;;) {
            if (c.held === null) {
              if (c.done) break;
              try {
                const r = c.rows.next();
                if (r.done) { c.done = true; break; }
                c.held = r.value;
                c.size = rowSize(r.value);
              } catch (e) {
                c.error = String(e?.message ?? e);
                if (n === 0) { hold(c.error); return -2; }
                break;
              }
            }
            if (n === rowCap) break;
            if (bytes + c.size > byteCap) { cut = c.size; break; }
            page.push(c.held);
            bytes += c.size;
            c.held = null;
            n++;
          }
          const o = writeRows(new Out(64 + bytes), c.columns, page, true);
          return hold(o.u8(c.done && c.held === null ? 1 : 0).u32(cut).done());
        } catch (e) { hold(String(e?.message ?? e)); return -2; }
      },
      // Rows read, then rows written.
      artery_st_cursor_close: (wp, wn, id) => {
        const st = storage(ctx, text(wp, wn));
        if (typeof st === "string") { hold(st); return -2; }
        const c = ctx.cursors?.get(id >>> 0);
        if (!c) { hold("that SQL cursor isn't from this call"); return -2; }
        try { const s = closeCursor(c); return hold(new Out(16).u64(s.read).u64(s.written).done()); } catch (e) { hold(String(e?.message ?? e)); return -2; }
      },
      // Everything the object stores: its alarm (which deleteAll() leaves alone before
      // compatibility date 2026-02-24), then its SQL tables and key-value pairs.
      artery_st_delete_all: io(async (wp, wn) => {
        const st = storage(ctx, text(wp, wn));
        if (typeof st === "string") { hold(st); return -2; }
        const state = ctx.object.state;
        try {
          closeCursors(ctx);
          await st.deleteAlarm();
          await st.deleteAll();
          wiped.add(state);
          return 0;
        } catch (e) { hold(String(e?.message ?? e)); return -2; }
      }),
      artery_st_alarm_set: io(async (wp, wn, ms, relative) => {
        const st = storage(ctx, text(wp, wn));
        if (typeof st === "string") { hold(st); return -2; }
        try { await st.setAlarm(Number(ms) + (relative ? Date.now() : 0)); return 0; } catch (e) { hold(String(e?.message ?? e)); return -2; }
      }),
      artery_st_alarm_get: io(async (wp, wn) => {
        const st = storage(ctx, text(wp, wn));
        if (typeof st === "string") { hold(st); return -2; }
        try { const t = await st.getAlarm(); return t === null || t === undefined ? -1 : hold(String(Math.trunc(t))); } catch (e) { hold(String(e?.message ?? e)); return -2; }
      }),
      artery_st_alarm_delete: io(async (wp, wn) => {
        const st = storage(ctx, text(wp, wn));
        if (typeof st === "string") { hold(st); return -2; }
        try { await st.deleteAlarm(); return 0; } catch (e) { hold(String(e?.message ?? e)); return -2; }
      }),
      // The object's hibernatable WebSockets, found by the tag each was accepted with.
      artery_ws_send: (wp, wn, sp, sn, tp, tn) => {
        const st = self(ctx, text(wp, wn));
        if (typeof st === "string") { hold(st); return -2; }
        const ws = st.getWebSockets(text(sp, sn))[0];
        if (!ws) { hold(`socket ${text(sp, sn)} isn't open on this object`); return -2; }
        try { ws.send(text(tp, tn)); return 0; } catch (e) { hold(String(e?.message ?? e)); return -2; }
      },
      // Ids are each socket's first tag, so listing reads no attachments.
      artery_ws_list: (wp, wn) => {
        const st = self(ctx, text(wp, wn));
        if (typeof st === "string") { hold(st); return -2; }
        try {
          let ids = "";
          for (const ws of st.getWebSockets()) {
            if (ws.readyState !== 1) continue;
            const sid = st.getTags(ws)[0];
            if (sid) ids += ids ? `\n${sid}` : sid;
          }
          return ids ? hold(ids) : 0;
        } catch (e) { hold(String(e?.message ?? e)); return -2; }
      },
      // One string to many sockets in one crossing: those tagged `tag` (or all), but not the
      // socket whose id is `except`. Answers how many it went to.
      artery_ws_broadcast: (wp, wn, tp, tn, gp, gn, xp, xn) => {
        const st = self(ctx, text(wp, wn));
        if (typeof st === "string") { hold(st); return -2; }
        try {
          const msg = text(tp, tn), tag = text(gp, gn), except = text(xp, xn);
          const skip = except ? st.getWebSockets(except)[0] : undefined;
          let n = 0;
          for (const ws of tag ? st.getWebSockets(tag) : st.getWebSockets()) {
            if (ws === skip || ws.readyState !== 1) continue;
            try { ws.send(msg); n++; } catch {}
          }
          return n;
        } catch (e) { hold(String(e?.message ?? e)); return -2; }
      },
      artery_ws_close: (wp, wn, sp, sn, code, rp, rn) => {
        const st = self(ctx, text(wp, wn));
        if (typeof st === "string") { hold(st); return -2; }
        const ws = st.getWebSockets(text(sp, sn))[0];
        if (!ws) return 0;
        try { ws.close(code >>> 0 || 1000, text(rp, rn)); return 0; } catch (e) { hold(String(e?.message ?? e)); return -2; }
      },
      artery_object_reply: (ok, p, n) => { ctx.reply = [ok === 1, text(p, n)]; },
    }};
    inst = new WebAssembly.Instance(module, imports);
    inst.exports.__wasm_call_ctors?.();
    const ex = inst.exports;
    return {
      inst, ctx, handle: WebAssembly.promising(ex.artery_handle), sync: ex.artery_handle,
      object: ex.artery_object ? WebAssembly.promising(ex.artery_object) : null,
      objectSync: ex.artery_object ?? null, objectAtomic: ex.artery_object_atomic ?? null,
    };
  }

  // A Durable Object namespace by binding name: env.NAME, else ctx.exports.<Class> (a Worker's
  // own classes need no binding).
  const classes = options.objects ?? {};
  function namespace(env, ex, binding) {
    const ns = env?.[binding];
    if (ns && typeof ns.idFromName === "function") return ns;
    const cls = classes[binding];
    const alt = cls ? ex?.[cls] : null;
    return alt && typeof alt.idFromName === "function" ? alt : null;
  }

  // The running object's state, if `who` ("binding\nname\nid") is that object; else why not.
  function self(ctx, who) {
    const o = ctx.object;
    if (!o) return "a Durable Object's storage and sockets are only reachable inside it (in its class's layer)";
    const [binding, name, id] = who.split("\n");
    const same = binding === o.binding && (id ? id === o.id : name === o.name || (!name && !id));
    if (!same) return `this is ${o.binding}/${o.name || o.id}; it can't reach ${binding}/${name || id}'s storage or sockets`;
    return o.state;
  }
  function storage(ctx, who) {
    const st = self(ctx, who);
    return typeof st === "string" ? st : st.storage;
  }

  // SQL cursors live in the shim, in the running call's ctx, and end with the call. Their ids are
  // never reused by a later call, so a stale artery.SqlCursor finds nothing.
  let lastCursor = 0;
  const nextCursor = () => (lastCursor = lastCursor >= HANDLE_MAX ? 1 : lastCursor + 1);

  // Ends a cursor's statement; answers its counts, the same ones if it's closed again. This is
  // not only tidiness: SQLite can't drop a table while a statement reads, nor commit while an
  // INSERT .. RETURNING has rows left (workerd then breaks the object). A runtime whose cursors
  // have no close() finishes a write by reading its rows, and leaves a read to the collector.
  function closeCursor(c) {
    if (c.stats) return c.stats;
    const { cur, rows } = c;
    c.stats = { read: cur.rowsRead, written: cur.rowsWritten };
    c.cur = c.rows = c.held = null;
    if (typeof cur.close === "function") cur.close();
    else if (c.stats.written > 0) while (!rows.next().done);
    return c.stats;
  }
  function closeCursors(ctx) {
    if (ctx.cursors === null) return;
    for (const c of ctx.cursors.values()) {
      try { closeCursor(c); } catch (e) { console.error("artery: closing a SQL cursor:", e?.message ?? e); }
    }
  }

  function writing(ctx) {
    if (ctx.cursors !== null) for (const c of ctx.cursors.values()) if (!c.stats && !c.done && c.cur.rowsWritten > 0) return true;
    return false;
  }

  // Objects emptied by delete_all, whose artery_meta table (their name) and whatever their init
  // made went with the rest (see arteryWiped).
  const wiped = new WeakSet();

  // Each request served gets a handle, the number its artery.Request looks headers up by.
  let lastHandle = 0;
  const nextHandle = () => (lastHandle = lastHandle >= HANDLE_MAX ? 1 : lastHandle + 1);

  // Blood leaves its last trap at __blood_last_trap_ptr():
  // { i32 kind, i32 expr_id, ptr fn_name_or_id, i32 fn_len } (pkg/ui/web/js/trap.js).
  function trapMessage(inst) {
    try {
      const p = inst.exports.__blood_last_trap_ptr?.() >>> 0;
      const buf = inst.exports.memory.buffer;
      if (!p || p + 16 > buf.byteLength) return "";
      const v = new DataView(buf, p, 16);
      const kind = v.getUint32(0, true), expr = v.getUint32(4, true);
      const fnPtr = v.getUint32(8, true), fnLen = v.getUint32(12, true);
      const fn = fnLen > 0 && fnPtr + fnLen <= buf.byteLength ? dec.decode(new Uint8Array(buf, fnPtr, fnLen)) : `#${fnPtr}`;
      return `(Blood trap kind ${kind}, expr ${expr}, in ${fn})`;
    } catch { return ""; }
  }

  // What each route has shown, by the number route_info gives it: how many JSPI runs it has
  // made without waiting on the Worker, or NEVER_SYNC once it has waited. A route that has run
  // SYNC_AFTER times without waiting runs without JSPI from then on (saves ~20 µs a request);
  // if it then does wait, the sync run stops at that call and the request runs again under JSPI.
  // Route 0 (no route: a 404 or 405) never waits.
  const seen = new Map();
  const STOPPED = Symbol("stopped");

  // One run of `request` on `it`: sync (the plain export) or under JSPI (promising), with the
  // body when `body` is set. Answers ctx.out, STOPPED when the module stopped at artery_go
  // (ctx.info says why), RETRY when a sync run reached a binding (`it` is dropped then), or
  // null when it trapped. A sync run answers synchronously, a JSPI run with a promise.
  function run(it, request, env, state, jspi) {
    const ex = it.inst.exports;
    const ctx = it.ctx;
    const handle = nextHandle();
    try {
      writeRequest(it, request.method, request.url, state.body ?? EMPTY, handle);
    } catch (e) {
      console.error("artery: request trapped:", e?.message ?? e, trapMessage(it.inst));
      return null;
    }
    ctx.env = env;
    ctx.exec = state.exec ?? null;
    ctx.out = null;
    ctx.pending = null;
    ctx.io = 0;
    ctx.sync = !jspi;
    ctx.body = state.body !== null;
    ctx.info = -1;
    ctx.req = request;
    ctx.reqId = handle;
    if (!jspi) {
      let r;
      try { r = it.sync(it.p, it.used); } catch (e) { return failed(it, state, e, jspi); }
      return done(it, state, r === 1, jspi);
    }
    return it.handle(it.p, it.used).then((r) => done(it, state, r === 1, jspi), (e) => failed(it, state, e, jspi));
  }

  // How run() ends: the instance back in the pool (unless it trapped or grew too big), the
  // route's record updated after a JSPI run.
  function done(it, state, stopped, jspi) {
    const ex = it.inst.exports;
    const ctx = it.ctx;
    ex.blood_free(it.p, it.size);
    const out = ctx.out;
    ctx.sync = false;
    ctx.req = null;
    ctx.reqId = 0;
    ctx.env = null;
    ctx.out = null;
    state.info = ctx.info;
    if (stopped || out === null) {
      if (ctx.info >= 0 && out === null) { if (reuse && pool.length < POOL_MAX) pool.push(it); return STOPPED; }
      return null;
    }
    const route = ctx.info >>> 1;
    if (jspi && route > 0 && seen.get(route) !== NEVER_SYNC) seen.set(route, ctx.io ? NEVER_SYNC : (seen.get(route) ?? 0) + 1);
    if (reuse && pool.length < POOL_MAX && ex.memory.buffer.byteLength <= MEMORY_MAX) pool.push(it);
    return out;
  }

  function failed(it, state, e, jspi) {
    const ctx = it.ctx;
    ctx.sync = false;
    ctx.env = null;
    ctx.req = null;
    ctx.reqId = 0;
    ctx.out = null;
    state.info = ctx.info;
    // Newer V8s refuse the call themselves (SuspendError) before the import runs.
    if (!jspi && waited(e)) {
      if (ctx.info >= 0) seen.set(ctx.info >>> 1, NEVER_SYNC);
      return RETRY;
    }
    console.error("artery: request trapped:", e?.message ?? e, trapMessage(it.inst));
    return null;
  }

  // The Response for what the module answered.
  function finish(request, out, env, exec) {
    if (out === null) return new Response("Internal Server Error\n", { status: 500 });
    if (out.r2) return serveR2(request, out, env);
    if (out.ws) return connect(request, out, env, exec);
    const noBody = request.method === "HEAD" || out.status === 204 || out.status === 304;
    return new Response(noBody || out.body === null ? null : out.body, { status: out.status, headers: out.headers });
  }

  // A route answered artery.websocket(room): hand the upgrade request to that object, whose
  // class's fetch() accepts the socket.
  async function connect(request, out, env, exec) {
    let binding = "", name = "", id = "", tags = "";
    for (const [k, v] of out.pairs ?? []) {
      const n = k.toLowerCase();
      if (n === "x-artery-ws-binding") binding = v;
      else if (n === "x-artery-ws-name") name = decodeURIComponent(v);
      else if (n === "x-artery-ws-id") id = v;
      else if (n === "x-artery-ws-tags") tags = v;
    }
    if (tags && !socketTags(tags)) {
      console.error(`artery: a WebSocket takes up to ${TAGS_MAX} tags of up to 256 bytes each (artery.websocket_tagged)`);
      return new Response("Internal Server Error\n", { status: 500 });
    }
    if ((request.headers.get("upgrade") ?? "").toLowerCase() !== "websocket") {
      return new Response("Upgrade Required: this is a WebSocket endpoint\n", { status: 426, headers: { upgrade: "websocket" } });
    }
    const ns = namespace(env, exec?.exports, binding);
    if (!ns) {
      console.error(`artery: no Durable Object namespace bound as ${binding}`);
      return new Response("Internal Server Error\n", { status: 500 });
    }
    const stub = id ? ns.get(ns.idFromString(id)) : ns.get(ns.idFromName(name));
    const headers = new Headers(request.headers);
    headers.set("x-artery-name", encodeURIComponent(name));
    if (tags) headers.set("x-artery-tags", tags);
    else headers.delete("x-artery-tags");
    return stub.fetch(new Request(request.url, { method: request.method, headers }));
  }

  // A request: first a sync run on a pooled instance, which finishes it when the route needs
  // no body and is known not to wait (no promise made on the way). Otherwise the module stops
  // as soon as it knows the route, and the request goes on in `slow`.
  function fetch(request, env, exec) {
    const state = { body: null, exec, info: -1 };
    const out = run(pool.pop() ?? instantiate(), request, env, state, false);
    if (out !== STOPPED && out !== RETRY) return finish(request, out, env, exec);
    return slow(request, env, state);
  }

  async function slow(request, env, state) {
    const info = state.info;
    if (info >= 0 && (info & 1)) state.body = request.body === null ? EMPTY : new Uint8Array(await request.arrayBuffer());
    const route = info >>> 1;
    const known = info >= 0 && (route === 0 || (seen.get(route) ?? 0) >= SYNC_AFTER);
    let out = known ? run(pool.pop() ?? instantiate(), request, env, state, false) : RETRY;
    if (out === RETRY) out = await run(pool.pop() ?? instantiate(), request, env, state, true);
    if (out === STOPPED) out = null;
    return finish(request, out, env, state.exec);
  }

  // A warm-up at load time, in the isolate's startup rather than in its first request: make the
  // first instance and send it a request for a path no app has. That does the lazy compilation
  // of the module's request path and the wrappers ahead of time (on workerd the first request
  // went from ~8 ms of CPU to ~2 ms, a JavaScript Worker's), and leaves the instance in the
  // pool for the first request. Logs are muted; if the run throws the instance is dropped.
  function warmUp(times) {
    if (!(times > 0)) return;
    const it = instantiate();
    it.ctx.warming = true;
    const req = { method: "GET", url: "https://artery.invalid/.artery/warm-up", headers: new Headers(WARM_HEADERS) };
    try {
      for (let i = 0; i < times; i++) {
        // run() pools the instance when it finishes; take it back for the next round.
        // Whatever route the path lands on (an app's catch-all, say) runs: artery_go lets a
        // warm-up through, and a route that waits on the Worker stops at that call.
        const out = run(it, req, null, { body: EMPTY, exec: null, info: -1 }, false);
        if (pool[pool.length - 1] === it) pool.pop();
        if (!out || out === STOPPED || out === RETRY) return;
        // Workers refuse a Response with a body outside a handler, so this one has none.
        try { new Response(null, { status: out.status, headers: out.headers }); } catch {}
      }
      it.ctx.warming = false;
      pool.push(it);
    } catch {} finally { it.ctx.warming = false; }
  }
  // Whether the call's operation is @artery.atomic. The module says (the derive's is_atomic),
  // so a misread of the source can't leave one running without its transaction. The answer is
  // fixed per class and operation, so it is asked once and kept (up to ATOMIC_KEPT of them: an
  // operation name comes from the caller, and a class has only so many).
  const atomicOps = new Map();
  function isAtomic(it, binding, name, id, op) {
    if (!it.objectAtomic) return false;
    const key = `${binding}\n${op}`;
    const known = atomicOps.get(key);
    if (known !== undefined) return known;
    const ex = it.inst.exports;
    const [p, size, used] = writeStrings(ex, [binding, name, id, op, ""]);
    const atomic = it.objectAtomic(p, used) === 1;
    ex.blood_free(p, size);
    if (atomicOps.size < ATOMIC_KEPT) atomicOps.set(key, atomic);
    return atomic;
  }

  // Runs an @artery.atomic operation: the plain export, inside a synchronous transaction that
  // commits only if the operation answered and didn't ask for rollback(). A failure, a trap and
  // an import that would wait all throw here, which is what makes transactionSync roll back;
  // the first is an ordinary answer (in ctx.reply), the others are thrown on to the caller.
  function atomically(it, storage, p, used) {
    const ctx = it.ctx;
    let ran = false, undone = false;
    ctx.sync = ctx.atomic = true;
    ctx.rollback = false;
    try {
      storage.transactionSync(() => {
        // Cursors end before the transaction does: an open one can keep it from ending.
        try { it.objectSync(p, used); } finally { closeCursors(ctx); }
        ran = true;
        undone = ctx.rollback || ctx.reply === null || !ctx.reply[0];
        if (undone) throw new Error("artery: rolling back");
      });
    } catch (e) {
      if (!undone) throw ran ? new Error(`its writes couldn't be committed: ${e?.message ?? e}`) : e;
    } finally {
      ctx.sync = ctx.atomic = ctx.rollback = false;
    }
  }

  // A call to a Durable Object, inside it: runs the module's artery_object on a pooled
  // instance, under JSPI (its storage is synchronous, but alarms and calls out wait) unless the
  // operation is @artery.atomic. Answers [ok, JSON text or reason].
  async function object(state, env, binding, name, op, args) {
    const it = pool.pop() ?? instantiate();
    const ex = it.inst.exports;
    const ctx = it.ctx;
    if (!it.object) return [false, "this module has no Durable Object entry (artery_object)"];
    const id = state.id.toString();
    ctx.env = env;
    ctx.exec = null;
    ctx.object = { state, binding, name, id };
    ctx.reply = null;
    ctx.pending = null;
    ctx.cursors = null;
    let ok = false, p = 0, size = 0, why = `${binding}.${op} trapped`;
    try {
      const atomic = isAtomic(it, binding, name, id, op);
      let used;
      [p, size, used] = writeStrings(ex, [binding, name, id, op, args]);
      if (atomic) atomically(it, state.storage, p, used);
      else try { await it.object(p, used); } finally { closeCursors(ctx); }
      ex.blood_free(p, size);
      ok = ctx.reply !== null;
    } catch (e) {
      if (waited(e)) {
        why = `${binding}.${op} is @artery.atomic, so it can't wait, but it called something that does (KV, D1, R2, fetch, an alarm or another object, say); it was rolled back`;
        console.error(`artery: ${why}`);
      } else {
        if (ctx.reply !== null) why = `${binding}.${op}: ${e?.message ?? e}`;
        console.error(`artery: ${binding} ${op} trapped:`, e?.message ?? e, trapMessage(it.inst));
      }
    }
    const reply = ctx.reply;
    ctx.env = null;
    ctx.object = null;
    ctx.reply = null;
    ctx.cursors = null;
    if (ok && reuse && pool.length < POOL_MAX && ex.memory.buffer.byteLength <= MEMORY_MAX) pool.push(it);
    return ok ? reply : [false, why];
  }

  // The class a Worker exports for a Durable Object: `class Room extends handle.objectClass(DurableObject, "ROOMS")`.
  // Its RPC method artery(op, args, name) runs the call; alarm() runs the `alarm` operation
  // (a failure throws, so Cloudflare retries it). The object's name, when it was made by
  // name, comes with each call; for alarms it is ctx.id.name where the runtime has it, else
  // what the first call said, kept in a table of its own (artery_meta), out of the way of the
  // object's key-value storage.
  function remembered(st) {
    try { return st.sql.exec("SELECT v FROM artery_meta WHERE k = 'name'").raw().next().value?.[0]; } catch { return undefined; }
  }
  function remember(st, name) {
    try {
      st.sql.exec("CREATE TABLE IF NOT EXISTS artery_meta (k TEXT PRIMARY KEY, v TEXT)");
      st.sql.exec("INSERT OR IGNORE INTO artery_meta (k, v) VALUES ('name', ?)", name);
    } catch {}
  }
  // Whether each class has an `init` operation: unknown until its first object starts.
  const hasInit = new Map();
  const NO_INIT = "no operation `init`";
  const STARTED = Symbol("started");
  function objectClass(Base, binding) {
    return class extends Base {
      // The class's `init` operation, once per instance of the class (each time the object
      // starts), before its first event, with other events held (blockConcurrencyWhile) until
      // it ends. A failure fails this event and leaves the next to try again.
      // Answers undefined once the object has started, else the promise to wait for.
      arteryReady(name) {
        if (this.arteryStarted === STARTED) return undefined;
        if (this.arteryStarted) return this.arteryStarted;
        if (hasInit.get(binding) === false) { this.arteryStarted = STARTED; return undefined; }
        const run = async () => {
          const [ok, out] = await object(this.ctx, this.env, binding, name, "init", "");
          if (ok) hasInit.set(binding, true);
          else if (out === NO_INIT) hasInit.set(binding, false);
          else throw new Error(`${binding} init: ${out}`);
        };
        const started = this.ctx.blockConcurrencyWhile ? this.ctx.blockConcurrencyWhile(run) : run();
        this.arteryStarted = started.then(() => { this.arteryStarted = STARTED; }, (e) => { this.arteryStarted = null; throw e; });
        return this.arteryStarted;
      }
      // After delete_all, before the next event: what `init` made went with everything else, so
      // the object starts again (init runs once more), and so did artery_meta, so the name is
      // written again where the runtime doesn't know it.
      arteryWiped() {
        if (!wiped.delete(this.ctx)) return;
        this.arteryStarted = null;
        if (!this.ctx.id.name && this.arteryName) remember(this.ctx.storage, this.arteryName);
      }
      async artery(op, args, name) {
        this.arteryWiped();
        let known = this.ctx.id.name ?? this.arteryName;
        if (name && !known) {
          this.arteryName = known = name;
          remember(this.ctx.storage, name);
        }
        try { if (this.arteryStarted !== STARTED) await this.arteryReady(name || known || ""); } catch (e) { return [false, String(e?.message ?? e)]; }
        return object(this.ctx, this.env, binding, name || known || "", op, args);
      }
      async alarm() {
        this.arteryWiped();
        const name = this.ctx.id.name ?? this.arteryName ?? remembered(this.ctx.storage) ?? "";
        if (this.arteryStarted !== STARTED) await this.arteryReady(name);
        const [ok, out] = await object(this.ctx, this.env, binding, name, "alarm", "");
        if (!ok) throw new Error(`${binding} alarm: ${out}`);
      }
      // WebSockets, with Cloudflare's hibernation API: the runtime holds the sockets, so the
      // object can be evicted between messages. Each is tagged with an id (its artery.Socket)
      // and carries the object's name in its attachment. The on_connect/on_message/on_close
      // operations run when the class declares them.
      async fetch(request) {
        if ((request.headers.get("upgrade") ?? "").toLowerCase() !== "websocket") {
          return new Response("Upgrade Required\n", { status: 426 });
        }
        this.arteryWiped();
        const name = decodeURIComponent(request.headers.get("x-artery-name") ?? "") || (this.ctx.id.name ?? "");
        try { if (this.arteryStarted !== STARTED) await this.arteryReady(name); } catch (e) {
          console.error(`artery: ${e?.message ?? e}`);
          return new Response("Internal Server Error\n", { status: 500 });
        }
        const [client, server] = Object.values(new WebSocketPair());
        const sid = crypto.randomUUID();
        this.ctx.acceptWebSocket(server, [sid, ...(socketTags(request.headers.get("x-artery-tags") ?? "") ?? [])]);
        server.serializeAttachment({ sid, name });
        await this.socketEvent(name, "on_connect", [{ id: sid }]);
        return new Response(null, { status: 101, webSocket: client });
      }
      async webSocketMessage(ws, message) {
        const a = ws.deserializeAttachment() ?? {};
        const text = typeof message === "string" ? message : dec.decode(message);
        await this.socketEvent(a.name ?? "", "on_message", [{ id: a.sid }, text]);
      }
      async webSocketClose(ws, code, reason) {
        const a = ws.deserializeAttachment() ?? {};
        await this.socketEvent(a.name ?? "", "on_close", [{ id: a.sid }, code ?? 1005, reason ?? ""]);
        try { ws.close(code, reason); } catch {}
      }
      async webSocketError(ws) {
        const a = ws.deserializeAttachment() ?? {};
        await this.socketEvent(a.name ?? "", "on_close", [{ id: a.sid }, 1006, "error"]);
      }
      async socketEvent(name, op, args) {
        this.arteryWiped();
        try { if (this.arteryStarted !== STARTED) await this.arteryReady(name); } catch (e) { console.error(`artery: ${e?.message ?? e}; ${op} didn't run`); return; }
        const [ok, out] = await object(this.ctx, this.env, binding, name, op, args.map((x) => JSON.stringify(x)).join("\n"));
        if (!ok && out !== `no operation \`${op}\``) console.error(`artery: ${binding} ${op}: ${out}`);
      }
    };
  }

  warmUp(options.warm ?? WARM_TIMES);
  fetch.object = object;
  fetch.objectClass = objectClass;
  fetch.stats = () => ({ pooled: pool.length, memory: pool.map((it) => it.inst.exports.memory.buffer.byteLength) });
  return fetch;
}
