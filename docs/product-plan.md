# Pravi MCP — direction

## What this is

An **open-source template repo** for people building remote MCP servers, starting
with Cloudflare Workers. The audience is individual developers. The goal is
credibility: templates good enough that people use them, fork them, and link to
them.

The repo *is* the product. There is no portal, no hosted service, no billing.

## What this is deliberately not

Worth writing down, because it keeps creeping back in:

- **Not a deploy platform.** Deploying an MCP server is `wrangler deploy`, free,
  in about a minute. That's not a pain worth productizing, and a coding agent
  will do it for you anyway.
- **Not a hosting service.** Hosting other people's servers means their abuse
  risk, their costs, and Cloudflare's 100-Workers-per-account cap. See
  [free-tier-limits.md](free-tier-limits.md).
- **Not a gateway/governance product.** Real market, real budgets, but that's an
  enterprise sale and Cloudflare is already moving into it.

Any of those could be a business. None of them is *this*, and mixing them in is
what made the direction muddy the first time around.

## Success metrics

In rough priority order:

1. Someone deploys a template and says so publicly
2. Links from places developers actually look — `awesome-mcp`, the MCP registry,
   Cloudflare community, HN/Reddit threads about remote MCP
3. Forks, and issues that are questions rather than bug reports
4. `npx create-pravi-mcp` installs

Not stars alone. Stars follow the above.

## Differentiation

Cloudflare ships `remote-mcp-authless`. There are dozens of MCP boilerplates.
Another hello-world template earns nothing. Two things separate this repo:

### 1. Auth — the wall everyone hits

Almost every MCP example is authless. The moment someone builds something real,
they need OAuth, and remote MCP auth is genuinely hard: the server is
simultaneously an OAuth **resource server** and **authorization server** to the
MCP client, *and* an OAuth **client** to whatever upstream identity provider it
uses. Three roles, one Worker.

The spec has requirements that are easy to miss and dangerous to get wrong:

- **Token audience validation is mandatory.** A server must reject tokens not
  issued for it.
- **Token passthrough is forbidden.** The upstream API token and the MCP client's
  token are different tokens. Forwarding the client's token downstream is the
  explicit anti-pattern.
- **The confused deputy problem.** A server using a static upstream client ID
  while accepting *dynamically registered* MCP clients must get user consent per
  client — otherwise a malicious client can ride an existing upstream approval
  and skip the consent screen entirely.

A template that handles all three correctly, and *explains why*, is the thing
that gets linked. That's `oauth-mcp`.

### 2. Rigor

Measured numbers, cited sources, and "I tested this, here's what broke" — rather
than the confident hand-waving typical of template repos. Examples already in
the repo: sourced free-tier limits, the bundle-size comparison below, and the
protocol-level verification steps in each template's README.

This is cheap to maintain and rare enough to be a signature.

## Roadmap

1. ~~**`oauth-mcp`**~~ — ✅ done. The reference OAuth template, with 25
   protocol-level checks in `npm run verify`.
2. ~~**`npx create-pravi-mcp`**~~ — ✅ done. Scaffolding CLI, 41 tests.
3. ~~**MCP server test harness**~~ — ✅ done as
   [`pravi-mcp-verify`](../packages/pravi-mcp-verify/). Grew into something
   better than a test harness: a **linter** for MCP servers. Protocol
   conformance is the easy part that the SDK already handles; the checks nobody
   else runs are the design ones — undocumented parameters, descriptions that
   restate the tool name, `structuredContent` with no `outputSchema`. It found
   four real defects in our own templates on first run.
4. ~~**`proxy-mcp`**~~ — ✅ done. Curated REST→MCP with parameter flattening.
5. **Next** — `data-mcp` (D1/R2/KV), and publishing both packages to npm.

### Publishing note

Templates deliberately do **not** take a dependency on `pravi-mcp-verify`. An
unpublished devDependency would make `npm install` hard-fail, breaking every
template. They stay standalone and reference it via `npx` instead. Once it's on
npm, `oauth-mcp`'s bespoke script can shrink to a call into the library.

`proxy-mcp` was previously #1, back when this was going to be a business and it
was the wedge. As an OSS template it's useful but not urgent.

## Template principles

Every template must be:

- **Standalone** — clone the directory, `npm install`, `npm run deploy`. No
  monorepo tooling, no shared build step.
- **Actually verified** — a documented way to prove it works, ideally without
  deploying. See the verification section in
  [hello-mcp/README.md](../templates/hello-mcp/README.md).
- **Honest about limits** — say plainly what a template does *not* do. The
  authless one says it's authless and why that's fine for a demo and not for
  anything else.

| Template | Status | Shows |
|---|---|---|
| [hello-mcp](../templates/hello-mcp/) | ✅ working | Compute, DO-backed state, external API calls |
| [oauth-mcp](../templates/oauth-mcp/) | ✅ working | OAuth 2.1, upstream IdP, consent, per-user tools |
| [proxy-mcp](../templates/proxy-mcp/) | ✅ working | Wrap a REST API; curation over generation |
| data-mcp | planned | D1 / R2 / KV bindings |

## Technical decisions worth keeping

### Streamable HTTP, not SSE

SSE is deprecated in the MCP spec and the Agents SDK. New servers shouldn't ship
it. Add `serveSSE` only when a specific client forces it.

### `McpAgent` + Durable Objects, not a stateless handler

DOs are the officially supported path, and SQLite-backed DOs are on the free
plan. A stateless server dodges the DO quota but gives up sessions and means
reimplementing transport plumbing the SDK already handles.

### No `@cloudflare/workers-types` dependency

It conflicts with the version `agents` pins — `npm install` hard-fails. Use
`wrangler types` to generate `worker-configuration.d.ts` instead. This bites
everyone once; the templates should mean it bites users zero times.

### Why not FastMCP

**Two unrelated projects share the name:**

- **`jlowin/fastmcp` (Python).** v1 was merged into the official MCP Python SDK
  in 2024; v2 continues standalone. The dominant way MCP servers get written in
  Python.
- **`punkpeye/fastmcp` (TypeScript, v4.x).** A framework wrapping
  `@modelcontextprotocol/sdk`.

Neither fits here.

**Python is off the table for Workers.** Workers runs JS/TS; Python Workers are
beta and won't give you `McpAgent` or Durable Object ergonomics.

**TypeScript FastMCP works but fights the platform.** Measured, not assumed:

| | bundle | gzip |
|---|---|---|
| `hello-mcp` (SDK + `McpAgent`) | 2,142 KiB | **374 KiB** |
| FastMCP TS, minimal server | 6,857 KiB | **1,323 KiB** |

It also fails to bundle out of the box — its `xsschema` adapter dynamically
imports `sury`, `effect`, and `@valibot/to-json-schema`, so `wrangler deploy`
errors until you install three packages you'll never use.

Size is the symptom; architecture is the reason. FastMCP-TS ships its own HTTP
server and session manager (hono, `mcp-proxy`) — exactly the layer `McpAgent`
implements with Durable Objects. On Workers you *want* DO-backed sessions.

**And the ergonomics gap it exists to close is already closed in TS.**
`McpServer.registerTool()` derives JSON Schema from zod and keeps tools to a few
lines — see [hello-mcp/src/index.ts](../templates/hello-mcp/src/index.ts).
