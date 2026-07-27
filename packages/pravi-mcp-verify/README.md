# pravi-mcp-verify

Conformance **and design** checks for remote MCP servers.

```bash
npx pravi-mcp-verify http://localhost:8787/mcp
npx pravi-mcp-verify https://my-server.workers.dev/mcp --oauth
```

Zero dependencies. Works against any Streamable HTTP MCP server, not just
[Pravi templates](https://github.com/cavanpage/pravi-mcp).

## Why

Most MCP tooling checks whether your server speaks the protocol. That's the easy
part — the SDK handles it. **A server can be perfectly conformant and still be
useless**, because the model chooses tools by reading their descriptions, and
nothing validates those.

So this checks both:

| Group | Answers |
|---|---|
| **Protocol** | Does this server speak MCP correctly? |
| **Tool design** | Can a model actually *use* these tools? |
| **OAuth** | Is the auth surface spec-compliant? (`--oauth`) |

Failures are spec violations or things that will break. Warnings are design
problems that quietly degrade tool selection.

## What the design checks catch

Real issues, in roughly the order they show up in practice:

- **Undocumented parameters** — the model sees `limit: number` and has to guess.
  This one found four instances in our own templates the day it was written.
- Descriptions that just restate the tool name (`get_weather` → "Get weather")
- Descriptions too short to select on
- Duplicate tool names
- `inputSchema` that isn't an object schema
- Tool counts high enough to degrade selection accuracy
- `structuredContent` returned with no `outputSchema` to validate it against
- `outputSchema` declared but no `structuredContent` returned — a spec violation
- Structured output missing its own declared required fields
- Names that break `snake_case` convention

## Usage

```
npx pravi-mcp-verify <url> [options]

  --oauth              Also check the OAuth discovery surface (RFC 9728/8414)
  --token <token>      Bearer token for a protected server
  --call <tool>        Invoke a tool and check its result (repeatable)
  --args <json>        Arguments for the preceding --call
  --json               Machine-readable output
  --strict             Exit non-zero on warnings too
```

Exits non-zero when anything fails, so it drops straight into CI.

```bash
npx pravi-mcp-verify http://localhost:8787/mcp --call roll_dice --args '{"sides":20}'
```

## Library use

```js
import { verify, formatReport } from "pravi-mcp-verify";

const report = await verify({
  url: "http://localhost:8787/mcp",
  calls: [{ name: "search_orders", args: { status: "open" } }],
});

console.log(formatReport(report));
process.exit(report.failed === 0 ? 0 : 1);
```

`verify()` returns `{ url, groups, tools, passed, failed, warned }` and is
JSON-serializable. `McpClient` is exported separately if you want to drive a
server yourself:

```js
import { McpClient } from "pravi-mcp-verify/client";

const client = new McpClient("http://localhost:8787/mcp");
await client.initialize();
const { json } = await client.callTool("roll_dice", { sides: 20 });
```

## Notes

- Uses its own minimal MCP client rather than `@modelcontextprotocol/sdk`, on
  purpose: a verifier built on the SDK inherits the SDK's leniency, and the
  point is to see exactly what came back over the wire — including malformed
  responses the SDK would smooth over.
- Handles both plain-JSON and SSE-framed Streamable HTTP responses.
- With `--oauth` and no `--token`, protocol checks are skipped rather than
  reported as a wall of 401 failures.

## Development

```bash
node test.mjs      # 26 checks
```

Tests run real HTTP servers — one well-formed, several deliberately broken — and
assert each defect is caught. Testing a linter any other way doesn't prove much.
