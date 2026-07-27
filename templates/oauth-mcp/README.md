# oauth-mcp

A remote MCP server on Cloudflare Workers, protected by **OAuth 2.1**, with
GitHub as the upstream identity provider. Runs on the Workers free plan.

This is the template for when you've outgrown an authless demo — when tools
touch real data and you need to know *who* is calling.

25 protocol-level checks ship with it. `npm run verify` proves the OAuth surface
is spec-correct without needing a GitHub app or a deploy.

## The part that trips everyone up

Your server plays **three OAuth roles at once**:

```
MCP client  ──(1)──▶  this server  ──(2)──▶  GitHub
```

1. **Resource server** — validates the bearer token on every `/mcp` request
2. **Authorization server** — issues those tokens and registers clients (RFC 7591)
3. **OAuth client** — to GitHub, to find out who the user is

Roles 1 and 2 are handled by `@cloudflare/workers-oauth-provider`. Role 3 is
[src/github.ts](src/github.ts). **Two separate tokens exist and must never be
confused** — see the security section below.

## Setup

**1. Create a GitHub OAuth app** at <https://github.com/settings/developers>.
Set the callback URL to `http://localhost:8787/callback` for local dev (add a
second app, or update the URL, for production).

**2. Local secrets:**

```bash
cp .dev.vars.example .dev.vars
# fill in GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET
# and set COOKIE_ENCRYPTION_KEY to `openssl rand -hex 32`
```

**3. Run it:**

```bash
npm install
npm run dev          # http://localhost:8787
npm run verify       # in another terminal — 25 checks, no GitHub app needed
```

## Deploy

```bash
npx wrangler kv namespace create OAUTH_KV     # paste the id into wrangler.jsonc
npx wrangler secret put GITHUB_CLIENT_ID
npx wrangler secret put GITHUB_CLIENT_SECRET
npx wrangler secret put COOKIE_ENCRYPTION_KEY
npm run deploy
```

The KV binding **must** be named `OAUTH_KV` — `workers-oauth-provider` looks it
up by that exact name. It stores client registrations, auth codes, and tokens.

Then point a client at it; the OAuth flow starts automatically:

```bash
claude mcp add --transport http oauth-mcp https://oauth-mcp.<subdomain>.workers.dev/mcp
```

## Tools

| Tool | Demonstrates |
|---|---|
| `whoami` | Reading identity from `props` — no network call |
| `github_profile` | Calling an upstream API with the *other* token; returns `structuredContent` + `outputSchema` |
| `list_repos` | Same, with parameters |
| `admin_whoami` | **Authorization**, not just authentication — see below |

`admin_whoami` is registered only when the caller's login is in `ADMIN_LOGINS`
(a var in `wrangler.jsonc`). It doesn't merely refuse non-admins — it never
appears in their `tools/list` at all. Because `init()` runs per authenticated
session, **the tool list itself can differ per user.** That's usually what you
want: don't advertise capabilities the caller can't use.

## Security — what this handles, and what you must not break

The MCP authorization spec has requirements that are easy to miss. This template
satisfies them; if you adapt it, don't undo them.

### 1. Never pass the client's token upstream

There are two tokens and they are not interchangeable:

| Token | Issued by | Used for | Stored in |
|---|---|---|---|
| MCP access token | this server | authenticating `/mcp` requests | the MCP client |
| GitHub token | GitHub | calling `api.github.com` | `props` (encrypted at rest) |

The spec explicitly forbids forwarding the MCP client's token to an upstream
API. Doing so creates a confused deputy: GitHub would be trusting a token it
never issued, and your server becomes a laundering step. In this template every
GitHub call goes through one private helper that only ever reads
`this.user.githubToken` — see [src/index.ts](src/index.ts).

### 2. Consent per client — the confused deputy problem

**This is the subtle one, and the reason the consent screen exists.**

This server holds *one static* GitHub client ID, but accepts MCP clients that
register themselves dynamically. Without a per-client consent step:

1. You legitimately connect client A. GitHub records your approval.
2. A malicious client B registers itself and sends you to `/authorize`.
3. Your server redirects to GitHub with its *usual* static client ID.
4. GitHub sees an app you've already approved — **so it skips its consent screen
   and redirects straight back with a code.**
5. Client B receives an authorization code you never knowingly granted it.

The fix is that *your* server must obtain consent for each dynamically
registered client, because GitHub can't distinguish them. That's
[src/consent.ts](src/consent.ts), with decisions remembered per client in an
HMAC-signed cookie ([src/crypto.ts](src/crypto.ts)).

If you swap GitHub for another IdP, this stays necessary. It's a property of
proxying a static upstream client ID to dynamic downstream clients.

### 3. Signed OAuth state

The `state` parameter round-trips through GitHub, so it's attacker-reachable.
Here it carries the whole authorization request, and it's HMAC-signed — a forged
or tampered state gets a 400, never a redirect. (`npm run verify` checks this.)

The official Cloudflare example base64-encodes state without signing it. Signing
costs three lines and closes the gap.

### 4. Handled for you by the provider

`workers-oauth-provider` implements PKCE (S256), token audience validation,
RFC 8414 authorization-server metadata, RFC 9728 protected-resource metadata,
and the `WWW-Authenticate` 401 challenge that lets clients discover all of it.
You get these by using it — but `npm run verify` confirms they're actually live
rather than assumed.

### GitHub scopes

`GITHUB_SCOPE` in [src/github.ts](src/github.ts) is `read:user` — deliberately
minimal. `list_repos` therefore returns public repositories only. Adding `repo`
would include private ones and is a much larger grant; do it only if you need it.

## What this template does *not* do

- **No token revocation UI.** Revoking means clearing the grant from `OAUTH_KV`.
- **No refresh of the upstream GitHub token.** GitHub OAuth app tokens don't
  expire by default, but they can be revoked — `github_profile` surfaces a 401
  with a hint to reconnect.
- **Single upstream IdP.** Multiple providers means a provider-selection step
  before the redirect.

## Cost

| | bundle | gzip |
|---|---|---|
| [hello-mcp](../hello-mcp/) (authless) | 2,142 KiB | 374 KiB |
| oauth-mcp | 2,285 KiB | **406 KiB** |

Auth costs ~32 KiB gzipped. Free-plan limits and the 10 ms CPU caveat are in
[free-tier-limits.md](../../docs/free-tier-limits.md); note that OAuth adds KV
reads per request, which have their own free-tier quota.
