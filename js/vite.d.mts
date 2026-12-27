import type { Plugin } from "vite";

/** Artery's Vite plugin: put it before cloudflare() in vite.config.ts. */
export function artery(): Plugin;
export default artery;
