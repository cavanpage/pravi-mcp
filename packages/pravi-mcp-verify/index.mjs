/**
 * pravi-mcp-verify — library API.
 *
 * Use this from a template's own test script:
 *
 *   import { verify, formatReport } from "pravi-mcp-verify";
 *   const report = await verify({ url: "http://localhost:8787/mcp" });
 *   console.log(formatReport(report));
 *   process.exit(report.failed === 0 ? 0 : 1);
 */

import { McpClient } from "./lib/client.mjs";
import { checkDesign, checkOAuth, checkProtocol, checkToolCall, FAIL, PASS, WARN } from "./lib/checks.mjs";

export { McpClient, checkProtocol, checkDesign, checkOAuth, checkToolCall };

/**
 * Run the check suite against a server.
 *
 * @param {object} opts
 * @param {string} opts.url            MCP endpoint, e.g. http://localhost:8787/mcp
 * @param {string} [opts.token]        Bearer token for protected servers
 * @param {boolean} [opts.oauth]       Also check the OAuth discovery surface
 * @param {Array<{name: string, args?: object}>} [opts.calls]  Tools to invoke
 * @param {number} [opts.timeoutMs]
 */
export async function verify({ url, token = null, oauth = false, calls = [], timeoutMs = 15000 }) {
  if (!url) throw new Error("verify() requires a url");

  const groups = [];

  // An unauthenticated server can't be introspected once auth is on, so run the
  // OAuth surface checks first — they're the ones that work without a token.
  if (oauth) {
    groups.push({ name: "OAuth surface", results: await checkOAuth(url, url) });
  }

  const client = new McpClient(url, { token, timeoutMs });

  let tools = [];
  if (oauth && !token) {
    // Protocol checks would all fail with 401 and drown the real signal.
    groups.push({
      name: "Protocol",
      results: [{ status: WARN, name: "protocol checks skipped", detail: "server requires auth; pass --token to run them" }],
    });
  } else {
    const protocol = await checkProtocol(client);
    tools = protocol.tools;
    groups.push({ name: "Protocol", results: protocol.results });
    groups.push({ name: "Tool design", results: checkDesign(tools) });

    for (const call of calls) {
      groups.push({
        name: `Tool call: ${call.name}`,
        results: await checkToolCall(client, tools, call.name, call.args ?? {}),
      });
    }
  }

  const all = groups.flatMap((g) => g.results);
  return {
    url,
    groups,
    tools,
    passed: all.filter((x) => x.status === PASS).length,
    failed: all.filter((x) => x.status === FAIL).length,
    warned: all.filter((x) => x.status === WARN).length,
  };
}

const color = {
  green: (s) => `\x1b[32m${s}\x1b[0m`,
  red: (s) => `\x1b[31m${s}\x1b[0m`,
  yellow: (s) => `\x1b[33m${s}\x1b[0m`,
  bold: (s) => `\x1b[1m${s}\x1b[0m`,
  dim: (s) => `\x1b[2m${s}\x1b[0m`,
};

/** Render a report for a terminal. Set `plain` to drop ANSI colors. */
export function formatReport(report, { plain = false } = {}) {
  const c = plain
    ? { green: (s) => s, red: (s) => s, yellow: (s) => s, bold: (s) => s, dim: (s) => s }
    : color;

  const lines = [`\n${c.bold(`Verifying ${report.url}`)}`];

  for (const group of report.groups) {
    if (!group.results.length) continue;
    lines.push(`\n${c.bold(group.name)}`);
    for (const item of group.results) {
      const mark =
        item.status === PASS ? c.green("✓") : item.status === FAIL ? c.red("✗") : c.yellow("!");
      lines.push(`  ${mark} ${item.name}`);
      if (item.status !== PASS && item.detail) lines.push(`      ${c.dim(item.detail)}`);
    }
  }

  const summary = [
    c.green(`${report.passed} passed`),
    report.failed ? c.red(`${report.failed} failed`) : `${report.failed} failed`,
    report.warned ? c.yellow(`${report.warned} warnings`) : `${report.warned} warnings`,
  ].join(", ");

  lines.push(`\n${summary}\n`);
  return lines.join("\n");
}
