/**
 * Bindings that `wrangler types` can't know about.
 *
 * Secrets (set via `wrangler secret put`) never appear in wrangler.jsonc, and
 * OAUTH_PROVIDER is injected into env at runtime by the OAuthProvider wrapper
 * rather than configured as a binding. Both still need to typecheck.
 */

import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";

declare global {
  interface Env {
    /** `wrangler secret put GITHUB_CLIENT_ID` */
    GITHUB_CLIENT_ID: string;
    /** `wrangler secret put GITHUB_CLIENT_SECRET` */
    GITHUB_CLIENT_SECRET: string;
    /** `wrangler secret put COOKIE_ENCRYPTION_KEY` — openssl rand -hex 32 */
    COOKIE_ENCRYPTION_KEY: string;

    /** Injected by OAuthProvider; not declared in wrangler.jsonc. */
    OAUTH_PROVIDER: OAuthHelpers;
  }
}

export {};
