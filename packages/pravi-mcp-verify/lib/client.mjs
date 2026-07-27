/**
 * A minimal MCP Streamable HTTP client — just enough to exercise a server.
 *
 * Deliberately not @modelcontextprotocol/sdk: a verifier that uses the SDK
 * inherits the SDK's leniency, and we want to see exactly what came back over
 * the wire, including malformed responses the SDK would smooth over.
 */

export const PROTOCOL_VERSION = "2025-06-18";

export class McpClient {
  constructor(url, { token = null, timeoutMs = 15000 } = {}) {
    this.url = url;
    this.token = token;
    this.timeoutMs = timeoutMs;
    this.sessionId = null;
    this.initialized = false;
  }

  headers() {
    const h = {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    };
    if (this.sessionId) h["mcp-session-id"] = this.sessionId;
    if (this.token) h.authorization = `Bearer ${this.token}`;
    // Required from protocol version 2025-06-18 onward once negotiated.
    if (this.initialized) h["mcp-protocol-version"] = PROTOCOL_VERSION;
    return h;
  }

  /** Send a JSON-RPC request. Returns { status, headers, json, raw }. */
  async send(method, params, { isNotification = false } = {}) {
    const body = { jsonrpc: "2.0", method };
    if (params !== undefined) body.params = params;
    if (!isNotification) body.id = ++McpClient.nextId;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    let res;
    try {
      res = await fetch(this.url, {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }

    const sid = res.headers.get("mcp-session-id");
    if (sid) this.sessionId = sid;

    const raw = await res.text();
    return { status: res.status, headers: res.headers, raw, json: parseBody(raw) };
  }

  async initialize(clientInfo = { name: "pravi-mcp-verify", version: "0.1.0" }) {
    const res = await this.send("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo,
    });
    if (res.json?.result) {
      this.initialized = true;
      await this.send("notifications/initialized", undefined, { isNotification: true });
    }
    return res;
  }

  listTools() {
    return this.send("tools/list", {});
  }

  callTool(name, args = {}) {
    return this.send("tools/call", { name, arguments: args });
  }
}

McpClient.nextId = 0;

/**
 * Streamable HTTP may answer with plain JSON or an SSE stream. Handle both, and
 * return null rather than throwing when the body is neither.
 */
function parseBody(raw) {
  if (!raw) return null;

  const trimmed = raw.trimStart();
  if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }

  // SSE: take the last `data:` payload that parses as JSON.
  let found = null;
  for (const line of raw.split(/\r?\n/)) {
    if (!line.startsWith("data:")) continue;
    try {
      found = JSON.parse(line.slice(5).trim());
    } catch {
      // Ignore keep-alives and partial frames.
    }
  }
  return found;
}
