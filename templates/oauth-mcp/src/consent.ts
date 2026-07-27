/**
 * The consent screen.
 *
 * This is not decoration — it is the fix for the confused deputy problem.
 *
 * This server holds ONE static GitHub OAuth client ID, but accepts MCP clients
 * that register themselves dynamically (RFC 7591). Without a per-client consent
 * step, a malicious client could register, send you to /authorize, and ride the
 * GitHub approval you already granted — GitHub sees its own known client ID,
 * skips its consent screen, and the attacker gets an authorization code without
 * you ever agreeing to *that* client.
 *
 * So: we show this screen once per (browser, MCP client) pair, and remember the
 * decision in a signed cookie.
 */

function escapeHtml(text: string): string {
  return text.replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!,
  );
}

export function renderConsentScreen(opts: {
  clientName: string;
  clientUri?: string;
  serverName: string;
  scopes: string[];
  /** Signed, opaque — round-tripped back to us on POST. */
  state: string;
}): Response {
  const name = escapeHtml(opts.clientName);
  const origin = opts.clientUri ? escapeHtml(opts.clientUri) : null;

  const html = `<!doctype html>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Authorize ${name}</title>
<style>
  :root { color-scheme: light dark; }
  body { font: 16px/1.6 ui-sans-serif, system-ui, sans-serif; display: grid;
         place-items: center; min-height: 100svh; margin: 0; padding: 1.5rem; }
  .card { width: 100%; max-width: 26rem; border-radius: .75rem; padding: 1.75rem;
          border: 1px solid color-mix(in srgb, currentColor 18%, transparent); }
  h1 { font-size: 1.25rem; margin: 0 0 .25rem; }
  .muted { opacity: .7; font-size: .9rem; }
  ul { padding-left: 1.1rem; }
  code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: .8125rem; }
  .row { display: flex; gap: .75rem; margin-top: 1.5rem; }
  button { flex: 1; font: inherit; padding: .6rem 1rem; border-radius: .5rem;
           cursor: pointer; border: 1px solid transparent; }
  .primary { background: #2563eb; color: #fff; }
  .secondary { background: transparent;
               border-color: color-mix(in srgb, currentColor 25%, transparent);
               color: inherit; }
  .warn { margin-top: 1.25rem; padding: .7rem .85rem; border-radius: .5rem;
          font-size: .85rem;
          background: color-mix(in srgb, currentColor 7%, transparent); }
</style>
<div class="card">
  <h1>Authorize ${name}</h1>
  <p class="muted">
    ${origin ? `<code>${origin}</code>` : "An MCP client"} is requesting access to
    <strong>${escapeHtml(opts.serverName)}</strong> as you.
  </p>

  <p style="margin-bottom:.25rem"><strong>It will be able to:</strong></p>
  <ul class="muted">
    ${opts.scopes.map((s) => `<li>${escapeHtml(s)}</li>`).join("\n    ")}
  </ul>

  <div class="warn">
    Only approve clients you recognize. Approving grants this client access
    to your account through this server until you revoke it.
  </div>

  <form method="POST" action="/authorize">
    <input type="hidden" name="state" value="${escapeHtml(opts.state)}">
    <div class="row">
      <button type="submit" name="action" value="deny" class="secondary">Deny</button>
      <button type="submit" name="action" value="approve" class="primary">Approve</button>
    </div>
  </form>
</div>
`;

  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      // This page reflects client-controlled names — no framing, no sniffing.
      "x-frame-options": "DENY",
      "x-content-type-options": "nosniff",
      "cache-control": "no-store",
    },
  });
}
