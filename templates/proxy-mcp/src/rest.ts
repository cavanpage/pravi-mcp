/**
 * A tiny declarative layer for exposing REST endpoints as MCP tools.
 *
 * The interesting problem this solves is **parameter flattening**. REST APIs
 * (and OpenAPI specs) split inputs across four places — path, query, header and
 * body — but an MCP tool has exactly one flat `arguments` object. So each
 * endpoint declares where each parameter belongs, the generated tool presents
 * them as one flat schema to the model, and this module puts them back where
 * the API expects them.
 *
 * Everything else here exists because a thin `fetch` wrapper isn't enough in
 * practice: upstream errors need translating into something a model can act on,
 * and responses need shaping so a tool call doesn't dump 200 KB into context.
 */

import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { z } from "zod";

export type ParamLocation = "path" | "query" | "header";

export type ParamDef = {
  /** Where this value goes in the upstream HTTP request. */
  in: ParamLocation;
  /** Zod schema. Always `.describe()` it — the model reads that text. */
  schema: z.ZodTypeAny;
  /** Upstream name, if it differs from the tool's parameter name. */
  as?: string;
};

export type EndpointDef<T = unknown> = {
  /** MCP tool name. snake_case by convention. */
  tool: string;
  /**
   * Written for the model, not for a docs page. Say what it does and when to
   * reach for it — this is the only signal available at tool-selection time.
   */
  description: string;
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** Path template; `{name}` segments are filled from `in: "path"` params. */
  path: string;
  params?: Record<string, ParamDef>;
  /**
   * Shape the upstream payload into something worth putting in a context
   * window. Returning the raw response is almost always the wrong call.
   */
  format: (data: T) => { text: string; structured?: Record<string, unknown> };
  /** Optional JSON Schema for `structuredContent`, as a zod raw shape. */
  outputSchema?: Record<string, z.ZodTypeAny>;
};

export type ProxyConfig = {
  baseUrl: string;
  /** Sent on every upstream request. Put secrets here, never in the tool args. */
  headers?: Record<string, string>;
  /** Guards against a slow upstream eating the Worker's request budget. */
  timeoutMs?: number;
};

/** Register every endpoint as an MCP tool on the given server. */
export function registerEndpoints(
  server: McpServer,
  endpoints: EndpointDef<never>[],
  config: ProxyConfig,
): void {
  for (const endpoint of endpoints) {
    const inputSchema = Object.fromEntries(
      Object.entries(endpoint.params ?? {}).map(([name, def]) => [name, def.schema]),
    );

    server.registerTool(
      endpoint.tool,
      {
        description: endpoint.description,
        inputSchema,
        ...(endpoint.outputSchema ? { outputSchema: endpoint.outputSchema } : {}),
      },
      async (args: Record<string, unknown>) => {
        try {
          const data = await callEndpoint(endpoint, args, config);
          const shaped = endpoint.format(data as never);
          return {
            content: [{ type: "text" as const, text: shaped.text }],
            ...(shaped.structured ? { structuredContent: shaped.structured } : {}),
          };
        } catch (err) {
          return {
            content: [{ type: "text" as const, text: describeError(err) }],
            isError: true,
          };
        }
      },
    );
  }
}

/** Thrown for non-2xx upstream responses so the tool can explain them. */
export class UpstreamError extends Error {
  constructor(
    readonly status: number,
    readonly url: string,
    readonly body: string,
  ) {
    super(`Upstream returned ${status}`);
    this.name = "UpstreamError";
  }
}

async function callEndpoint(
  endpoint: EndpointDef<never>,
  args: Record<string, unknown>,
  config: ProxyConfig,
): Promise<unknown> {
  // --- unflatten: one flat args object back into path / query / header ---
  let path = endpoint.path;
  const query = new URLSearchParams();
  const headers: Record<string, string> = {
    accept: "application/json",
    ...config.headers,
  };

  for (const [name, def] of Object.entries(endpoint.params ?? {})) {
    const value = args[name];
    if (value === undefined || value === null) continue;

    const upstreamName = def.as ?? name;
    switch (def.in) {
      case "path":
        // encodeURIComponent, or an id containing "/" escapes the path segment.
        path = path.replace(`{${upstreamName}}`, encodeURIComponent(String(value)));
        break;
      case "query":
        query.set(upstreamName, String(value));
        break;
      case "header":
        headers[upstreamName] = String(value);
        break;
    }
  }

  const unresolved = path.match(/\{([^}]+)\}/);
  if (unresolved) {
    throw new Error(`Missing required path parameter: ${unresolved[1]}`);
  }

  const url = new URL(path.replace(/^\//, ""), ensureTrailingSlash(config.baseUrl));
  url.search = query.toString();

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.timeoutMs ?? 10_000);

  let res: Response;
  try {
    res = await fetch(url, { method: endpoint.method, headers, signal: controller.signal });
  } catch (err) {
    if ((err as Error)?.name === "AbortError") {
      throw new Error(`Upstream timed out after ${config.timeoutMs ?? 10_000}ms`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }

  if (!res.ok) {
    throw new UpstreamError(res.status, url.toString(), (await res.text()).slice(0, 300));
  }

  return res.json();
}

/**
 * Turn a failure into something the model can act on. "Upstream returned 429"
 * is useless; "rate limited, wait and retry" tells it what to do next.
 */
function describeError(err: unknown): string {
  if (err instanceof UpstreamError) {
    const hint =
      err.status === 401 || err.status === 403
        ? " The configured API credentials may be missing or invalid."
        : err.status === 404
          ? " The requested item does not exist — check the identifier."
          : err.status === 429
            ? " Rate limited by the upstream API. Wait before retrying."
            : err.status >= 500
              ? " The upstream API is having problems. This is not a problem with the request."
              : "";
    return `Upstream API error ${err.status}.${hint}`;
  }
  return err instanceof Error ? err.message : String(err);
}

function ensureTrailingSlash(url: string): string {
  return url.endsWith("/") ? url : `${url}/`;
}
