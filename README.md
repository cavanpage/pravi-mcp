# Pravi MCP

**Easy to set up MCP servers in the cloud.** Production-shaped templates for
remote MCP servers, starting with the Cloudflare Workers free tier.

Writing an MCP server is easy. Operating one — public HTTPS URL, OAuth, secret
storage, logs, deploys — is a day of work that's identical for everybody. These
templates are that day, already done.

## Start here

```bash
npx create-pravi-mcp my-server --template hello-mcp
cd my-server
npm install
npm run dev          # http://localhost:8787 — no Cloudflare account needed
```

Then `npx wrangler login && npm run deploy` for a live
`https://<name>.<subdomain>.workers.dev` URL on the free plan.

Run `npx create-pravi-mcp` with no arguments to pick a template interactively,
or clone a directory out of [templates/](templates/) by hand — each one is
standalone.

## Templates

| Template | Status | What it shows |
|---|---|---|
| [hello-mcp](templates/hello-mcp/) | ✅ working | Compute, persistent state, external API calls. Start here. |
| [oauth-mcp](templates/oauth-mcp/) | ✅ working | OAuth 2.1, GitHub sign-in, per-user tools. 25 protocol checks included. |
| proxy-mcp | planned | Wrap an existing REST API as MCP tools |
| data-mcp | planned | MCP over D1 / R2 / KV |

Every template is standalone — clone the directory, `npm run deploy`, done.
No framework, no account on anything but Cloudflare.

Scaffolding CLI: [packages/create-pravi-mcp](packages/create-pravi-mcp/).

## Docs

- **[Product plan](docs/product-plan.md)** — what this is, the hosting model,
  and the build order
- **[Free-tier limits](docs/free-tier-limits.md)** — the Cloudflare numbers that
  actually constrain MCP servers, with sources

## Why Cloudflare first

Best free tier for this workload: 100k requests/day, no cold starts, global by
default, and SQLite-backed Durable Objects (which `McpAgent` needs) are included
on free. A `*.workers.dev` URL with TLS is free and sufficient — you don't need
a custom domain to ship a real MCP server.

AWS and other targets come later; see the build order in the product plan.
