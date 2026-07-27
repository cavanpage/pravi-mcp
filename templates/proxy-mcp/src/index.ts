/**
 * proxy-mcp — expose an existing REST API as MCP tools.
 *
 * The demo wraps Open Library (public, no API key) so it runs the moment you
 * clone it. To point it at your own API, change UPSTREAM below, put your
 * credentials in a secret, and rewrite src/endpoints.ts.
 *
 * The secret never reaches the model: it's attached to the upstream request by
 * src/rest.ts, and tool arguments have no way to influence it.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { McpAgent } from "agents/mcp";
import { endpoints } from "./endpoints";
import { registerEndpoints } from "./rest";

const UPSTREAM = "https://openlibrary.org";

export class ProxyMCP extends McpAgent<Env, never, never> {
  server = new McpServer({ name: "proxy-mcp", version: "0.1.0" });

  async init() {
    registerEndpoints(this.server, endpoints, {
      baseUrl: UPSTREAM,
      headers: buildAuthHeaders(this.env),
      // Two upstream calls could otherwise outlast the client's patience.
      timeoutMs: 8000,
    });
  }
}

/**
 * Open Library needs no auth, so this returns just a User-Agent. The shape is
 * what matters — this is where a real API's credentials go.
 *
 * Set one with:  npx wrangler secret put API_KEY
 */
function buildAuthHeaders(env: Env): Record<string, string> {
  const headers: Record<string, string> = {
    // Open Library asks API consumers to identify themselves.
    "user-agent": "proxy-mcp (https://github.com/cavanpage/pravi-mcp)",
  };

  if (env.API_KEY) {
    headers.authorization = `Bearer ${env.API_KEY}`;
    // Other common shapes, depending on the upstream:
    //   headers["x-api-key"] = env.API_KEY;
    //   headers.authorization = `Basic ${btoa(`${env.API_USER}:${env.API_KEY}`)}`;
  }

  return headers;
}

const mcp = ProxyMCP.serve("/mcp", { binding: "PROXY_MCP" });

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> | Response {
    const url = new URL(request.url);

    if (url.pathname === "/mcp" || url.pathname.startsWith("/mcp/")) {
      return mcp.fetch(request, env, ctx);
    }
    if (url.pathname === "/") {
      return new Response(landingPage(url.origin), {
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }
    return new Response("Not found", { status: 404 });
  },
} satisfies ExportedHandler<Env>;

function landingPage(origin: string): string {
  const endpoint = `${origin}/mcp`;
  return `<!doctype html>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>proxy-mcp</title>
<style>
  :root { color-scheme: light dark; }
  body { font: 16px/1.6 ui-sans-serif, system-ui, sans-serif; max-width: 42rem;
         margin: 4rem auto; padding: 0 1.25rem; }
  code, pre { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: .875rem; }
  pre { padding: 1rem; border-radius: .5rem; overflow-x: auto;
        background: color-mix(in srgb, currentColor 8%, transparent); }
  h1 { margin-bottom: .25rem; }
  .sub { opacity: .7; margin-top: 0; }
</style>
<h1>proxy-mcp</h1>
<p class="sub">A REST API exposed as MCP tools, running on Cloudflare Workers.</p>
<p>MCP endpoint: <code>${endpoint}</code></p>
<pre><code>claude mcp add --transport http proxy-mcp ${endpoint}</code></pre>
<p class="sub">Tools: ${endpoints.map((e) => `<code>${e.tool}</code>`).join(", ")}</p>
`;
}
