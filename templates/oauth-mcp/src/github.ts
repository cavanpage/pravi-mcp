/**
 * The "default handler" — everything that isn't the MCP API itself.
 *
 * This is where the server acts as an OAuth *client* to GitHub, while
 * workers-oauth-provider handles it acting as an authorization server to the
 * MCP client. Two separate OAuth flows, chained:
 *
 *   MCP client --(1)--> this server --(2)--> GitHub
 *
 * (1) is the token the MCP client sends us on every /mcp request.
 * (2) is the GitHub token we store in `props` and use for GitHub API calls.
 *
 * These MUST stay distinct. The MCP spec explicitly forbids passing the
 * client's token through to an upstream API.
 */

import type { AuthRequest } from "@cloudflare/workers-oauth-provider";
import { renderConsentScreen } from "./consent";
import { approveClientCookie, isClientApproved, sign, unsign } from "./crypto";

const GITHUB_AUTHORIZE = "https://github.com/login/oauth/authorize";
const GITHUB_TOKEN = "https://github.com/login/oauth/access_token";
const GITHUB_API = "https://api.github.com";

/** GitHub scopes we request. Keep this minimal — see README. */
const GITHUB_SCOPE = "read:user";

/** Human-readable descriptions shown on the consent screen. */
const SCOPE_DESCRIPTIONS = [
  "See your GitHub username and public profile",
  "List your repositories",
];

type StatePayload = { req: AuthRequest };

export const githubHandler = {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname === "/authorize" && request.method === "GET") {
      return handleAuthorizeStart(request, env, url);
    }
    if (url.pathname === "/authorize" && request.method === "POST") {
      return handleConsentSubmit(request, env, url);
    }
    if (url.pathname === "/callback") {
      return handleCallback(request, env, url);
    }
    if (url.pathname === "/") {
      return landingPage(url.origin);
    }
    return new Response("Not found", { status: 404 });
  },
};

/** GET /authorize — the MCP client has sent the user here to grant access. */
async function handleAuthorizeStart(request: Request, env: Env, url: URL) {
  const oauthReq = await env.OAUTH_PROVIDER.parseAuthRequest(request);
  if (!oauthReq.clientId) {
    return new Response("Invalid authorization request: missing client_id", { status: 400 });
  }

  const client = await env.OAUTH_PROVIDER.lookupClient(oauthReq.clientId);
  if (!client) {
    return new Response("Unknown client_id", { status: 400 });
  }

  const state = await sign({ req: oauthReq } satisfies StatePayload, env.COOKIE_ENCRYPTION_KEY);

  // Already consented to this specific client in this browser? Skip the screen.
  if (await isClientApproved(request, oauthReq.clientId, env.COOKIE_ENCRYPTION_KEY)) {
    return redirectToGitHub(env, url, state);
  }

  return renderConsentScreen({
    clientName: client.clientName || oauthReq.clientId,
    clientUri: client.clientUri,
    serverName: "oauth-mcp",
    scopes: SCOPE_DESCRIPTIONS,
    state,
  });
}

/** POST /authorize — the user pressed Approve or Deny. */
async function handleConsentSubmit(request: Request, env: Env, url: URL) {
  const form = await request.formData();
  const state = String(form.get("state") ?? "");
  const approved = form.get("action") === "approve";

  const payload = await unsign<StatePayload>(state, env.COOKIE_ENCRYPTION_KEY);
  if (!payload?.req?.clientId) {
    // Tampered, expired, or hand-crafted. Never fall through to the redirect.
    return new Response("Invalid or tampered authorization state", { status: 400 });
  }

  if (!approved) {
    const denied = new URL(payload.req.redirectUri);
    denied.searchParams.set("error", "access_denied");
    denied.searchParams.set("error_description", "The user denied the request");
    if (payload.req.state) denied.searchParams.set("state", payload.req.state);
    return Response.redirect(denied.toString(), 302);
  }

  const cookie = await approveClientCookie(request, payload.req.clientId, env.COOKIE_ENCRYPTION_KEY);
  return redirectToGitHub(env, url, state, cookie);
}

function redirectToGitHub(env: Env, url: URL, state: string, setCookie?: string) {
  const gh = new URL(GITHUB_AUTHORIZE);
  gh.searchParams.set("client_id", env.GITHUB_CLIENT_ID);
  gh.searchParams.set("redirect_uri", new URL("/callback", url.origin).toString());
  gh.searchParams.set("scope", GITHUB_SCOPE);
  gh.searchParams.set("state", state);

  const headers: Record<string, string> = { location: gh.toString() };
  if (setCookie) headers["set-cookie"] = setCookie;
  return new Response(null, { status: 302, headers });
}

/** GET /callback — GitHub is sending the user back with a code. */
async function handleCallback(request: Request, env: Env, url: URL) {
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  if (!code || !state) {
    return new Response("Missing code or state", { status: 400 });
  }

  const payload = await unsign<StatePayload>(state, env.COOKIE_ENCRYPTION_KEY);
  if (!payload?.req) {
    return new Response("Invalid or tampered state", { status: 400 });
  }

  // Exchange the GitHub code for a GitHub token. This token is ours to keep;
  // it is never shown to the MCP client.
  const tokenRes = await fetch(GITHUB_TOKEN, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({
      client_id: env.GITHUB_CLIENT_ID,
      client_secret: env.GITHUB_CLIENT_SECRET,
      code,
      redirect_uri: new URL("/callback", url.origin).toString(),
    }),
  });

  if (!tokenRes.ok) {
    return new Response(`GitHub token exchange failed (HTTP ${tokenRes.status})`, { status: 502 });
  }

  const token = (await tokenRes.json()) as { access_token?: string; error?: string };
  if (!token.access_token) {
    return new Response(`GitHub token exchange failed: ${token.error ?? "no access_token"}`, {
      status: 502,
    });
  }

  const userRes = await fetch(`${GITHUB_API}/user`, {
    headers: {
      authorization: `Bearer ${token.access_token}`,
      accept: "application/vnd.github+json",
      "user-agent": "oauth-mcp",
    },
  });
  if (!userRes.ok) {
    return new Response(`GitHub user lookup failed (HTTP ${userRes.status})`, { status: 502 });
  }
  const user = (await userRes.json()) as { login: string; name: string | null; id: number };

  // Mint the token the MCP client will actually use. `props` is encrypted at
  // rest by the provider and handed to the MCP agent as `this.props`.
  const { redirectTo } = await env.OAUTH_PROVIDER.completeAuthorization({
    request: payload.req,
    userId: user.login,
    metadata: { label: user.name ?? user.login },
    scope: payload.req.scope,
    props: {
      login: user.login,
      name: user.name ?? user.login,
      githubToken: token.access_token,
    },
  });

  return Response.redirect(redirectTo, 302);
}

function landingPage(origin: string): Response {
  const endpoint = `${origin}/mcp`;
  return new Response(
    `<!doctype html>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>oauth-mcp</title>
<style>
  :root { color-scheme: light dark; }
  body { font: 16px/1.6 ui-sans-serif, system-ui, sans-serif; max-width: 42rem;
         margin: 4rem auto; padding: 0 1.25rem; }
  code, pre { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: .875rem; }
  pre { padding: 1rem; border-radius: .5rem; overflow-x: auto;
        background: color-mix(in srgb, currentColor 8%, transparent); }
  h1 { margin-bottom: .25rem; }
  .sub { opacity: .7; margin-top: 0; }
</style>
<h1>oauth-mcp</h1>
<p class="sub">An MCP server on Cloudflare Workers, protected by OAuth 2.1.</p>
<p>MCP endpoint: <code>${endpoint}</code></p>
<p>Your client will open a browser window to sign in with GitHub:</p>
<pre><code>claude mcp add --transport http oauth-mcp ${endpoint}</code></pre>
<p class="sub">Tools: <code>whoami</code>, <code>github_profile</code>, <code>list_repos</code></p>
`,
    { headers: { "content-type": "text/html; charset=utf-8" } },
  );
}
