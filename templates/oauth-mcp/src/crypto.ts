/**
 * HMAC helpers for two things that travel through an untrusted party:
 *
 *  - the approved-clients cookie (travels through the user's browser)
 *  - the OAuth `state` parameter (travels through GitHub)
 *
 * Both are signed so we can detect tampering when they come back.
 */

const encoder = new TextEncoder();

async function hmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

function b64urlEncode(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function b64urlDecode(text: string): Uint8Array {
  const padded = text.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(padded + "=".repeat((4 - (padded.length % 4)) % 4));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
}

/** Sign an arbitrary JSON value. Returns `<payload>.<signature>`. */
export async function sign(value: unknown, secret: string): Promise<string> {
  const payload = b64urlEncode(encoder.encode(JSON.stringify(value)));
  const sig = await crypto.subtle.sign(
    "HMAC",
    await hmacKey(secret),
    encoder.encode(payload),
  );
  return `${payload}.${b64urlEncode(new Uint8Array(sig))}`;
}

/**
 * Verify and decode a value produced by `sign`. Returns null on any tampering,
 * malformed input, or signature mismatch — callers should treat null as "start
 * over", never as "empty".
 */
export async function unsign<T>(token: string, secret: string): Promise<T | null> {
  const dot = token.lastIndexOf(".");
  if (dot < 1) return null;

  const payload = token.slice(0, dot);
  const sig = token.slice(dot + 1);

  let ok = false;
  try {
    // crypto.subtle.verify is constant-time; don't hand-roll a string compare.
    ok = await crypto.subtle.verify(
      "HMAC",
      await hmacKey(secret),
      b64urlDecode(sig),
      encoder.encode(payload),
    );
  } catch {
    return null;
  }
  if (!ok) return null;

  try {
    return JSON.parse(new TextDecoder().decode(b64urlDecode(payload))) as T;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------- cookie glue

const COOKIE_NAME = "mcp-approved-clients";

function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const [k, ...rest] = part.trim().split("=");
    if (k === name) return rest.join("=");
  }
  return null;
}

/** Has this browser already consented to *this specific* MCP client? */
export async function isClientApproved(
  request: Request,
  clientId: string,
  secret: string,
): Promise<boolean> {
  const cookie = readCookie(request, COOKIE_NAME);
  if (!cookie) return false;
  const approved = await unsign<string[]>(cookie, secret);
  return Array.isArray(approved) && approved.includes(clientId);
}

/** Add a client to the approved list and return a `Set-Cookie` header value. */
export async function approveClientCookie(
  request: Request,
  clientId: string,
  secret: string,
): Promise<string> {
  const existing = readCookie(request, COOKIE_NAME);
  const prior = existing ? await unsign<string[]>(existing, secret) : null;
  const approved = [...new Set([...(prior ?? []), clientId])];

  const value = await sign(approved, secret);
  // HttpOnly: JS never needs this. SameSite=Lax: it must survive GitHub's
  // top-level redirect back to us, which Strict would drop.
  return `${COOKIE_NAME}=${value}; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=${60 * 60 * 24 * 90}`;
}
