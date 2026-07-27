#!/usr/bin/env node
/**
 * create-pravi-mcp — scaffold a remote MCP server from a Pravi template.
 *
 * Zero dependencies on purpose: `npx create-pravi-mcp` should start in about a
 * second, not after installing a prompt library and its 40 transitive deps.
 */

import { cp, readdir, readFile, rename as renameFile, writeFile, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createInterface } from "node:readline/promises";
import { stdin, stdout, argv, exit } from "node:process";

const HERE = dirname(fileURLToPath(import.meta.url));

/**
 * Templates ship inside the published package (see the `prepack` script). When
 * running from a repo checkout they live two levels up instead.
 */
const TEMPLATE_ROOT = existsSync(join(HERE, "templates"))
  ? join(HERE, "templates")
  : resolve(HERE, "../../templates");

/** Never copy these into a new project. */
const SKIP = new Set([
  "node_modules",
  ".wrangler",
  "dist",
  "package-lock.json",
  ".dev.vars",
  "worker-configuration.d.ts",
  ".DS_Store",
]);

/** Post-scaffold instructions. Presentation, so it lives here not in templates. */
const NEXT_STEPS = {
  "hello-mcp": [
    "npm install",
    "npm run dev          # http://localhost:8787 — no Cloudflare account needed",
    "npm run deploy       # after `npx wrangler login`",
  ],
  "oauth-mcp": [
    "npm install",
    "cp .dev.vars.example .dev.vars    # then add your GitHub OAuth app creds",
    "npm run dev          # http://localhost:8787",
    "npm run verify       # 25 protocol checks, in a second terminal",
  ],
  "proxy-mcp": [
    "npm install",
    "npm run dev          # http://localhost:8787 — wraps a public API, no key needed",
    "npm run verify       # checks tool design too, in a second terminal",
  ],
};

const DEFAULT_STEPS = ["npm install", "npm run dev"];

const c = {
  bold: (s) => `\x1b[1m${s}\x1b[0m`,
  dim: (s) => `\x1b[2m${s}\x1b[0m`,
  green: (s) => `\x1b[32m${s}\x1b[0m`,
  red: (s) => `\x1b[31m${s}\x1b[0m`,
  cyan: (s) => `\x1b[36m${s}\x1b[0m`,
};

async function listTemplates() {
  const entries = await readdir(TEMPLATE_ROOT, { withFileTypes: true });
  const templates = [];
  for (const e of entries) {
    if (!e.isDirectory()) continue;
    let description = "";
    try {
      const pkg = JSON.parse(await readFile(join(TEMPLATE_ROOT, e.name, "package.json"), "utf8"));
      description = pkg.description ?? "";
    } catch {
      // A template without a readable package.json is still usable.
    }
    templates.push({ name: e.name, description });
  }
  return templates.sort((a, b) => a.name.localeCompare(b.name));
}

/** Valid as both an npm package name and a Cloudflare Worker name. */
function validateProjectName(name) {
  if (!name) return "Project name is required.";
  if (name.length > 54) return "Project name must be 54 characters or fewer.";
  if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) {
    return "Use lowercase letters, digits and hyphens, starting with a letter or digit.";
  }
  return null;
}

function usage(templates) {
  console.log(`
${c.bold("create-pravi-mcp")} — scaffold a remote MCP server

${c.bold("Usage")}
  npx create-pravi-mcp [directory] [--template <name>]

${c.bold("Options")}
  -t, --template <name>   Template to use
  -l, --list              List available templates
  -h, --help              Show this help

${c.bold("Templates")}
${templates.map((t) => `  ${c.cyan(t.name.padEnd(12))} ${t.description}`).join("\n")}

${c.bold("Examples")}
  npx create-pravi-mcp
  npx create-pravi-mcp my-server --template oauth-mcp
`);
}

function parseArgs(args) {
  const opts = { dir: null, template: null, help: false, list: false };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "-h" || a === "--help") opts.help = true;
    else if (a === "-l" || a === "--list") opts.list = true;
    else if (a === "-t" || a === "--template") opts.template = args[++i] ?? null;
    else if (a.startsWith("--template=")) opts.template = a.slice("--template=".length);
    else if (a.startsWith("-")) throw new Error(`Unknown option: ${a}`);
    else if (opts.dir === null) opts.dir = a;
    else throw new Error(`Unexpected argument: ${a}`);
  }
  return opts;
}

/**
 * npm strips `.gitignore` from published tarballs, so templates ship it as
 * `gitignore` (see scripts/vendor-templates.mjs). Put the dot back, or a
 * scaffolded project would happily commit node_modules and .dev.vars.
 */
async function restoreGitignore(targetDir) {
  const dotless = join(targetDir, "gitignore");
  if (existsSync(dotless) && !existsSync(join(targetDir, ".gitignore"))) {
    await renameFile(dotless, join(targetDir, ".gitignore"));
  }
}

/** Rewrite the template's own name to the new project name. */
async function rename(targetDir, templateName, projectName) {
  const pkgPath = join(targetDir, "package.json");
  try {
    const pkg = JSON.parse(await readFile(pkgPath, "utf8"));
    pkg.name = projectName;
    await writeFile(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);
  } catch {
    // No package.json — nothing to rename.
  }

  // wrangler.jsonc is JSONC, so this is a targeted string replace rather than a
  // parse. Matching the template's exact name avoids touching binding names
  // like "HELLO_MCP", which also live under a "name" key.
  const wranglerPath = join(targetDir, "wrangler.jsonc");
  try {
    const text = await readFile(wranglerPath, "utf8");
    const needle = `"name": "${templateName}"`;
    if (text.includes(needle)) {
      await writeFile(wranglerPath, text.replace(needle, `"name": "${projectName}"`));
    }
  } catch {
    // No wrangler.jsonc — nothing to rename.
  }
}

async function main() {
  const templates = await listTemplates();
  if (!templates.length) {
    console.error(c.red(`No templates found in ${TEMPLATE_ROOT}`));
    exit(1);
  }

  let opts;
  try {
    opts = parseArgs(argv.slice(2));
  } catch (err) {
    console.error(c.red(err.message));
    usage(templates);
    exit(1);
  }

  if (opts.help) {
    usage(templates);
    return;
  }
  if (opts.list) {
    for (const t of templates) console.log(`${t.name}\t${t.description}`);
    return;
  }

  const interactive = stdin.isTTY && stdout.isTTY;
  const rl = interactive ? createInterface({ input: stdin, output: stdout }) : null;

  try {
    // ---------------------------------------------------------- template
    let template = opts.template;
    if (template && !templates.some((t) => t.name === template)) {
      console.error(c.red(`Unknown template: ${template}`));
      console.error(`Available: ${templates.map((t) => t.name).join(", ")}`);
      exit(1);
    }
    if (!template) {
      if (!rl) {
        console.error(c.red("--template is required when not running interactively."));
        usage(templates);
        exit(1);
      }
      console.log(`\n${c.bold("Which template?")}\n`);
      templates.forEach((t, i) => {
        console.log(`  ${c.cyan(String(i + 1))}. ${c.bold(t.name)}`);
        if (t.description) console.log(`     ${c.dim(t.description)}`);
      });
      while (!template) {
        const answer = (await rl.question(`\nTemplate ${c.dim("[1]")}: `)).trim() || "1";
        const byIndex = templates[Number(answer) - 1];
        const byName = templates.find((t) => t.name === answer);
        if (byIndex || byName) template = (byIndex ?? byName).name;
        else console.log(c.red("  Pick a number or a template name."));
      }
    }

    // ------------------------------------------------------ project name
    let dir = opts.dir;
    if (!dir) {
      if (!rl) {
        console.error(c.red("A target directory is required when not running interactively."));
        exit(1);
      }
      while (!dir) {
        const answer = (await rl.question(`\nProject name ${c.dim(`[my-${template}]`)}: `)).trim();
        const candidate = answer || `my-${template}`;
        const problem = validateProjectName(basename(candidate));
        if (problem) console.log(c.red(`  ${problem}`));
        else dir = candidate;
      }
    }

    const projectName = basename(resolve(dir));
    const problem = validateProjectName(projectName);
    if (problem) {
      console.error(c.red(problem));
      exit(1);
    }

    const targetDir = resolve(dir);
    if (existsSync(targetDir)) {
      const info = await stat(targetDir);
      if (!info.isDirectory()) {
        console.error(c.red(`${targetDir} exists and is not a directory.`));
        exit(1);
      }
      if ((await readdir(targetDir)).length > 0) {
        console.error(c.red(`${targetDir} already exists and is not empty.`));
        exit(1);
      }
    }

    // ------------------------------------------------------------- copy
    await cp(join(TEMPLATE_ROOT, template), targetDir, {
      recursive: true,
      filter: (src) => !SKIP.has(basename(src)),
    });
    await restoreGitignore(targetDir);
    await rename(targetDir, template, projectName);

    // ------------------------------------------------------------- done
    const steps = NEXT_STEPS[template] ?? DEFAULT_STEPS;
    console.log(`\n${c.green("✓")} Created ${c.bold(projectName)} from ${c.cyan(template)}\n`);
    console.log(`  cd ${dir}`);
    for (const step of steps) console.log(`  ${step}`);
    console.log(`\n${c.dim(`See ${dir}/README.md for the full walkthrough.`)}\n`);
  } finally {
    rl?.close();
  }
}

main().catch((err) => {
  console.error(c.red(err?.stack ?? String(err)));
  exit(1);
});
