/**
 * Secrets never appear in wrangler.jsonc, so declare them here.
 * Optional because the Open Library demo needs no credentials.
 */
declare global {
  interface Env {
    /** `wrangler secret put API_KEY` — omitted for the keyless demo API. */
    API_KEY?: string;
  }
}

export {};
