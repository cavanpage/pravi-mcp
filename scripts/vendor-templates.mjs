#!/usr/bin/env node
/**
 * Copy templates/ into packages/create-pravi-mcp/templates so they ship inside
 * the published npm package. Run automatically by `npm pack` / `npm publish`
 * via the package's `prepack` script.
 *
 * Build artifacts and secrets are excluded here as well as in the CLI — a
 * published package that carried someone's .dev.vars would be a bad day.
 */

import { cp, readdir, rename, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SRC = join(ROOT, "templates");
const DEST = join(ROOT, "packages/create-pravi-mcp/templates");

const SKIP = new Set([
  "node_modules",
  ".wrangler",
  "dist",
  "package-lock.json",
  ".dev.vars",
  "worker-configuration.d.ts",
  ".DS_Store",
]);

await rm(DEST, { recursive: true, force: true });
await cp(SRC, DEST, {
  recursive: true,
  filter: (src) => !SKIP.has(basename(src)),
});

const vendored = (await readdir(DEST, { withFileTypes: true }))
  .filter((e) => e.isDirectory())
  .map((e) => e.name);

// npm silently excludes .gitignore from published tarballs, so a scaffolded
// project would arrive without one and users would commit node_modules and
// .dev.vars. Ship it dotless; the CLI restores the dot on scaffold.
for (const name of vendored) {
  const dotted = join(DEST, name, ".gitignore");
  if (existsSync(dotted)) await rename(dotted, join(DEST, name, "gitignore"));
}

console.log(`Vendored ${vendored.length} template(s): ${vendored.join(", ")}`);
