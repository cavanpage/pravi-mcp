/**
 * oauth-mcp — a remote MCP server protected by OAuth 2.1.
 *
 * The server plays three OAuth roles at once, which is the part that trips
 * people up:
 *
 *   1. Resource server      — validates the bearer token on every /mcp request
 *   2. Authorization server — issues those tokens, registers clients (RFC 7591)
 *   3. OAuth client         — to GitHub, the upstream identity provider
 *
 * Roles 1 and 2 are handled by @cloudflare/workers-oauth-provider. Role 3 lives
 * in github.ts.
 *
 * See README.md for the security requirements this satisfies and the ones you
 * must not break when adapting it.
 */

import OAuthProvider from "@cloudflare/workers-oauth-provider";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { McpAgent } from "agents/mcp";
import { z } from "zod";
import { githubHandler } from "./github";

/**
 * Set by completeAuthorization() in github.ts, encrypted at rest by the OAuth
 * provider, and delivered to the agent as `this.props` on every request.
 *
 * `githubToken` is the UPSTREAM token. It is never sent to the MCP client, and
 * the MCP client's own token is never sent to GitHub.
 */
type Props = {
  login: string;
  name: string;
  githubToken: string;
};

const GITHUB_API = "https://api.github.com";

export class OAuthMCP extends McpAgent<Env, never, Props> {
  server = new McpServer({ name: "oauth-mcp", version: "0.1.0" });

  /**
   * `this.props` is typed optional because an agent *can* be reached without
   * going through the OAuth provider (e.g. a direct Durable Object binding
   * call). Under this template's wiring that shouldn't happen — so fail closed
   * and loudly rather than serving a request with no identity attached.
   */
  private get user(): Props {
    if (!this.props) {
      throw new Error("No auth context: request reached the agent unauthenticated");
    }
    return this.props;
  }

  async init() {
    // ------------------------------------------------ who is calling (no I/O)
    this.server.registerTool(
      "whoami",
      {
        description:
          "Show which GitHub account this MCP session is authenticated as.",
        inputSchema: {},
      },
      async () => ({
        content: [
          {
            type: "text",
            text: `Authenticated as ${this.user.name} (@${this.user.login}).`,
          },
        ],
      }),
    );

    // ------------------------------------- upstream API using the OTHER token
    this.server.registerTool(
      "github_profile",
      {
        description:
          "Fetch the authenticated user's GitHub profile: name, bio, follower and repo counts.",
        inputSchema: {},
        // outputSchema makes the result machine-readable as well as human-readable.
        outputSchema: {
          login: z.string(),
          name: z.string().nullable(),
          bio: z.string().nullable(),
          public_repos: z.number(),
          followers: z.number(),
        },
      },
      async () => {
        const res = await this.github("/user");
        if (!res.ok) return this.ghError(res.status);

        const u = (await res.json()) as Record<string, unknown>;
        const structured = {
          login: String(u.login),
          name: (u.name as string | null) ?? null,
          bio: (u.bio as string | null) ?? null,
          public_repos: Number(u.public_repos ?? 0),
          followers: Number(u.followers ?? 0),
        };

        return {
          // Per spec, a tool returning structuredContent SHOULD also return the
          // serialized JSON as text, for clients that ignore structured output.
          content: [{ type: "text", text: JSON.stringify(structured, null, 2) }],
          structuredContent: structured,
        };
      },
    );

    this.server.registerTool(
      "list_repos",
      {
        description:
          "List the authenticated user's repositories, most recently updated first.",
        inputSchema: {
          limit: z
            .number()
            .int()
            .min(1)
            .max(50)
            .default(10)
            .describe("Maximum number of repositories to return."),
        },
      },
      async ({ limit }) => {
        const res = await this.github(`/user/repos?sort=updated&per_page=${limit}`);
        if (!res.ok) return this.ghError(res.status);

        const repos = (await res.json()) as { full_name: string; description: string | null }[];
        if (!repos.length) {
          return { content: [{ type: "text", text: "No repositories found." }] };
        }
        return {
          content: [
            {
              type: "text",
              text: repos
                .map((r) => `- ${r.full_name}${r.description ? ` — ${r.description}` : ""}`)
                .join("\n"),
            },
          ],
        };
      },
    );

    // ------------------------------------------------------ per-user gating
    // Authorization, not just authentication: this tool is not merely refused
    // for non-admins, it never appears in their tools/list at all.
    const admins = (this.env.ADMIN_LOGINS ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

    if (admins.includes(this.user.login)) {
      this.server.registerTool(
        "admin_whoami",
        {
          description: "Admin-only: confirm elevated access for this session.",
          inputSchema: {},
        },
        async () => ({
          content: [
            { type: "text", text: `@${this.user.login} has admin access.` },
          ],
        }),
      );
    }
  }

  /** Call GitHub with the UPSTREAM token from props — never the MCP token. */
  private github(path: string): Promise<Response> {
    return fetch(`${GITHUB_API}${path}`, {
      headers: {
        authorization: `Bearer ${this.user.githubToken}`,
        accept: "application/vnd.github+json",
        "user-agent": "oauth-mcp",
      },
    });
  }

  private ghError(status: number) {
    const hint =
      status === 401
        ? " The stored GitHub token may have been revoked — reconnect the server."
        : status === 403
          ? " This may be a rate limit or a missing GitHub scope."
          : "";
    return {
      content: [{ type: "text" as const, text: `GitHub API error ${status}.${hint}` }],
      isError: true,
    };
  }
}

export default new OAuthProvider({
  // Requests under this prefix require a valid bearer token. Everything else
  // (/, /authorize, /callback) goes to defaultHandler.
  apiRoute: "/mcp",
  apiHandler: OAuthMCP.serve("/mcp", { binding: "OAUTH_MCP" }),
  defaultHandler: githubHandler,

  // We implement /authorize ourselves (it needs a UI). The provider implements
  // /token and /register, and serves the RFC 8414 + RFC 9728 metadata that
  // clients use to discover all of this.
  authorizeEndpoint: "/authorize",
  tokenEndpoint: "/token",
  clientRegistrationEndpoint: "/register",
});
