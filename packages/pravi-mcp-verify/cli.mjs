#!/usr/bin/env node
/**
 * pravi-mcp-verify — check a remote MCP server for protocol conformance and
 * tool-design problems.
 *
 *   npx pravi-mcp-verify http://localhost:8787/mcp
 *   npx pravi-mcp-verify https://my.workers.dev/mcp --oauth
 *   npx pravi-mcp-verify http://localhost:8787/mcp --call roll_dice
 */

import { argv, exit, stdout } from "node:process";
import { formatReport, verify } from "./index.mjs";

function usage() {
  console.log(`
pravi-mcp-verify — conformance and design checks for remote MCP servers

Usage
  npx pravi-mcp-verify <url> [options]

Options
  --oauth              Also check the OAuth discovery surface (RFC 9728/8414)
  --token <token>      Bearer token for a protected server
  --call <tool>        Invoke a tool and check its result (repeatable)
  --args <json>        Arguments for the preceding --call (default: {})
  --json               Emit machine-readable JSON instead of a report
  --strict             Exit non-zero on warnings as well as failures
  -h, --help           Show this help

Examples
  npx pravi-mcp-verify http://localhost:8787/mcp
  npx pravi-mcp-verify http://localhost:8787/mcp --call roll_dice --args '{"sides":20}'
  npx pravi-mcp-verify https://my-server.workers.dev/mcp --oauth
`);
}

function parseArgs(args) {
  const opts = { url: null, oauth: false, token: null, calls: [], json: false, strict: false, help: false };

  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === "-h" || a === "--help") opts.help = true;
    else if (a === "--oauth") opts.oauth = true;
    else if (a === "--json") opts.json = true;
    else if (a === "--strict") opts.strict = true;
    else if (a === "--token") opts.token = args[++i] ?? null;
    else if (a === "--call") {
      const name = args[++i];
      if (!name) throw new Error("--call needs a tool name");
      opts.calls.push({ name, args: {} });
    } else if (a === "--args") {
      const raw = args[++i];
      if (!opts.calls.length) throw new Error("--args must follow a --call");
      try {
        opts.calls[opts.calls.length - 1].args = JSON.parse(raw);
      } catch {
        throw new Error(`--args is not valid JSON: ${raw}`);
      }
    } else if (a.startsWith("-")) throw new Error(`Unknown option: ${a}`);
    else if (!opts.url) opts.url = a;
    else throw new Error(`Unexpected argument: ${a}`);
  }
  return opts;
}

let opts;
try {
  opts = parseArgs(argv.slice(2));
} catch (err) {
  console.error(`\x1b[31m${err.message}\x1b[0m`);
  usage();
  exit(1);
}

if (opts.help || !opts.url) {
  usage();
  exit(opts.help ? 0 : 1);
}

let report;
try {
  report = await verify(opts);
} catch (err) {
  console.error(`\x1b[31mCould not verify ${opts.url}\x1b[0m`);
  console.error(`  ${err?.message ?? err}`);
  console.error(`\n  Is the server running? Try: curl -sS ${opts.url}\n`);
  exit(1);
}

if (opts.json) {
  stdout.write(`${JSON.stringify(report, null, 2)}\n`);
} else {
  stdout.write(formatReport(report, { plain: !stdout.isTTY }));
}

const bad = report.failed > 0 || (opts.strict && report.warned > 0);
exit(bad ? 1 : 0);
