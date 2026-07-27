# proxy-mcp

Expose an existing REST API as MCP tools, on the Cloudflare Workers free plan.

The demo wraps [Open Library](https://openlibrary.org) — public, no API key — so
it works the moment you clone it:

```bash
npm install
npm run dev          # http://localhost:8787
```

```
> search_books({ query: "the left hand of darkness", limit: 3 })

36 total matches.

The Left Hand of Darkness — Ursula K. Le Guin (1969) [OL59800W]
Ursula K. Le Guin's the left hand of darkness — Harold Bloom (1987) [OL18955388W]
Earthsea & The Left Hand of Darkness — Ursula K. Le Guin (2016) [OL24715772W]
```

## Point it at your own API

1. Change `UPSTREAM` in [src/index.ts](src/index.ts)
2. Add credentials: `npx wrangler secret put API_KEY`
3. Rewrite [src/endpoints.ts](src/endpoints.ts)

You shouldn't need to touch [src/rest.ts](src/rest.ts) — it's the generic engine.

The secret never reaches the model. It's attached to the upstream request in
`buildAuthHeaders()`, and tool arguments have no path to influence it.

## The one thing to get right: don't generate a tool per endpoint

The obvious move is to point a script at your OpenAPI spec and emit a tool for
every operation. **This makes the server worse, not more capable.**

A model picks tools by reading their descriptions. Give it 200 tools whose
descriptions are CRUD summaries written for humans skimming a reference page,
and selection accuracy collapses — while every one of those descriptions burns
context on every single request.

So this template is built around curation:

- **Open Library has dozens of endpoints. Three are here.** The ones that
  answer questions people actually ask.
- **Descriptions are written for the model.** `search_books` explains that it
  returns work IDs *which you pass to `get_book`* — so the model can chain them
  without guessing.
- **Responses are trimmed.** Open Library's search payload is enormous; `format`
  reduces it to a few fields. Upstream payloads are sized for browsers with
  scrollbars, not context windows.

Existing OpenAPI→MCP generators all do the full-spec dump. Curating by hand is
the difference between a server a model can use and one it merely *can* call.

## How a REST endpoint becomes a tool

The mapping is mechanical except for one thing. REST APIs split inputs across
**path, query, header and body** — an MCP tool has exactly **one flat arguments
object**. So each parameter declares where it belongs, and
[src/rest.ts](src/rest.ts) puts it back before calling upstream:

```ts
{
  tool: "get_book",
  description: "Get full details for one book…  Takes an Open Library work ID (like OL45804W) from search_books.",
  method: "GET",
  path: "/works/{work_id}.json",
  params: {
    work_id: {
      in: "path",                      // ← where it goes upstream
      schema: z.string().regex(/^OL\d+W$/).describe('Open Library work ID, e.g. "OL45804W".'),
    },
  },
  format: (data) => ({ text: … }),     // ← shape it for a context window
}
```

Supported locations are `path`, `query`, and `header`. Use `as` when the
upstream name differs from the one you want the model to see — `search_books`
exposes `query` but sends `q`.

If you're porting from OpenAPI, two sharp edges:

- **OpenAPI 3.0 isn't real JSON Schema** — it's a modified dialect (`nullable: true`,
  no `$ref` siblings). **3.1 is** a strict superset of JSON Schema 2020-12 and
  transfers cleanly.
- **`operationId` rarely makes a good tool name.** `getWorksByIdJson` is not what
  you want the model matching intent against.

## Errors

Upstream failures are translated into something a model can act on, rather than
a bare status code:

```
> get_book({ work_id: "OL99999999W" })
Upstream API error 404. The requested item does not exist — check the identifier.
```

401/403 hint at credentials, 429 says wait and retry, 5xx says it isn't the
request's fault. Invalid arguments are rejected by zod before any HTTP call
happens.

There's also an 8-second upstream timeout — a slow API shouldn't hang the tool
call indefinitely.

## Verify

```bash
npm run dev
npx pravi-mcp-verify http://localhost:8787/mcp --strict \
  --call search_books --args '{"query":"dune","limit":3}'
```

42 checks, including whether your tool descriptions and parameter docs are good
enough for a model to use. See
[pravi-mcp-verify](../../packages/pravi-mcp-verify/).

## Deploy

```bash
npx wrangler login
npm run deploy
```

## Free-tier notes

- **10 ms CPU per request.** Waiting on `fetch()` doesn't count, so proxying is
  a good fit — but parsing a huge JSON payload does. Request only the fields you
  need (`search_books` passes `fields=` upstream for exactly this reason).
- **50 subrequests per request** — plenty for one upstream call per tool.
- Full numbers in [free-tier-limits.md](../../docs/free-tier-limits.md).
