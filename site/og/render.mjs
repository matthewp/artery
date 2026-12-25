// Renders og/og.html to public/og.png (1200x630), the image behind og:image.
//
//   npm install --no-save playwright-core && npx playwright-core install chromium-headless-shell
//   node og/render.mjs
//
// It takes the heart from HEART in app/home.blood, so the card keeps up with the homepage.
// Set CHROMIUM to use a Chromium you already have. Fonts come from Google Fonts.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const site = path.dirname(here);
const require = createRequire(path.join(site, "package.json"));
let chromium;
try { ({ chromium } = require("playwright-core")); }
catch { try { ({ chromium } = require("playwright")); } catch { console.error("og: needs playwright-core (npm install --no-save playwright-core)"); process.exit(1); } }

const home = fs.readFileSync(path.join(site, "app/home.blood"), "utf8");
const heart = /priv const HEART: str = r##"([\s\S]*?)"##/.exec(home)?.[1];
if (!heart) { console.error("og: couldn't find HEART in app/home.blood"); process.exit(1); }
const html = fs.readFileSync(path.join(here, "og.html"), "utf8").replace("<!--HEART-->", heart);

const out = process.argv[2] ?? path.join(site, "public/og.png");
const browser = await chromium.launch(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : {});
const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
await page.setContent(html, { waitUntil: "networkidle" });
await page.evaluate(() => document.fonts.ready);
await page.screenshot({ path: out, type: "png" });
await browser.close();
console.log(`og: wrote ${path.relative(process.cwd(), out)} (${fs.statSync(out).size} bytes)`);
