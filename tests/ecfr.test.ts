import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  AdapterError,
  EcfrAdapter,
  buildKnowledgeSpacesContext,
  type FetchLike,
} from "../src/index.js";

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("EcfrAdapter", () => {
  it("queries search results, strips mark tags and HTML entities, and emits canonical ecfr.gov links", async () => {
    let requestedUrl = "";
    let requestedSignal: AbortSignal | null | undefined;

    const mockFetch: FetchLike = async (input, init) => {
      requestedUrl = String(input);
      requestedSignal = init?.signal;
      return jsonResponse({
        results: [
          {
            starts_on: "2026-04-01",
            ends_on: null,
            type: "Section",
            hierarchy: {
              title: "48",
              chapter: "1",
              part: "52",
              subpart: "52.2",
              section: "52.212-4",
            },
            headings: {
              title: "Federal Acquisition Regulations System",
              part: "Solicitation Provisions and Contract Clauses",
              section: "Contract Terms and Conditions: Commercial Products &amp; Services",
            },
            full_text_excerpt:
              "The Contractor shall maintain <mark>commercial</mark> records &amp; inspect items under &#167; 52.212-4 &quot;Inspection/Acceptance&quot;.",
            score: 18.4,
            reserved: false,
            removed: false,
          },
          {
            starts_on: null,
            type: "Part",
            hierarchy: {
              title: "32",
              part: "2002",
            },
            headings: {
              title: "National Defense",
              part: "Controlled Unclassified Information (CUI)",
            },
            full_text_excerpt: "Safeguarding <mark>CUI</mark> assets &nbsp; across federal &amp; contractor systems.",
            score: 12.1,
          },
        ],
      });
    };

    const adapter = new EcfrAdapter({ fetch: mockFetch, timeoutMs: 9000 });
    const docs = await adapter.search({
      query: "commercial products",
      title: 48,
      agencySlugs: ["general-services-administration"],
      date: "2026-06-01",
      perPage: 10,
      page: 1,
    });

    const parsed = new URL(requestedUrl);
    assert.equal(parsed.origin + parsed.pathname, "https://www.ecfr.gov/api/search/v1/results");
    assert.equal(parsed.searchParams.get("query"), "commercial products");
    assert.equal(parsed.searchParams.get("title"), "48");
    assert.equal(parsed.searchParams.get("per_page"), "10");
    assert.equal(parsed.searchParams.get("page"), "1");
    assert.equal(parsed.searchParams.get("date"), "2026-06-01");
    assert.deepEqual(parsed.searchParams.getAll("agency_slugs[]"), ["general-services-administration"]);
    assert.ok(requestedSignal instanceof AbortSignal);

    assert.equal(docs.length, 2);

    const farDoc = docs[0]!;
    assert.equal(farDoc.id, "ecfr:title-48:section-52.212-4");
    assert.equal(farDoc.url, "https://www.ecfr.gov/current/title-48/section-52.212-4");
    assert.equal(farDoc.title, "48 CFR 52.212-4: Contract Terms and Conditions: Commercial Products & Services");
    assert.equal(farDoc.publishedAt, "2026-04-01");
    assert.equal(farDoc.content.includes("<mark>"), false);
    assert.equal(farDoc.content.includes("</mark>"), false);
    assert.equal(farDoc.content.includes("&amp;"), false);
    assert.equal(farDoc.content.includes("&#167;"), false);
    assert.match(farDoc.content, /commercial records & inspect items under \u00A7 52\.212-4 "Inspection\/Acceptance"\./);
    assert.match(farDoc.contentHash, /^[0-9a-f]{64}$/);

    const cuiDoc = docs[1]!;
    assert.equal(cuiDoc.id, "ecfr:title-32:part-2002");
    assert.equal(cuiDoc.url, "https://www.ecfr.gov/current/title-32/part-2002");
    assert.equal(cuiDoc.publishedAt, undefined);
    assert.match(cuiDoc.content, /Safeguarding CUI assets across federal & contractor systems\./);

    const payload = buildKnowledgeSpacesContext("ecfr", docs, { maxChars: 3000 });
    assert.equal(payload.includedCount, 2);
    assert.equal(payload.truncated, false);
  });

  it("fetches title metadata from /api/versioner/v1/titles.json and resolves single titles", async () => {
    let requestedUrl = "";
    const mockFetch: FetchLike = async (input) => {
      requestedUrl = String(input);
      return jsonResponse({
        titles: [
          {
            number: 32,
            name: "National Defense",
            latest_amended_on: "2026-10-15",
            latest_issue_date: "2026-12-01",
            up_to_date_as_of: "2026-12-20",
            reserved: false,
          },
          {
            number: 48,
            name: "Federal Acquisition Regulations System",
            latest_amended_on: "2026-11-01",
            latest_issue_date: "2026-12-10",
            up_to_date_as_of: "2026-12-20",
            reserved: false,
          },
        ],
      });
    };

    const adapter = new EcfrAdapter({ fetch: mockFetch });
    const title48 = await adapter.getTitle(48);

    assert.equal(requestedUrl, "https://www.ecfr.gov/api/versioner/v1/titles.json");
    assert.equal(title48?.number, 48);
    assert.equal(title48?.name, "Federal Acquisition Regulations System");
    assert.equal(await adapter.getTitle(1), null);
  });

  it("strictly validates CFR title range 1..50 on both search and getTitle", async () => {
    const adapter = new EcfrAdapter({ fetch: async () => jsonResponse({ results: [], titles: [] }) });

    // Boundary valid values 1 and 50 build valid URLs.
    assert.match(adapter.buildSearchUrl({ query: "general", title: 1 }), /title=1/);
    assert.match(adapter.buildSearchUrl({ query: "wildlife", title: 50 }), /title=50/);

    for (const invalidTitle of [0, -1, 51, 99, 48.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.throws(
        () => adapter.buildSearchUrl({ query: "far", title: invalidTitle }),
        (error: unknown) => error instanceof AdapterError && error.code === "INVALID_QUERY",
      );

      await assert.rejects(
        () => adapter.getTitle(invalidTitle),
        (error: unknown) => error instanceof AdapterError && error.code === "INVALID_QUERY",
      );
    }
  });

  it("enforces HTTPS, rejects invalid queries, and maps HTTP and malformed JSON errors", async () => {
    assert.throws(
      () => new EcfrAdapter({ baseUrl: "http://www.ecfr.gov" }),
      (error: unknown) => error instanceof AdapterError && error.code === "INVALID_CONFIG",
    );

    const adapter = new EcfrAdapter({ fetch: async () => jsonResponse({ results: [] }) });

    assert.throws(
      () => adapter.buildSearchUrl({ query: "   " }),
      (error: unknown) => error instanceof AdapterError && error.code === "INVALID_QUERY",
    );

    assert.throws(
      () => adapter.buildSearchUrl({ query: "procurement", date: "2026-13-01" }),
      (error: unknown) => error instanceof AdapterError && error.code === "INVALID_QUERY",
    );

    const error503Adapter = new EcfrAdapter({
      fetch: async () => new Response("Service Unavailable", { status: 503 }),
    });
    await assert.rejects(
      () => error503Adapter.search({ query: "acquisition" }),
      (error: unknown) =>
        error instanceof AdapterError && error.code === "UPSTREAM_HTTP_ERROR" && error.statusCode === 503,
    );

    const malformedJsonAdapter = new EcfrAdapter({
      fetch: async () => new Response("{not valid json", { status: 200 }),
    });
    await assert.rejects(
      () => malformedJsonAdapter.fetchTitles(),
      (error: unknown) => error instanceof AdapterError && error.code === "INVALID_RESPONSE",
    );

    const networkErrorAdapter = new EcfrAdapter({
      fetch: async () => {
        throw new TypeError("fetch failed");
      },
    });
    await assert.rejects(
      () => networkErrorAdapter.search({ query: "acquisition" }),
      (error: unknown) => error instanceof AdapterError && error.code === "NETWORK_ERROR",
    );
  });

  it("handles date range params, numeric title hierarchy, fallback IDs, and nullable eCFR fields safely", async () => {
    let requestedUrl = "";
    const adapter = new EcfrAdapter({
      fetch: async (input) => {
        requestedUrl = String(input);
        return jsonResponse({
          results: [
            {
              hierarchy: { title: 48 },
              headings: { title: "Federal Acquisition Regulations System" },
              full_text_excerpt: null,
            },
            {
              hierarchy: null,
              headings: null,
              full_text_excerpt: null,
              structure_index: 9876,
            },
          ],
        });
      },
    });

    const docs = await adapter.search({
      query: "audit logging",
      title: 48,
      lastModifiedAfter: "2026-01-01",
      lastModifiedBefore: "2026-12-31",
    });

    const parsed = new URL(requestedUrl);
    assert.equal(parsed.searchParams.get("last_modified_after"), "2026-01-01");
    assert.equal(parsed.searchParams.get("last_modified_before"), "2026-12-31");

    assert.equal(docs.length, 2);
    assert.equal(docs[0]?.url, "https://www.ecfr.gov/current/title-48");
    assert.equal(docs[0]?.title, "Title 48 CFR: Federal Acquisition Regulations System");
    assert.equal(docs[0]?.content.includes("null"), false);

    assert.equal(docs[1]?.id, "ecfr:structure-9876");
    assert.equal(docs[1]?.url, "https://www.ecfr.gov/");
    assert.equal(docs[1]?.title, "eCFR Regulation");
  });
});
