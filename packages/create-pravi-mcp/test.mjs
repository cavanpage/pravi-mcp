#!/usr/bin/env node
/**
 * Tests for the scaffolder. Runs the real CLI as a subprocess against a temp
 * directory — no mocking, so a broken bin script fails here rather than in
 * someone's `npx`.
 */

import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, mkdir, writeFile, readdir } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const CLI = join(dirname(fileURLToPath(import.meta.url)), "index.mjs");

let passed = 0;
let failed = 0;

function check(name, ok, detail = "") {
  if (ok) {
    passed++;
    console.log(`  ✓ ${name}`);
  } else {
    failed++;
    console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ""}`);
  }
}

/** Run the CLI, resolving even on non-zero exit so we can assert on failures. */
async function cli(args, opts = {}) {
  try {
    const { stdout, stderr } = await run(process.execPath, [CLI, ...args], opts);
    return { code: 0, stdout, stderr };
  } catch (err) {
    return { code: err.code ?? 1, stdout: err.stdout ?? "", stderr: err.stderr ?? "" };
  }
}

const work = await mkdtemp(join(tmpdir(), "pravi-cli-test-"));

try {
  console.log("\nDiscovery");
  const list = await cli(["--list"]);
  check("--list exits 0", list.code === 0, list.stderr);
  check("--list finds hello-mcp", list.stdout.includes("hello-mcp"));
  check("--list finds oauth-mcp", list.stdout.includes("oauth-mcp"));
  check("--list finds proxy-mcp", list.stdout.includes("proxy-mcp"));
  check("--list shows descriptions", /hello-mcp\t\S/.test(list.stdout), JSON.stringify(list.stdout));

  const help = await cli(["--help"]);
  check("--help exits 0", help.code === 0);
  check("--help documents --template", help.stdout.includes("--template"));

  console.log("\nScaffolding");
  const projectDir = join(work, "my-server");
  const created = await cli(["my-server", "--template", "hello-mcp"], { cwd: work });
  check("scaffold exits 0", created.code === 0, created.stderr);
  check("reports success", created.stdout.includes("Created"), created.stdout);

  check("copies src/index.ts", existsSync(join(projectDir, "src/index.ts")));
  check("copies wrangler.jsonc", existsSync(join(projectDir, "wrangler.jsonc")));
  check("copies README.md", existsSync(join(projectDir, "README.md")));

  console.log("\nExclusions");
  check("omits node_modules", !existsSync(join(projectDir, "node_modules")));
  check("omits package-lock.json", !existsSync(join(projectDir, "package-lock.json")));
  check("omits .wrangler", !existsSync(join(projectDir, ".wrangler")));
  check("omits worker-configuration.d.ts", !existsSync(join(projectDir, "worker-configuration.d.ts")));

  console.log("\nRenaming");
  const pkg = JSON.parse(await readFile(join(projectDir, "package.json"), "utf8"));
  check("package.json name rewritten", pkg.name === "my-server", pkg.name);

  const wrangler = await readFile(join(projectDir, "wrangler.jsonc"), "utf8");
  check('wrangler name rewritten', wrangler.includes('"name": "my-server"'));
  check("old template name gone", !wrangler.includes('"name": "hello-mcp"'));
  check(
    "Durable Object binding NOT renamed",
    wrangler.includes('"name": "HELLO_MCP"'),
    "binding names must survive the rename",
  );
  check(
    "Durable Object class NOT renamed",
    wrangler.includes('"class_name": "HelloMCP"'),
  );

  console.log("\nOAuth template");
  const oauthDir = join(work, "secure-server");
  const oauth = await cli(["secure-server", "--template", "oauth-mcp"], { cwd: work });
  check("scaffold exits 0", oauth.code === 0, oauth.stderr);
  check("ships .dev.vars.example", existsSync(join(oauthDir, ".dev.vars.example")));
  check("omits real .dev.vars", !existsSync(join(oauthDir, ".dev.vars")));
  check("copies verify script", existsSync(join(oauthDir, "scripts/verify.mjs")));
  const oauthWrangler = await readFile(join(oauthDir, "wrangler.jsonc"), "utf8");
  check("OAUTH_KV binding survives rename", oauthWrangler.includes('"binding": "OAUTH_KV"'));
  check("mentions the verify step", oauth.stdout.includes("npm run verify"), oauth.stdout);

  console.log("\nProxy template");
  const proxyDir = join(work, "api-server");
  const proxy = await cli(["api-server", "--template", "proxy-mcp"], { cwd: work });
  check("scaffold exits 0", proxy.code === 0, proxy.stderr);
  check("copies the REST engine", existsSync(join(proxyDir, "src/rest.ts")));
  check("copies endpoint definitions", existsSync(join(proxyDir, "src/endpoints.ts")));
  const proxyWrangler = await readFile(join(proxyDir, "wrangler.jsonc"), "utf8");
  check("PROXY_MCP binding survives rename", proxyWrangler.includes('"name": "PROXY_MCP"'));
  check("project name applied", proxyWrangler.includes('"name": "api-server"'));

  console.log("\nError handling");
  const unknown = await cli(["x", "--template", "does-not-exist"], { cwd: work });
  check("unknown template exits non-zero", unknown.code !== 0);
  check("names the bad template", unknown.stderr.includes("does-not-exist"), unknown.stderr);

  const occupied = join(work, "occupied");
  await mkdir(occupied);
  await writeFile(join(occupied, "file.txt"), "x");
  const clash = await cli(["occupied", "--template", "hello-mcp"], { cwd: work });
  check("refuses non-empty directory", clash.code !== 0, clash.stderr);

  const badName = await cli(["Not_Valid", "--template", "hello-mcp"], { cwd: work });
  check("rejects invalid project name", badName.code !== 0, badName.stderr);

  const noTemplate = await cli(["some-dir"], { cwd: work });
  check("requires --template when non-interactive", noTemplate.code !== 0, noTemplate.stderr);

  const badFlag = await cli(["--nope"], { cwd: work });
  check("rejects unknown flags", badFlag.code !== 0);

  console.log("\nGitignore (dev checkout)");
  check("scaffolded project has .gitignore", existsSync(join(projectDir, ".gitignore")));
  check("no stray dotless gitignore", !existsSync(join(projectDir, "gitignore")));

  // npm strips .gitignore from tarballs, so the only way to catch a regression
  // is to pack for real and scaffold from the extracted package.
  console.log("\nGitignore (published package)");
  const packDir = join(work, "pack");
  await mkdir(packDir);
  const pkgRoot = dirname(CLI);
  const packed = await run("npm", ["pack", "--pack-destination", packDir, "--silent"], { cwd: pkgRoot });
  const tarball = packed.stdout.trim().split("\n").pop();
  await run("tar", ["-xzf", join(packDir, tarball), "-C", packDir]);

  const extractedCli = join(packDir, "package/index.mjs");
  check("tarball contains the CLI", existsSync(extractedCli));
  check(
    "tarball ships templates dotless",
    existsSync(join(packDir, "package/templates/hello-mcp/gitignore")),
    "vendor step should rename .gitignore -> gitignore",
  );

  const fromPkg = join(work, "from-package");
  const pkgRun = await run(process.execPath, [extractedCli, fromPkg, "--template", "hello-mcp"]);
  check("scaffold from tarball succeeds", pkgRun.stdout.includes("Created"), pkgRun.stderr);
  check("restores .gitignore", existsSync(join(fromPkg, ".gitignore")));
  check("removes dotless gitignore", !existsSync(join(fromPkg, "gitignore")));

  const ignored = await readFile(join(fromPkg, ".gitignore"), "utf8");
  check("gitignore covers node_modules", ignored.includes("node_modules"));

  console.log("\nIdempotence");
  const before = (await readdir(work)).sort();
  await cli(["my-server", "--template", "hello-mcp"], { cwd: work });
  const after = (await readdir(work)).sort();
  check("re-running does not clobber", JSON.stringify(before) === JSON.stringify(after));
} finally {
  await rm(work, { recursive: true, force: true });
}

console.log(`\n${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);
