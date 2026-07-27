/**
 * Checks are grouped by what they tell you:
 *
 *   protocol — does this server speak MCP correctly?
 *   design   — can a model actually USE these tools?
 *   oauth    — is the auth surface spec-compliant?
 *
 * The design group is the unusual one. A server can be perfectly conformant and
 * still be useless, because the model picks tools by reading descriptions. Most
 * of what goes wrong in practice lives there, not in the protocol.
 */

import { McpClient, PROTOCOL_VERSION } from "./client.mjs";

const PASS = "pass";
const FAIL = "fail";
const WARN = "warn";

const r = (status, name, detail = "") => ({ status, name, detail });
const pass = (name, detail) => r(PASS, name, detail);
const fail = (name, detail) => r(FAIL, name, detail);
const warn = (name, detail) => r(WARN, name, detail);
const assert = (ok, name, detail) => (ok ? pass(name) : fail(name, detail));
const advise = (ok, name, detail) => (ok ? pass(name) : warn(name, detail));

// ---------------------------------------------------------------- protocol

export async function checkProtocol(client) {
  const out = [];

  const init = await client.initialize();
  out.push(assert(init.status === 200, "initialize returns 200", `got ${init.status}`));

  const result = init.json?.result;
  if (!result) {
    out.push(fail("initialize returns a result", truncate(init.raw)));
    return { results: out, tools: [] };
  }

  out.push(assert(typeof result.serverInfo?.name === "string", "declares serverInfo.name"));
  out.push(assert(typeof result.serverInfo?.version === "string", "declares serverInfo.version"));
  out.push(
    assert(
      typeof result.protocolVersion === "string",
      "declares protocolVersion",
      JSON.stringify(result.protocolVersion),
    ),
  );
  out.push(
    advise(
      result.protocolVersion === PROTOCOL_VERSION,
      `negotiates ${PROTOCOL_VERSION}`,
      `server chose ${result.protocolVersion}`,
    ),
  );
  out.push(assert(typeof result.capabilities === "object" && result.capabilities !== null, "declares capabilities"));

  const listRes = await client.listTools();
  out.push(assert(listRes.status === 200, "tools/list returns 200", `got ${listRes.status}`));

  const tools = listRes.json?.result?.tools;
  out.push(assert(Array.isArray(tools), "tools/list returns a tools array", truncate(listRes.raw)));

  // An unknown method must produce a JSON-RPC error, not a 500 or a silent 200.
  const unknown = await client.send("definitely/not/a/method", {});
  out.push(
    assert(
      unknown.json?.error !== undefined,
      "unknown method returns a JSON-RPC error",
      `status ${unknown.status}, body ${truncate(unknown.raw)}`,
    ),
  );

  // Calling a tool that doesn't exist must be an error, either shape.
  const ghost = await client.callTool("__pravi_nonexistent_tool__", {});
  const erred = ghost.json?.error !== undefined || ghost.json?.result?.isError === true;
  out.push(assert(erred, "unknown tool call is rejected", truncate(ghost.raw)));

  return { results: out, tools: Array.isArray(tools) ? tools : [] };
}

// ------------------------------------------------------------------ design

const NAME_RE = /^[a-z][a-z0-9_]*$/;
const MIN_DESCRIPTION = 25;
const BUSY_TOOL_COUNT = 40;

export function checkDesign(tools) {
  const out = [];

  if (!tools.length) {
    return [warn("server exposes at least one tool", "tools/list was empty")];
  }

  const names = tools.map((t) => t?.name).filter(Boolean);
  const dupes = names.filter((n, i) => names.indexOf(n) !== i);
  out.push(assert(dupes.length === 0, "tool names are unique", dupes.join(", ")));

  out.push(
    advise(
      tools.length <= BUSY_TOOL_COUNT,
      `tool count is manageable (<= ${BUSY_TOOL_COUNT})`,
      `${tools.length} tools — selection accuracy degrades as the list grows; consider splitting or curating`,
    ),
  );

  for (const tool of tools) {
    const label = tool?.name ?? "(unnamed)";

    out.push(assert(typeof tool?.name === "string" && tool.name.length > 0, `${label}: has a name`));
    out.push(
      advise(
        typeof tool?.name === "string" && NAME_RE.test(tool.name),
        `${label}: name is snake_case`,
        "convention is lowercase letters, digits and underscores",
      ),
    );
    out.push(
      assert(
        typeof tool?.name === "string" && tool.name.length <= 64,
        `${label}: name is <= 64 chars`,
        `${tool?.name?.length} chars`,
      ),
    );

    const desc = typeof tool?.description === "string" ? tool.description.trim() : "";
    out.push(
      assert(
        desc.length > 0,
        `${label}: has a description`,
        "the model has nothing to select on without one",
      ),
    );
    if (desc.length > 0) {
      out.push(
        advise(
          desc.length >= MIN_DESCRIPTION,
          `${label}: description is substantive`,
          `${desc.length} chars — say what it does and when to use it`,
        ),
      );
      out.push(
        advise(
          desc.toLowerCase().replace(/[^a-z]/g, "") !== String(tool.name).toLowerCase().replace(/[^a-z]/g, ""),
          `${label}: description adds information beyond the name`,
          "description just restates the tool name",
        ),
      );
    }

    const schema = tool?.inputSchema;
    out.push(
      assert(
        schema && typeof schema === "object" && schema.type === "object",
        `${label}: inputSchema is an object schema`,
        `type is ${JSON.stringify(schema?.type)}`,
      ),
    );

    const props = schema?.properties ?? {};
    const undocumented = Object.entries(props)
      .filter(([, v]) => !v || typeof v.description !== "string" || !v.description.trim())
      .map(([k]) => k);
    if (Object.keys(props).length > 0) {
      out.push(
        advise(
          undocumented.length === 0,
          `${label}: parameters are documented`,
          `missing description: ${undocumented.join(", ")}`,
        ),
      );
    }

    if (tool?.outputSchema !== undefined) {
      out.push(
        assert(
          tool.outputSchema && typeof tool.outputSchema === "object" && tool.outputSchema.type === "object",
          `${label}: outputSchema is an object schema`,
          `type is ${JSON.stringify(tool.outputSchema?.type)}`,
        ),
      );
    }
  }

  return out;
}

// ----------------------------------------------------------------- runtime

/** Call one tool and check the result against what the tool advertised. */
export async function checkToolCall(client, tools, name, args) {
  const out = [];
  const tool = tools.find((t) => t.name === name);
  if (!tool) {
    return [fail(`${name}: tool exists`, `not present in tools/list`)];
  }

  const res = await client.callTool(name, args);
  out.push(assert(res.status === 200, `${name}: call returns 200`, `got ${res.status}`));

  const result = res.json?.result;
  if (!result) {
    out.push(fail(`${name}: returns a result`, truncate(res.raw)));
    return out;
  }

  out.push(
    assert(Array.isArray(result.content) && result.content.length > 0, `${name}: returns content`),
  );

  const hasStructured = result.structuredContent !== undefined;
  if (tool.outputSchema) {
    out.push(
      assert(
        hasStructured,
        `${name}: declares outputSchema and returns structuredContent`,
        "outputSchema is advertised but no structuredContent came back",
      ),
    );
    if (hasStructured) {
      const missing = (tool.outputSchema.required ?? []).filter(
        (k) => result.structuredContent[k] === undefined,
      );
      out.push(
        assert(missing.length === 0, `${name}: structuredContent has required fields`, `missing: ${missing.join(", ")}`),
      );
      // Spec: a tool returning structured content SHOULD also serialize it into
      // a text block, for clients that ignore structuredContent entirely.
      const text = result.content.find((c) => c.type === "text")?.text ?? "";
      out.push(
        advise(
          text.includes("{") || text.includes("["),
          `${name}: mirrors structuredContent as text`,
          "clients that ignore structuredContent will see nothing useful",
        ),
      );
    }
  } else if (hasStructured) {
    out.push(
      warn(
        `${name}: structuredContent without outputSchema`,
        "clients can't validate it — declare an outputSchema",
      ),
    );
  }

  return out;
}

// ------------------------------------------------------------------- oauth

export async function checkOAuth(baseUrl, mcpUrl) {
  const out = [];
  const origin = new URL(baseUrl).origin;

  const prmRes = await safeFetch(`${origin}/.well-known/oauth-protected-resource`);
  out.push(assert(prmRes?.status === 200, "serves RFC 9728 protected resource metadata", `got ${prmRes?.status}`));
  const prm = await safeJson(prmRes);
  out.push(
    assert(
      Array.isArray(prm?.authorization_servers) && prm.authorization_servers.length > 0,
      "advertises authorization_servers",
      JSON.stringify(prm),
    ),
  );
  out.push(assert(typeof prm?.resource === "string", "declares its resource identifier"));

  const asRes = await safeFetch(`${origin}/.well-known/oauth-authorization-server`);
  out.push(assert(asRes?.status === 200, "serves RFC 8414 authorization server metadata", `got ${asRes?.status}`));
  const as = await safeJson(asRes);
  out.push(assert(typeof as?.authorization_endpoint === "string", "declares authorization_endpoint"));
  out.push(assert(typeof as?.token_endpoint === "string", "declares token_endpoint"));
  out.push(
    advise(
      typeof as?.registration_endpoint === "string",
      "supports dynamic client registration (RFC 7591)",
      "clients must be registered manually without it",
    ),
  );
  out.push(
    assert(
      Array.isArray(as?.code_challenge_methods_supported) && as.code_challenge_methods_supported.includes("S256"),
      "requires PKCE S256",
      JSON.stringify(as?.code_challenge_methods_supported),
    ),
  );

  const noAuth = await safeFetch(mcpUrl, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  });
  out.push(assert(noAuth?.status === 401, "rejects unauthenticated requests with 401", `got ${noAuth?.status}`));

  const wwwAuth = noAuth?.headers.get("www-authenticate") ?? "";
  out.push(assert(/bearer/i.test(wwwAuth), "sends WWW-Authenticate: Bearer", wwwAuth || "(absent)"));
  out.push(
    assert(
      wwwAuth.includes("resource_metadata"),
      "WWW-Authenticate points at resource_metadata",
      wwwAuth || "(absent)",
    ),
  );

  const badAuth = await safeFetch(mcpUrl, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: "Bearer pravi-invalid-token",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  });
  out.push(assert(badAuth?.status === 401, "rejects invalid tokens with 401", `got ${badAuth?.status}`));

  return out;
}

// ------------------------------------------------------------------ helpers

async function safeFetch(url, init) {
  try {
    return await fetch(url, init);
  } catch {
    return null;
  }
}

async function safeJson(res) {
  if (!res?.ok) return null;
  try {
    return await res.json();
  } catch {
    return null;
  }
}

function truncate(text, max = 160) {
  if (!text) return "(empty body)";
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

export { PASS, FAIL, WARN };
