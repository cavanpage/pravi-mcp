#!/usr/bin/env node
/**
 * Tests for the verifier.
 *
 * The only honest way to test a linter is to feed it broken input and assert it
 * complains. These spin up real HTTP servers speaking MCP — one well-formed,
 * several deliberately defective — and check that each defect is caught.
 */

import { createServer } from "node:http";
import { verify, formatReport } from "./index.mjs";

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

/** Minimal MCP server over Streamable HTTP, configurable per test. */
function mockServer({ tools = [], callResult = null, brokenUnknownMethod = false }) {
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      let msg = {};
      try {
        msg = JSON.parse(body);
      } catch {
        /* fall through to error below */
      }

      const send = (payload) => {
        res.writeHead(200, { "content-type": "application/json", "mcp-session-id": "test-session" });
        res.end(JSON.stringify(payload));
      };
      const ok = (result) => send({ jsonrpc: "2.0", id: msg.id, result });

      switch (msg.method) {
        case "initialize":
          return ok({
            protocolVersion: "2025-06-18",
            capabilities: { tools: {} },
            serverInfo: { name: "mock", version: "1.0.0" },
          });
        case "notifications/initialized":
          res.writeHead(202);
          return res.end();
        case "tools/list":
          return ok({ tools });
        case "tools/call": {
          const name = msg.params?.name;
          if (!tools.some((t) => t.name === name)) {
            return send({ jsonrpc: "2.0", id: msg.id, error: { code: -32602, message: "Unknown tool" } });
          }
          return ok(callResult ?? { content: [{ type: "text", text: "ok" }] });
        }
        default:
          if (brokenUnknownMethod) return ok({});
          return send({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "Method not found" } });
      }
    });
  });

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({ url: `http://127.0.0.1:${port}/mcp`, close: () => new Promise((r) => server.close(r)) });
    });
  });
}

const GOOD_TOOL = {
  name: "search_orders",
  description: "Search customer orders by status or date range. Use when asked about order history.",
  inputSchema: {
    type: "object",
    properties: { status: { type: "string", description: "Order status to filter by" } },
  },
};

const named = (results, needle) => results.find((x) => x.name.includes(needle));
const flat = (report) => report.groups.flatMap((g) => g.results);

// -------------------------------------------------------------- well-formed
console.log("\nWell-formed server");
{
  const srv = await mockServer({ tools: [GOOD_TOOL] });
  const report = await verify({ url: srv.url });
  check("no failures", report.failed === 0, JSON.stringify(flat(report).filter((x) => x.status === "fail"), null, 2));
  check("no warnings", report.warned === 0, JSON.stringify(flat(report).filter((x) => x.status === "warn"), null, 2));
  check("some checks ran", report.passed > 10, `${report.passed} passed`);
  check("discovers the tool", report.tools.length === 1);
  await srv.close();
}

// ------------------------------------------------------------ design faults
console.log("\nCatches missing description");
{
  const srv = await mockServer({
    tools: [{ name: "do_thing", inputSchema: { type: "object", properties: {} } }],
  });
  const report = await verify({ url: srv.url });
  check("flags it as a failure", report.failed > 0);
  check("names the problem", named(flat(report), "has a description")?.status === "fail");
  await srv.close();
}

console.log("\nCatches description that only restates the name");
{
  const srv = await mockServer({
    tools: [{ name: "get_weather", description: "Get weather", inputSchema: { type: "object", properties: {} } }],
  });
  const report = await verify({ url: srv.url });
  check("warns about thin description", named(flat(report), "substantive")?.status === "warn");
  check("warns it adds nothing beyond the name", named(flat(report), "beyond the name")?.status === "warn");
  await srv.close();
}

console.log("\nCatches duplicate tool names");
{
  const srv = await mockServer({ tools: [GOOD_TOOL, { ...GOOD_TOOL }] });
  const report = await verify({ url: srv.url });
  check("flags duplicates", named(flat(report), "unique")?.status === "fail");
  await srv.close();
}

console.log("\nCatches non-object inputSchema");
{
  const srv = await mockServer({
    tools: [{ name: "bad_schema", description: "A tool whose input schema is the wrong shape entirely.", inputSchema: { type: "string" } }],
  });
  const report = await verify({ url: srv.url });
  check("flags the schema", named(flat(report), "inputSchema is an object schema")?.status === "fail");
  await srv.close();
}

console.log("\nCatches undocumented parameters");
{
  const srv = await mockServer({
    tools: [{
      name: "search_things",
      description: "Search for things in the catalogue by free-text query string.",
      inputSchema: { type: "object", properties: { q: { type: "string" } } },
    }],
  });
  const report = await verify({ url: srv.url });
  check("warns on undocumented param", named(flat(report), "parameters are documented")?.status === "warn");
  await srv.close();
}

console.log("\nCatches bad naming convention");
{
  const srv = await mockServer({
    tools: [{ name: "SearchOrders", description: "Search customer orders by status or date range.", inputSchema: { type: "object", properties: {} } }],
  });
  const report = await verify({ url: srv.url });
  check("warns on camelCase name", named(flat(report), "snake_case")?.status === "warn");
  await srv.close();
}

console.log("\nWarns when tool count is unwieldy");
{
  const many = Array.from({ length: 45 }, (_, i) => ({
    ...GOOD_TOOL,
    name: `tool_${i}`,
  }));
  const srv = await mockServer({ tools: many });
  const report = await verify({ url: srv.url });
  check("warns about selection accuracy", named(flat(report), "tool count is manageable")?.status === "warn");
  await srv.close();
}

// ----------------------------------------------------------- protocol fault
console.log("\nCatches unknown method not erroring");
{
  const srv = await mockServer({ tools: [GOOD_TOOL], brokenUnknownMethod: true });
  const report = await verify({ url: srv.url });
  check("flags missing JSON-RPC error", named(flat(report), "unknown method")?.status === "fail");
  await srv.close();
}

// ------------------------------------------------------------ runtime faults
console.log("\nTool call checks");
{
  const srv = await mockServer({
    tools: [GOOD_TOOL],
    callResult: { content: [{ type: "text", text: "found 3 orders" }] },
  });
  const report = await verify({ url: srv.url, calls: [{ name: "search_orders" }] });
  check("passes a healthy call", report.failed === 0, JSON.stringify(flat(report).filter((x) => x.status === "fail")));
  check("ran the call group", report.groups.some((g) => g.name.includes("search_orders")));
  await srv.close();
}

console.log("\nCatches outputSchema with no structuredContent");
{
  const srv = await mockServer({
    tools: [{
      ...GOOD_TOOL,
      outputSchema: { type: "object", properties: { count: { type: "number" } }, required: ["count"] },
    }],
    callResult: { content: [{ type: "text", text: "3" }] },
  });
  const report = await verify({ url: srv.url, calls: [{ name: "search_orders" }] });
  check("flags the missing structuredContent", named(flat(report), "returns structuredContent")?.status === "fail");
  await srv.close();
}

console.log("\nCatches structuredContent with no outputSchema");
{
  const srv = await mockServer({
    tools: [GOOD_TOOL],
    callResult: { content: [{ type: "text", text: "{}" }], structuredContent: { count: 3 } },
  });
  const report = await verify({ url: srv.url, calls: [{ name: "search_orders" }] });
  check("warns about unvalidatable output", named(flat(report), "without outputSchema")?.status === "warn");
  await srv.close();
}

console.log("\nCatches missing required field in structuredContent");
{
  const srv = await mockServer({
    tools: [{
      ...GOOD_TOOL,
      outputSchema: { type: "object", properties: { count: { type: "number" } }, required: ["count"] },
    }],
    callResult: { content: [{ type: "text", text: "{}" }], structuredContent: { other: 1 } },
  });
  const report = await verify({ url: srv.url, calls: [{ name: "search_orders" }] });
  check("flags the missing field", named(flat(report), "required fields")?.status === "fail");
  await srv.close();
}

console.log("\nHandles a tool that isn't there");
{
  const srv = await mockServer({ tools: [GOOD_TOOL] });
  const report = await verify({ url: srv.url, calls: [{ name: "nope" }] });
  check("reports it as a failure", named(flat(report), "nope: tool exists")?.status === "fail");
  await srv.close();
}

// ------------------------------------------------------------------ plumbing
console.log("\nPlumbing");
{
  const srv = await mockServer({ tools: [GOOD_TOOL] });
  const report = await verify({ url: srv.url });

  const plain = formatReport(report, { plain: true });
  check("plain report has no ANSI codes", !/\x1b\[/.test(plain));
  check("report mentions the url", plain.includes(srv.url));
  check("report is JSON-serializable", typeof JSON.stringify(report) === "string");

  let threw = false;
  try {
    await verify({});
  } catch {
    threw = true;
  }
  check("verify() requires a url", threw);

  await srv.close();
}

console.log("\nSSE transport");
{
  // Streamable HTTP servers may answer with an SSE frame instead of plain JSON.
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const msg = JSON.parse(body || "{}");
      if (msg.method === "notifications/initialized") {
        res.writeHead(202);
        return res.end();
      }
      const result =
        msg.method === "initialize"
          ? { protocolVersion: "2025-06-18", capabilities: {}, serverInfo: { name: "sse", version: "1.0.0" } }
          : msg.method === "tools/list"
            ? { tools: [GOOD_TOOL] }
            : null;
      const payload = result
        ? { jsonrpc: "2.0", id: msg.id, result }
        : { jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: "Method not found" } };
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(`event: message\ndata: ${JSON.stringify(payload)}\n\n`);
    });
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${server.address().port}/mcp`;

  const report = await verify({ url });
  check("parses SSE-framed responses", report.failed === 0, JSON.stringify(flat(report).filter((x) => x.status === "fail")));
  check("finds tools over SSE", report.tools.length === 1);

  await new Promise((r) => server.close(r));
}

console.log(`\n${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);
