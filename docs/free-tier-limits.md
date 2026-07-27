# Cloudflare free-tier limits that matter for MCP servers

Verified against Cloudflare docs on **2026-07-26**. Re-check before relying on
these — Cloudflare moves them, usually in your favour.

Sources:
- <https://developers.cloudflare.com/workers/platform/limits/>
- <https://developers.cloudflare.com/durable-objects/platform/pricing/>

## Workers (Free plan)

| Limit | Value | Notes for MCP |
|---|---|---|
| Requests / day | 100,000 | Each MCP tool call is ≥1 request. An agent in a loop burns this fast. |
| **CPU time / request** | **10 ms** | The one that surprises people. See below. |
| Subrequests / request | 50 | Caps how many upstream APIs one tool call can hit. |
| Memory / isolate | 128 MB | Not a practical constraint for MCP. |
| Worker size | 3 MB compressed | The MCP SDK + Agents SDK fit comfortably. |
| **Workers / account** | **100** | Hard cap on one-Worker-per-customer hosting. |
| Cron triggers / account | 5 | Scheduled tools don't multi-tenant on free. |
| Env vars / Worker | 64 | |
| Simultaneous open connections | 6 per invocation | Relevant if a tool fans out. |

### About the 10 ms CPU limit

It is 10 ms of *CPU*, not wall-clock. Time spent awaiting `fetch()` does not
count. So a tool that calls three APIs and waits 2 seconds is fine; a tool that
parses a 5 MB JSON blob or does crypto in a loop is not.

Practically: **API-proxy tools are fine on free. Compute-heavy tools are not.**
If you need real compute, that's a Workers Paid ($5/mo) conversation — 30 s CPU.

## Durable Objects (Free plan)

Required by `McpAgent`, which is how the Agents SDK models MCP sessions.

| Limit | Value |
|---|---|
| Storage backend | **SQLite-backed only** (KV-backed requires paid) |
| Requests / day | 100,000 |
| Duration | 13,000 GB-s / day |
| Rows read / day | 5,000,000 |
| Rows written / day | 100,000 |
| Stored data | 5 GB total |

### The overage behavior is the important part

> On the Free plan, if you exceed any one of the free tier limits, further
> operations of that type **fail with an error**.

Not throttled, not billed — blocked, until the daily reset at **00:00 UTC**.

This is why multi-tenant hosting on a single free account is a trap: one heavy
user takes down every other user on that account for the rest of the UTC day,
and you cannot buy your way out of it mid-incident. See
[product-plan.md](product-plan.md).

## What's free and often assumed not to be

- `*.workers.dev` subdomain and its TLS cert — free, and enough for a real MCP
  endpoint. You do not need a custom domain to ship.
- Observability / logs — free to enable (sampled).
- Local dev via `wrangler dev` — no account needed at all. The whole of
  `templates/hello-mcp` can be developed and tested with zero Cloudflare signup.

## Paid ($5/mo Workers Paid) — what changes

Worth knowing as the upgrade trigger:

- CPU: 10 ms → up to 30 s (5 min for Workflows)
- Overages **bill** rather than fail — the single biggest operational difference
- KV-backed Durable Objects unlocked
- Higher Worker count and cron limits
