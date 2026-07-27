# create-pravi-mcp

Scaffold a remote MCP server for Cloudflare Workers.

```bash
npm create pravi-mcp
# or
npx create-pravi-mcp my-server --template oauth-mcp
```

Zero dependencies, so `npx` starts in about a second.

## Templates

| Template | What you get |
|---|---|
| `hello-mcp` | Authless MCP server — compute, Durable Object state, external API calls |
| `oauth-mcp` | OAuth 2.1 with GitHub sign-in, per-user tools, and 25 protocol checks |

Both run on the Cloudflare Workers **free plan**.

## Usage

```
npx create-pravi-mcp [directory] [--template <name>]

  -t, --template <name>   Template to use
  -l, --list              List available templates
  -h, --help              Show help
```

Run with no arguments for an interactive prompt. In a non-interactive shell
(CI, scripts) both the directory and `--template` are required — it fails with a
message rather than hanging on a prompt.

## What it does

1. Copies the template, skipping `node_modules`, `.wrangler`, `dist`,
   `package-lock.json`, `.dev.vars`, and generated types
2. Rewrites the project name in `package.json` and `wrangler.jsonc` — leaving
   Durable Object binding and class names alone, which a naive find-and-replace
   would break
3. Restores `.gitignore` (npm strips it from published tarballs, so templates
   ship it dotless)
4. Prints the right next steps for that template

## Development

```bash
node test.mjs      # 41 checks, runs the real CLI as a subprocess
```

The suite packs the package with `npm pack` and scaffolds from the extracted
tarball, because the published layout differs from a repo checkout in ways that
have already caused one bug.

Templates live at the repo root and are vendored into this package at publish
time by `scripts/vendor-templates.mjs` (wired to `prepack`), so `npx` works
without network access to GitHub.
