/**
 * hello-mcp — a remote MCP server that runs on the Cloudflare Workers free plan.
 *
 * It demonstrates the three things almost every real MCP server does:
 *   1. pure compute            -> roll_dice
 *   2. persistent state        -> remember / recall  (Durable Object SQLite)
 *   3. calling an external API -> get_weather        (no API key required)
 *
 * Transport is Streamable HTTP at POST /mcp. There is no auth — anyone with the
 * URL can call these tools. That is fine for a demo; see templates/oauth-mcp
 * before you put anything private behind it.
 */

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { McpAgent } from "agents/mcp";
import { z } from "zod";

/** Per-session state. Persisted in the Durable Object's SQLite storage. */
type State = {
  notes: Record<string, string>;
};

export class HelloMCP extends McpAgent<Env, State, {}> {
  server = new McpServer({
    name: "hello-mcp",
    version: "0.1.0",
  });

  initialState: State = { notes: {} };

  async init() {
    // ---------------------------------------------------------------- compute
    this.server.registerTool(
      "roll_dice",
      {
        description:
          "Roll dice using standard notation and return the individual rolls and total.",
        // .describe() flows into the JSON Schema the model sees. Without it the
        // model gets a bare type and has to guess what the parameter means.
        inputSchema: {
          sides: z
            .number()
            .int()
            .min(2)
            .max(1000)
            .default(6)
            .describe("Number of sides on each die, e.g. 20 for a d20."),
          count: z
            .number()
            .int()
            .min(1)
            .max(100)
            .default(1)
            .describe("How many dice to roll."),
        },
      },
      async ({ sides, count }) => {
        const rolls = Array.from(
          { length: count },
          () => 1 + Math.floor(Math.random() * sides),
        );
        const total = rolls.reduce((a, b) => a + b, 0);
        return {
          content: [
            {
              type: "text",
              text: `${count}d${sides} -> [${rolls.join(", ")}] total ${total}`,
            },
          ],
        };
      },
    );

    // ------------------------------------------------------------------ state
    this.server.registerTool(
      "remember",
      {
        description:
          "Store a short note under a key. Notes persist for this MCP session.",
        inputSchema: {
          key: z
            .string()
            .min(1)
            .max(64)
            .describe("Short identifier to store the note under, e.g. \"project\"."),
          value: z.string().min(1).max(4096).describe("The note text to store."),
        },
      },
      async ({ key, value }) => {
        this.setState({ notes: { ...this.state.notes, [key]: value } });
        return { content: [{ type: "text", text: `Remembered "${key}".` }] };
      },
    );

    this.server.registerTool(
      "recall",
      {
        description:
          "Read back a note stored with `remember`. Omit the key to list every key.",
        inputSchema: {
          key: z
            .string()
            .max(64)
            .optional()
            .describe("Key of the note to read back. Omit to list all stored keys."),
        },
      },
      async ({ key }) => {
        const { notes } = this.state;
        if (!key) {
          const keys = Object.keys(notes);
          return {
            content: [
              {
                type: "text",
                text: keys.length
                  ? `Stored keys: ${keys.join(", ")}`
                  : "Nothing stored yet.",
              },
            ],
          };
        }
        const value = notes[key];
        return {
          content: [
            { type: "text", text: value ?? `No note stored under "${key}".` },
          ],
          isError: value === undefined,
        };
      },
    );

    // ----------------------------------------------------------- external API
    this.server.registerTool(
      "get_weather",
      {
        description:
          "Get the current weather for a city or place name, via the Open-Meteo public API.",
        inputSchema: {
          place: z
            .string()
            .min(1)
            .max(120)
            .describe("City or place name to look up, e.g. \"Austin\" or \"Paris, France\"."),
        },
      },
      async ({ place }) => {
        // Two subrequests. The free plan allows 50 per request, and time spent
        // waiting on fetch() does not count against the 10ms CPU limit.
        const geoUrl = new URL("https://geocoding-api.open-meteo.com/v1/search");
        geoUrl.searchParams.set("name", place);
        geoUrl.searchParams.set("count", "1");

        const geoRes = await fetch(geoUrl);
        if (!geoRes.ok) {
          return err(`Geocoding failed (HTTP ${geoRes.status}).`);
        }

        const geo = (await geoRes.json()) as {
          results?: { name: string; country?: string; latitude: number; longitude: number }[];
        };
        const hit = geo.results?.[0];
        if (!hit) return err(`Could not find a place called "${place}".`);

        const wxUrl = new URL("https://api.open-meteo.com/v1/forecast");
        wxUrl.searchParams.set("latitude", String(hit.latitude));
        wxUrl.searchParams.set("longitude", String(hit.longitude));
        wxUrl.searchParams.set("current", "temperature_2m,wind_speed_10m");

        const wxRes = await fetch(wxUrl);
        if (!wxRes.ok) return err(`Weather lookup failed (HTTP ${wxRes.status}).`);

        const wx = (await wxRes.json()) as {
          current?: { temperature_2m: number; wind_speed_10m: number };
          current_units?: { temperature_2m: string; wind_speed_10m: string };
        };
        if (!wx.current) return err("Weather API returned no current conditions.");

        const label = [hit.name, hit.country].filter(Boolean).join(", ");
        const u = wx.current_units;
        return {
          content: [
            {
              type: "text",
              text:
                `${label}: ${wx.current.temperature_2m}${u?.temperature_2m ?? "°C"}, ` +
                `wind ${wx.current.wind_speed_10m}${u?.wind_speed_10m ?? " km/h"}`,
            },
          ],
        };
      },
    );
  }
}

function err(message: string) {
  return { content: [{ type: "text" as const, text: message }], isError: true };
}

// `serve` mounts the Streamable HTTP transport. `serveSSE` exists for older
// clients but is deprecated — only add it if a client you care about needs it.
const mcp = HelloMCP.serve("/mcp", { binding: "HELLO_MCP" });

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> | Response {
    const url = new URL(request.url);

    if (url.pathname === "/mcp" || url.pathname.startsWith("/mcp/")) {
      return mcp.fetch(request, env, ctx);
    }

    // Anything else: a human typed the URL into a browser. Tell them what to do.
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
<title>hello-mcp</title>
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
<h1>hello-mcp</h1>
<p class="sub">A remote MCP server running on Cloudflare Workers.</p>
<p>MCP endpoint: <code>${endpoint}</code></p>
<p>Add it to Claude Code:</p>
<pre><code>claude mcp add --transport http hello-mcp ${endpoint}</code></pre>
<p>Or drop this into any MCP client's config:</p>
<pre><code>{
  "mcpServers": {
    "hello-mcp": { "type": "http", "url": "${endpoint}" }
  }
}</code></pre>
<p>Tools: <code>roll_dice</code>, <code>remember</code>, <code>recall</code>, <code>get_weather</code></p>
`;
}
