# hello-mcp

A remote MCP server that runs on the **Cloudflare Workers free plan**. Clone it,
deploy it, connect a client, call a tool. No credit card, no custom domain.

Four tools, chosen to show the three shapes almost every real MCP server uses:

| Tool | Shape |
|---|---|
| `roll_dice` | pure compute — no network, no state |
| `remember` / `recall` | persistent state (Durable Object SQLite) |
| `get_weather` | external API call (Open-Meteo, no API key needed) |

## Run it locally

No Cloudflare account required for this part.

```bash
npm install
npm run dev          # http://localhost:8787
```

Open <http://localhost:8787> in a browser for the install snippet, or point a
client straight at `http://localhost:8787/mcp`.

## Deploy it

```bash
npx wrangler login
npm run deploy
```

You get `https://hello-mcp.<your-subdomain>.workers.dev`, with the MCP endpoint
at `/mcp`. Change `name` in [wrangler.jsonc](wrangler.jsonc) to claim a
different URL.

## Connect a client

**Claude Code:**

```bash
claude mcp add --transport http hello-mcp https://hello-mcp.<your-subdomain>.workers.dev/mcp
```

**Any client that takes a JSON config:**

```json
{
  "mcpServers": {
    "hello-mcp": {
      "type": "http",
      "url": "https://hello-mcp.<your-subdomain>.workers.dev/mcp"
    }
  }
}
```

Then ask it to roll 3d20, or what the weather is in Austin.

## Add your own tool

Everything lives in [src/index.ts](src/index.ts). Register tools inside
`init()`:

```ts
this.server.registerTool(
  "my_tool",
  {
    description: "What this does — the model reads this to decide when to call it.",
    inputSchema: { query: z.string() },
  },
  async ({ query }) => ({
    content: [{ type: "text", text: `You said: ${query}` }],
  }),
);
```

Write the `description` for the model, not for a human skimming docs. It is the
only thing the model has when deciding whether to call your tool.

## Things worth knowing

- **Transport is Streamable HTTP** at `/mcp`. SSE is deprecated in the MCP spec;
  this template deliberately doesn't ship it.
- **There is no auth.** Anyone with the URL can call every tool. Fine for a
  demo — not fine for anything touching private data or a paid API key.
- **`wrangler types`, not `@cloudflare/workers-types`.** The published types
  package conflicts with the version `agents` pins. Run `npm run cf-typegen`
  after changing bindings in `wrangler.jsonc`.
- **Never edit a migration tag** in `wrangler.jsonc` after deploying. Append a
  new one.
- **10 ms CPU per request on free.** Waiting on `fetch()` doesn't count toward
  it, so API-proxy tools are fine. Heavy parsing or crypto is not — see
  [free-tier-limits.md](../../docs/free-tier-limits.md).

## Verify it yourself

A raw protocol check without any MCP client — handshake, session, tool calls:

```bash
npm run dev &
curl -s http://localhost:8787/mcp \
  -H 'content-type: application/json' \
  -H 'accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{
        "protocolVersion":"2025-06-18","capabilities":{},
        "clientInfo":{"name":"curl","version":"0"}}}'
```

You should get a `200` with `"serverInfo":{"name":"hello-mcp"...}` and an
`mcp-session-id` response header. Pass that header on subsequent
`tools/list` and `tools/call` requests.
