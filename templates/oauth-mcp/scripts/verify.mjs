/**
 * Protocol-level checks for the OAuth side of this MCP server.
 *
 * Everything here runs against `wrangler dev` and needs NO real GitHub
 * credentials — it verifies discovery, the 401 challenge, dynamic client
 * registration, the consent screen, and state tamper-rejection. Only the final
 * browser sign-in needs a real GitHub OAuth app.
 *
 *   npm run dev            # in one terminal
 *   npm run verify         # in another
 */

const BASE = process.env.BASE_URL ?? "http://localhost:8787";

let passed = 0;
let failed = 0;

function check(name, ok, detail = "") {
  if (ok) {
    passed++;
    console.log(`  ✓ ${name}`);
  } else {
    failed++;
    console.log(`  ✗ ${name}${detail ? `\n      ${detail}` : ""}`);
  }
}

console.log(`\nVerifying ${BASE}\n`);

// -------------------------------------------------- RFC 9728: resource metadata
console.log("Protected Resource Metadata (RFC 9728)");
const prmRes = await fetch(`${BASE}/.well-known/oauth-protected-resource`);
check("GET /.well-known/oauth-protected-resource -> 200", prmRes.status === 200, `got ${prmRes.status}`);

let prm = {};
try {
  prm = await prmRes.json();
} catch {
  /* reported below */
}
check("advertises authorization_servers", Array.isArray(prm.authorization_servers) && prm.authorization_servers.length > 0, JSON.stringify(prm));
check("declares its own resource identifier", typeof prm.resource === "string", JSON.stringify(prm.resource));

// ------------------------------------------------------ RFC 8414: AS metadata
console.log("\nAuthorization Server Metadata (RFC 8414)");
const asRes = await fetch(`${BASE}/.well-known/oauth-authorization-server`);
check("GET /.well-known/oauth-authorization-server -> 200", asRes.status === 200, `got ${asRes.status}`);

let as = {};
try {
  as = await asRes.json();
} catch {
  /* reported below */
}
check("has authorization_endpoint", typeof as.authorization_endpoint === "string");
check("has token_endpoint", typeof as.token_endpoint === "string");
check("has registration_endpoint (RFC 7591)", typeof as.registration_endpoint === "string");
check(
  "requires PKCE S256 (OAuth 2.1)",
  Array.isArray(as.code_challenge_methods_supported) && as.code_challenge_methods_supported.includes("S256"),
  JSON.stringify(as.code_challenge_methods_supported),
);

// ------------------------------------------------------------ 401 challenge
console.log("\nUnauthenticated access");
const noTokenRes = await fetch(`${BASE}/mcp`, {
  method: "POST",
  headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
});
check("POST /mcp without token -> 401", noTokenRes.status === 401, `got ${noTokenRes.status}`);

const wwwAuth = noTokenRes.headers.get("www-authenticate") ?? "";
check("sends WWW-Authenticate: Bearer", /bearer/i.test(wwwAuth), wwwAuth || "(header absent)");
check("WWW-Authenticate points at resource_metadata", wwwAuth.includes("resource_metadata"), wwwAuth || "(header absent)");

const badTokenRes = await fetch(`${BASE}/mcp`, {
  method: "POST",
  headers: {
    "content-type": "application/json",
    accept: "application/json, text/event-stream",
    authorization: "Bearer not-a-real-token",
  },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
});
check("POST /mcp with invalid token -> 401", badTokenRes.status === 401, `got ${badTokenRes.status}`);

// ------------------------------------------- RFC 7591: dynamic registration
console.log("\nDynamic Client Registration (RFC 7591)");
const regRes = await fetch(`${BASE}/register`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({
    client_name: "pravi-verify",
    redirect_uris: ["http://localhost:9999/callback"],
    token_endpoint_auth_method: "none",
    grant_types: ["authorization_code", "refresh_token"],
    response_types: ["code"],
  }),
});
check("POST /register -> 201", regRes.status === 201, `got ${regRes.status}`);

const client = regRes.ok ? await regRes.json() : {};
check("returns a client_id", typeof client.client_id === "string", JSON.stringify(client).slice(0, 200));

// ------------------------------------------------------------ consent screen
console.log("\nConsent screen (confused deputy mitigation)");
if (client.client_id) {
  const authUrl = new URL(`${BASE}/authorize`);
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("client_id", client.client_id);
  authUrl.searchParams.set("redirect_uri", "http://localhost:9999/callback");
  authUrl.searchParams.set("code_challenge", "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
  authUrl.searchParams.set("code_challenge_method", "S256");
  authUrl.searchParams.set("resource", `${BASE}/mcp`);
  authUrl.searchParams.set("state", "verify-state");

  const consentRes = await fetch(authUrl, { redirect: "manual" });
  const body = consentRes.status === 200 ? await consentRes.text() : "";

  check("GET /authorize renders consent (not an auto-redirect)", consentRes.status === 200, `got ${consentRes.status}`);
  check("consent names the requesting client", body.includes("pravi-verify"), "client name absent from page");
  check("consent posts back to /authorize", body.includes('action="/authorize"'));
} else {
  check("consent screen checks", false, "skipped — registration failed");
}

// ------------------------------------------------------ approve / deny paths
console.log("\nConsent decisions");
if (client.client_id) {
  const authUrl = new URL(`${BASE}/authorize`);
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("client_id", client.client_id);
  authUrl.searchParams.set("redirect_uri", "http://localhost:9999/callback");
  authUrl.searchParams.set("code_challenge", "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
  authUrl.searchParams.set("code_challenge_method", "S256");
  authUrl.searchParams.set("resource", `${BASE}/mcp`);
  authUrl.searchParams.set("state", "verify-state");

  const page = await (await fetch(authUrl)).text();
  const signedState = page.match(/name="state" value="([^"]+)"/)?.[1];
  check("consent page carries a signed state", Boolean(signedState));

  if (signedState) {
    const approveRes = await fetch(`${BASE}/authorize`, {
      method: "POST",
      redirect: "manual",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ state: signedState, action: "approve" }),
    });
    const loc = approveRes.headers.get("location") ?? "";
    check("approve -> 302", approveRes.status === 302, `got ${approveRes.status}`);
    check("approve redirects to GitHub", loc.startsWith("https://github.com/login/oauth/authorize"), loc.slice(0, 120));
    check("approve sets the approved-clients cookie", (approveRes.headers.get("set-cookie") ?? "").includes("mcp-approved-clients"));
    check("approval cookie is HttpOnly + SameSite=Lax", /HttpOnly/i.test(approveRes.headers.get("set-cookie") ?? "") && /SameSite=Lax/i.test(approveRes.headers.get("set-cookie") ?? ""));

    const denyRes = await fetch(`${BASE}/authorize`, {
      method: "POST",
      redirect: "manual",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ state: signedState, action: "deny" }),
    });
    const denyLoc = denyRes.headers.get("location") ?? "";
    check("deny redirects back to the client with error=access_denied", denyLoc.includes("error=access_denied"), denyLoc.slice(0, 120));
    check("deny never reaches GitHub", !denyLoc.includes("github.com"), denyLoc.slice(0, 120));
  }
} else {
  check("consent decision checks", false, "skipped — registration failed");
}

// -------------------------------------------------------- state tamper check
console.log("\nState integrity");
const tamperRes = await fetch(`${BASE}/authorize`, {
  method: "POST",
  headers: { "content-type": "application/x-www-form-urlencoded" },
  body: new URLSearchParams({ state: "forged.signature", action: "approve" }),
});
check("POST /authorize with forged state -> 400", tamperRes.status === 400, `got ${tamperRes.status}`);

console.log(`\n${passed} passed, ${failed} failed\n`);
process.exit(failed === 0 ? 0 : 1);
