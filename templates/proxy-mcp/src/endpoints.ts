/**
 * The curated surface: which upstream endpoints become tools, and how they're
 * described to the model.
 *
 * Open Library exposes dozens of endpoints. Three are here. That is the whole
 * point of this template — see README.md on why auto-generating a tool per
 * endpoint makes a server worse rather than more capable.
 *
 * Two rules when adding to this file:
 *   1. `description` is written for the model, not for a docs page.
 *   2. `format` trims the response. Upstream payloads are sized for browsers
 *      with scrollbars, not for context windows.
 */

import { z } from "zod";
import type { EndpointDef } from "./rest";

/** Open Library nests some prose as `{ value: "..." }` and some as a bare string. */
function plainText(value: unknown): string {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && "value" in value) {
    return String((value as { value: unknown }).value);
  }
  return "";
}

function truncate(text: string, max = 600): string {
  const clean = text.replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

type SearchResponse = {
  numFound: number;
  docs: { key: string; title: string; author_name?: string[]; first_publish_year?: number }[];
};

type WorkResponse = {
  title: string;
  description?: unknown;
  subjects?: string[];
  first_publish_date?: string;
};

type AuthorResponse = {
  name: string;
  birth_date?: string;
  death_date?: string;
  bio?: unknown;
  top_work?: string;
};

export const endpoints: EndpointDef<never>[] = [
  {
    tool: "search_books",
    description:
      "Search Open Library for books by title, author, or free-text query. " +
      "Returns matching works with their Open Library work IDs, which can be " +
      "passed to get_book for full details.",
    method: "GET",
    path: "/search.json",
    params: {
      query: {
        in: "query",
        as: "q",
        schema: z
          .string()
          .min(1)
          .max(200)
          .describe('Search terms, e.g. "dune frank herbert" or "the left hand of darkness".'),
      },
      limit: {
        in: "query",
        schema: z
          .number()
          .int()
          .min(1)
          .max(20)
          .default(5)
          .describe("Maximum number of results to return."),
      },
      // Asking upstream for only the fields we use keeps the response small —
      // it matters for both context window and the free plan's 10ms CPU limit.
      fields: {
        in: "query",
        schema: z
          .string()
          .default("key,title,author_name,first_publish_year")
          .describe("Internal: upstream fields to request. Leave as the default."),
      },
    },
    outputSchema: {
      total: z.number(),
      results: z.array(
        z.object({
          work_id: z.string(),
          title: z.string(),
          authors: z.array(z.string()),
          first_published: z.number().nullable(),
        }),
      ),
    },
    format: (data: SearchResponse) => {
      const results = (data.docs ?? []).map((doc) => ({
        // "/works/OL45804W" -> "OL45804W", which is what get_book wants.
        work_id: doc.key?.replace("/works/", "") ?? "",
        title: doc.title ?? "(untitled)",
        authors: doc.author_name ?? [],
        first_published: doc.first_publish_year ?? null,
      }));

      const text = results.length
        ? results
            .map(
              (r) =>
                `${r.title}${r.authors.length ? ` — ${r.authors.join(", ")}` : ""}` +
                `${r.first_published ? ` (${r.first_published})` : ""} [${r.work_id}]`,
            )
            .join("\n")
        : "No matching books found.";

      return {
        text: `${data.numFound ?? 0} total matches.\n\n${text}`,
        structured: { total: data.numFound ?? 0, results },
      };
    },
  },

  {
    tool: "get_book",
    description:
      "Get full details for one book: description, subjects, and publication date. " +
      "Takes an Open Library work ID (like OL45804W) from search_books.",
    method: "GET",
    path: "/works/{work_id}.json",
    params: {
      work_id: {
        in: "path",
        schema: z
          .string()
          .regex(/^OL\d+W$/, "Work IDs look like OL45804W")
          .describe('Open Library work ID, e.g. "OL45804W". Get one from search_books.'),
      },
    },
    format: (data: WorkResponse) => {
      const description = truncate(plainText(data.description)) || "No description available.";
      const subjects = (data.subjects ?? []).slice(0, 8);
      return {
        text: [
          data.title ?? "(untitled)",
          data.first_publish_date ? `First published: ${data.first_publish_date}` : null,
          "",
          description,
          subjects.length ? `\nSubjects: ${subjects.join(", ")}` : null,
        ]
          .filter((line) => line !== null)
          .join("\n"),
      };
    },
  },

  {
    tool: "get_author",
    description:
      "Get an author's biography, dates, and best-known work. " +
      "Takes an Open Library author ID (like OL23919A).",
    method: "GET",
    path: "/authors/{author_id}.json",
    params: {
      author_id: {
        in: "path",
        schema: z
          .string()
          .regex(/^OL\d+A$/, "Author IDs look like OL23919A")
          .describe('Open Library author ID, e.g. "OL23919A".'),
      },
    },
    format: (data: AuthorResponse) => {
      const lifespan = [data.birth_date, data.death_date].filter(Boolean).join(" – ");
      const bio = truncate(plainText(data.bio)) || "No biography available.";
      return {
        text: [
          data.name ?? "(unknown)",
          lifespan || null,
          data.top_work ? `Best known for: ${data.top_work}` : null,
          "",
          bio,
        ]
          .filter((line) => line !== null)
          .join("\n"),
      };
    },
  },
];
